/**
 * What a run was asked for, checked before gh is started, and the text of the
 * comment. Nothing here reaches GitHub.
 *
 * @module
 */
import { type Ref, sameRepo } from "./github.ts";

/** The inputs of one run, as given. */
export interface Inputs extends Ref {
  /** Why the comment is made. */
  reason: string;
  /** Links, separated by white space. */
  links: string;
  /** Test results, as plain text. */
  testResults: string;
  /** Whether to post. */
  post: boolean;
  /** Whether to close after posting. */
  close: boolean;
  /** The close reason, or empty. */
  closeReason: string;
  /** Guard names, comma-separated. */
  guards: string;
  /** The item that replaces this one, or empty. */
  replacement: string;
}

/** The close guards a run can name. */
export const GUARDS = ["open", "not-merged", "replacement-exists"] as const;
/** One of {@link GUARDS}. */
export type GuardName = typeof GUARDS[number];

/** The close reasons, as GitHub's API spells them and as people do. */
const REASONS: Record<string, string> = {
  completed: "completed",
  not_planned: "not planned",
  duplicate: "duplicate",
};

/** The most characters GitHub takes in one comment. */
export const MAX_COMMENT = 65_536;

/** A checked request. */
export interface Request extends Ref {
  /** Whether to post. */
  post: boolean;
  /** Whether to close after posting. */
  close: boolean;
  /** GitHub's word for the close reason, or empty. */
  closeReason: string;
  /** The guards named, each once. */
  guards: GuardName[];
  /** The item that replaces this one. */
  replacement?: Ref;
  /** The comment's parts. */
  parts: { reason: string; links: string[]; testResults: string };
  /** What would stop the comment being posted; empty when nothing would. */
  problems: string[];
}

const REPO = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}";
const REPO_ONLY = new RegExp(`^${REPO}$`);
const ITEM = new RegExp(`^(${REPO})?#([1-9]\\d{0,9})$`);
const ITEM_URL = new RegExp(
  `^https://github\\.com/(${REPO})/(?:issues|pull)/([1-9]\\d{0,9})/?(?:[?#].*)?$`,
  "i",
);

function isRepo(text: string): boolean {
  return REPO_ONLY.test(text) && !/\/\.\.?$/.test(text);
}

/** Refuses a repository or number of the wrong shape, or another owner's. */
export function checkRef(ref: Ref, allowedOwners: string): void {
  if (!isRepo(ref.repo)) {
    throw new Error("repo must be owner/name, such as puddle-works/harvester.");
  }
  if (!Number.isSafeInteger(ref.number) || ref.number < 1) {
    throw new Error("number must be an issue or pull request number.");
  }
  const owner = ref.repo.split("/")[0].toLowerCase();
  const allowed = allowedOwners.split(",").map((o) => o.trim().toLowerCase())
    .filter((o) => o !== "");
  if (!allowed.includes(owner)) {
    throw new Error(
      `${ref.repo} is refused: its owner is not in the allowedOwners setting.`,
    );
  }
}

function parseItem(text: string, repo: string): Ref | undefined {
  const m = text.match(ITEM) ?? text.match(ITEM_URL);
  if (!m || (m[1] && !isRepo(m[1]))) return undefined;
  return { repo: m[1] ?? repo, number: Number(m[2]) };
}

function parseLinks(text: string): string[] {
  const links = text.split(/\s+/).filter((l) => l !== "");
  for (const link of links) {
    if (ITEM.test(link)) continue;
    let url: URL | undefined;
    try {
      url = new URL(link);
    } catch {
      // Refused below.
    }
    if (
      !url || !/^https:\/\//i.test(link) || url.protocol !== "https:" ||
      url.username || url.password
    ) {
      throw new Error(
        "links takes https addresses without a login, #12 or owner/name#12, separated by spaces or new lines.",
      );
    }
  }
  return links;
}

/** Terminal codes: titles and links to their end, colours, then the short ones. */
const CODES = new RegExp(
  [
    "(?:\\u001b[\\]PX^_]|[\\u009d\\u0090\\u0098\\u009e\\u009f])[^\\p{Cc}]*(?:\\u0007|\\u001b\\\\|\\u009c)",
    "(?:\\u001b\\[|\\u009b)[0-?]*[ -/]*[@-~]",
    "\\u001b[ -/]+[0-~]",
    "\\u001b[0-Z\\\\^-~]",
    "(?![\\n\\t])\\p{Cc}",
  ].join("|"),
  "gu",
);

/**
 * The text without terminal codes and other control characters, which test
 * output is full of and GitHub shows as rubbish. `gap` goes where each was.
 */
export function plain(text: string, gap = ""): string {
  return text.replace(/\r\n?/g, "\n").replace(CODES, gap);
}

/** Checks a run's inputs; throws a plain sentence for anything it refuses. */
export function parseRequest(given: Inputs, allowedOwners: string): Request {
  const args = {
    ...given,
    reason: plain(given.reason),
    links: plain(given.links),
    testResults: plain(given.testResults),
  };
  checkRef(args, allowedOwners);
  if (args.close && !args.post) {
    throw new Error(
      "close needs post: an item is only closed after its comment is posted in the same run.",
    );
  }
  const closeReason = args.closeReason.trim().toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (closeReason && !Object.hasOwn(REASONS, closeReason)) {
    throw new Error("closeReason must be completed, not planned or duplicate.");
  }
  const guards = [
    ...new Set(
      args.guards.split(",").map((g) => g.trim().toLowerCase())
        .filter((g) => g !== ""),
    ),
  ];
  for (const guard of guards) {
    if (!(GUARDS as readonly string[]).includes(guard)) {
      throw new Error(
        `guards has "${hide(guard)}", which is not one of ${
          GUARDS.join(", ")
        }.`,
      );
    }
  }
  const replacing = args.replacement.trim();
  if (args.post && !args.close && (closeReason || guards.length || replacing)) {
    throw new Error(
      "close is off, but closeReason, guards or replacement is given. Add close, or leave them out to post only the comment.",
    );
  }
  if (args.close && !closeReason) {
    throw new Error(
      "close needs a closeReason: completed, not planned or duplicate.",
    );
  }
  if (args.close && guards.length === 0) {
    throw new Error(
      `close is refused, because the run names no guard. Name at least one of ${
        GUARDS.join(", ")
      }.`,
    );
  }
  let replacement: Ref | undefined;
  if (closeReason === "duplicate" || replacing) {
    if (closeReason !== "duplicate") {
      throw new Error("replacement is only for the closeReason duplicate.");
    }
    replacement = parseItem(replacing, args.repo);
    if (!replacement) {
      throw new Error(
        "A duplicate needs a replacement: #12, owner/name#12 or its GitHub address.",
      );
    }
    if (
      sameRepo(replacement.repo, args.repo) &&
      replacement.number === args.number
    ) throw new Error("replacement is the item itself.");
  }
  const request: Request = {
    repo: args.repo,
    number: args.number,
    post: args.post,
    close: args.close,
    closeReason,
    guards: guards as GuardName[],
    replacement,
    parts: {
      reason: args.reason.trim() === "" ? "" : args.reason.trimEnd(),
      links: parseLinks(args.links),
      testResults: args.testResults.trim() === ""
        ? ""
        : args.testResults.replace(/\n+$/, ""),
    },
    problems: [],
  };
  // The longest it can get: with the lines that announce a close.
  if (
    buildComment(request, "pull request", !!closeReason).length > MAX_COMMENT
  ) {
    throw new Error("The comment is longer than GitHub's 65,536 characters.");
  }
  if (!request.parts.reason) request.problems.push("it has no reason");
  for (const field of ["reason", "links", "testResults"] as const) {
    for (const kind of privateDetails(given[field])) {
      request.problems.push(`${field} holds what looks like ${article(kind)}`);
    }
  }
  if (args.post && request.problems.length) {
    throw new Error(
      `Nothing was posted: ${
        request.problems.join("; ")
      }. Change the text and run again.`,
    );
  }
  return request;
}

/** The replacement as written in a comment on `repo`: short when it can be. */
function short(ref: Ref, repo: string): string {
  return sameRepo(ref.repo, repo)
    ? `#${ref.number}`
    : `${ref.repo}#${ref.number}`;
}

/** A close reason as people write it. */
export function reasonWords(closeReason: string): string {
  return REASONS[closeReason] ?? closeReason;
}

/**
 * The comment's text. `closing` adds the lines that announce a close: the
 * replacement of a duplicate, and for a pull request the close reason, which
 * GitHub has no place for.
 */
export function buildComment(
  request: Pick<Request, "repo" | "closeReason" | "replacement" | "parts">,
  kind: "issue" | "pull request",
  closing: boolean,
): string {
  const { reason, links, testResults } = request.parts;
  const parts = [reason];
  if (closing && request.replacement) {
    parts.push(`Duplicate of ${short(request.replacement, request.repo)}`);
  }
  if (closing && kind === "pull request") {
    parts.push(`Close reason: ${reasonWords(request.closeReason)}`);
  }
  if (links.length) {
    parts.push(["**Links**", ...links.map((l) => `- ${l}`)].join("\n"));
  }
  if (testResults) {
    const runs = testResults.match(/`+/g) ?? [];
    const fence = "`".repeat(
      runs.reduce((most, run) => Math.max(most, run.length + 1), 3),
    );
    parts.push(
      `**Test results**\n${fence}text\n${testResults}\n${fence}`,
    );
  }
  return parts.filter((p) => p !== "").join("\n\n");
}

/** Characters a user name can have in a path. */
const NAME = "[A-Za-z0-9][A-Za-z0-9._-]*";
/** Names that are not a person's: build machines, images and placeholders. */
const NOBODY =
  "(?:runner|linuxbrew|node|deno|circleci|travis|jenkins|vscode|codespace|gitpod|ubuntu|ec2-user|user|username|you|me|Shared)(?![A-Za-z0-9._-])";
/** Right after a colour code that has lost its first character. */
const COLOUR = "(?<=\\[[0-9;]*m)";
/** Where a token can start. */
const START = `(?:(?<![A-Za-z0-9])|${COLOUR})`;
/** Where a home folder path can start; not inside another path or address. */
const ROOT = [
  "(?<![\\w.~-])",
  COLOUR,
  "(?<=(?<![\\w-])-[A-Za-z])", // a compiler's -I and -L
  "(?<=/(?:mnt|Volumes)/[^\\s/]{1,64})",
  "(?<=/(?:var|usr|export))",
].join("|");

/** A web request for a page under /home is not a folder. */
const NOT_A_PAGE = "(?<!\\b(?:GET|HEAD|POST|PATCH)[ \\t]{1,8}/)";

const PRIVATE: Array<[string, RegExp]> = ([
  ["token", `${START}gh[opsur]_[A-Za-z0-9]{20,}`],
  ["token", `${START}github_pat_[A-Za-z0-9_]{20,}`],
  ["token", `${START}glpat-[A-Za-z0-9_-]{16,}`],
  ["token", `${START}npm_[A-Za-z0-9]{30,}`],
  ["token", `${START}sk-(?=[A-Za-z_-]{0,100}\\d)[A-Za-z0-9_-]{20,}`],
  ["token", `${START}xox[a-z]-[A-Za-z0-9-]{10,}`],
  ["token", `${START}(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])`],
  ["token", `${START}AIza[A-Za-z0-9_-]{30,}`],
  ["token", "-----BEGIN [A-Z ]*PRIVATE KEY-----"],
  [
    "token",
    `${START}eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]*`,
  ],
  [
    "token",
    `${START}[Bb](?:earer|EARER)[ \\t]+(?=[A-Za-z._~+/=-]*\\d)[A-Za-z0-9._~+/=-]{16,}`,
  ],
  ["token", `${START}[A-Za-z][A-Za-z0-9+.-]{0,30}://[^\\s/:@]+:[^\\s/@]+@`],
  [
    "home folder path",
    `(?:${ROOT})/(?:Users|${NOT_A_PAGE}home)/(?!${NOBODY})${NAME}`,
  ],
  [
    "home folder path",
    `${START}[A-Za-z]:[\\\\/]+Users[\\\\/]+(?!${NOBODY})${NAME}`,
  ],
  ["home folder path", `${START}-Users-(?!${NOBODY})[A-Za-z0-9]+`],
  [
    "email address",
    // Not git or no-reply addresses, example domains, package versions, image
    // names for sharp screens, or systemd units.
    "(?<![A-Za-z0-9._%+-])(?!git@)(?!no-?reply@)[A-Za-z0-9][A-Za-z0-9._%+-]*@" +
    "(?!(?:[A-Za-z0-9-]+\\.)*(?:example\\.(?:com|org|net)|noreply\\.github\\.com)\\b)" +
    "(?!v?\\d+\\.\\d)(?:[A-Za-z0-9-]+\\.)+" +
    "(?!(?:png|jpe?g|gif|svg|webp|ico|js|ts|css|json|md|service|socket|timer|target|mount)\\b)[A-Za-z]{2,}\\b",
  ],
] as Array<[string, string]>).map(([kind, source]) => [
  kind,
  new RegExp(source, kind === "email address" ? "i" : ""),
]);

function article(kind: string): string {
  return `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}`;
}

function kindsIn(text: string): string[] {
  return PRIVATE.filter(([, re]) => re.test(text)).map(([kind]) => kind);
}

/**
 * The kinds of private detail a text seems to hold, each once. Looks at the
 * text with its terminal codes taken out, and with a space for each: a code
 * can cut a token in two, or be all that parts it from the word before.
 */
export function privateDetails(text: string): string[] {
  return [...new Set([...kindsIn(plain(text)), ...kindsIn(plain(text, " "))])];
}

/** The text with each line that holds a private detail replaced by its kind. */
export function hide(text: string): string {
  let key = false;
  return text.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const kinds = privateDetails(line);
    const clean = plain(line);
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(clean)) key = true;
    const hidden = key || kinds.length > 0;
    if (clean.includes("-----END ")) key = false;
    return hidden ? `(line hidden: ${kinds.join(", ") || "token"})` : clean;
  }).join("\n");
}
