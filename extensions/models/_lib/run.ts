/**
 * The runs: show a comment, post it, and close the item after it. The order of
 * the steps is what keeps a run from posting twice, closing without its
 * comment, or claiming something GitHub doesn't confirm.
 *
 * @module
 */
import { z } from "npm:zod@4";
import type { Gh } from "./gh.ts";
import {
  buildComment,
  checkRef,
  type GuardName,
  hide,
  type Inputs,
  parseRequest,
  reasonWords,
  type Request,
} from "./comment.ts";
import {
  type Item,
  makeReader,
  makeWriter,
  type Read,
  type Reader,
  type Ref,
} from "./github.ts";

/** What the runs need from outside. */
export interface Deps {
  /** Starts gh. */
  gh: Gh;
  /** Waits. */
  sleep: (ms: number) => Promise<void>;
  /** The time now. */
  now: () => Date;
}

const GuardSchema = z.object({
  name: z.string(),
  status: z.enum(["passed", "failed", "unchecked", "not applicable"]),
  detail: z.string(),
});
/** What one guard found. */
export type Guard = z.infer<typeof GuardSchema>;

/** What a run did. */
const OutcomeSchema = z.enum([
  "preview",
  "posted",
  "post-refused",
  "post-unknown",
  "closed",
  "already-closed",
  "not-closed",
  "close-unknown",
]);

/** One item and what a run did with it. */
export const ReportSchema = z.object({
  repo: z.string(),
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  kind: z.enum(["issue", "pull request"]),
  state: z.enum(["open", "closed", "merged"]).describe(
    "Its state when the run began.",
  ),
  comment: z.string().describe("The exact comment."),
  outcome: OutcomeSchema,
  commentUrl: z.string().describe("The posted comment's address, or empty."),
  closeReason: z.string().describe("The close reason asked for, or empty."),
  guards: z.array(GuardSchema),
  finalState: z.string().describe(
    "Its state read back after a close was asked for; empty when not known or not asked.",
  ),
  finalStateReason: z.string().describe("GitHub's close reason, if any."),
  postable: z.boolean().describe("Whether the comment could be posted as is."),
  text: z.string().describe("The answer, as text."),
});
/** One item and what a run did with it. */
export type Report = z.infer<typeof ReportSchema>;

/** The comment last prepared for an item, and whether it was posted since. */
export const PreparedSchema = z.object({
  repo: z.string(),
  number: z.number().int(),
  comment: z.string(),
  at: z.iso.datetime(),
  posted: z.enum(["no", "yes", "unknown"]),
  commentUrl: z.string(),
});
/** The comment last prepared for an item. */
export type Prepared = z.infer<typeof PreparedSchema>;

/** The record kept of one posted comment. */
export const PostedSchema = z.object({
  repo: z.string(),
  number: z.number().int(),
  commentId: z.string().describe("GitHub's id, or empty when not known."),
  commentUrl: z.string(),
  comment: z.string(),
  at: z.iso.datetime(),
  closeAsked: z.boolean(),
  closeReason: z.string(),
  guards: z.array(GuardSchema),
  outcome: OutcomeSchema,
  finalState: z.string(),
  finalStateReason: z.string(),
});
/** The record kept of one posted comment. */
export type PostedRecord = z.infer<typeof PostedSchema>;

/** Stores the record of a posted comment; the same key replaces it. */
export type StorePosted = (
  key: string,
  record: PostedRecord,
) => Promise<unknown>;

/** What a posting run gives back. `error`: why the run must end as failed. */
export interface PostResult {
  /** The item, or nothing when it doesn't exist. */
  items: Report[];
  /** Why the run failed, if it did. */
  error?: string;
}

/** The one item preview by phrase answers with. */
export const PreviewItemSchema = z.object({
  repo: z.string(),
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  kind: z.enum(["issue", "pull request"]),
  state: z.enum(["open", "closed", "merged"]),
  comment: z.string().describe("The prepared comment, or empty."),
  text: z.string().describe("The answer, as text."),
});
/** The one item preview by phrase answers with. */
export type PreviewItem = z.infer<typeof PreviewItemSchema>;

/** The answer for a number that is no item. */
export const NOT_FOUND = "No issue or PR matches that number.";

/** Said after a failure once a comment was, or may have been, posted. */
export const AGAIN = "Running or resuming this sends the comment again.";

/** The part of a record's name for one item; no two items share it. */
export function itemKey(ref: Ref): string {
  const [owner, name] = ref.repo.toLowerCase().split("/");
  // "_" is always followed by u or d in the name, so "__" only separates.
  const safe = name.replaceAll("_", "_u").replaceAll(".", "_d");
  return `${owner}__${safe}__${ref.number}`;
}

function stateOf(item: Item): "open" | "closed" | "merged" {
  return item.merged ? "merged" : item.state;
}

function heading(item: Item): string {
  return `${item.repo}#${item.number} (${item.kind}, ${
    stateOf(item)
  }): ${item.title}`;
}

/** Reads the item; undefined when it doesn't exist, throws when unreadable. */
async function readItem(reader: Reader, ref: Ref): Promise<Item | undefined> {
  const read = await reader.item(ref);
  if (read.ok) return read.value;
  if (read.kind === "missing") return undefined;
  throw new Error(
    `${ref.repo}#${ref.number} was not found or could not be read: ${read.why}. Nothing was posted.`,
  );
}

const APPLIES: Record<GuardName, (item: Item, request: Request) => boolean> = {
  "open": () => true,
  "not-merged": (item) => item.kind === "pull request",
  "replacement-exists": (_, request) => request.closeReason === "duplicate",
};

/** Checks the named guards. Reads the item itself last, closest to a close. */
async function checkGuards(
  reader: Reader,
  request: Request,
  first?: Item,
): Promise<{ guards: Guard[]; item?: Item }> {
  const wanted = request.guards.includes("replacement-exists") &&
      request.replacement
    ? await reader.item(request.replacement)
    : undefined;
  const read: Read<Item> = first
    ? { ok: true, value: first }
    : await reader.item(request);
  const guards = request.guards.map((name): Guard => {
    if (!read.ok) return { name, status: "unchecked", detail: read.why };
    const item = read.value;
    if (!APPLIES[name](item, request)) {
      return { name, status: "not applicable", detail: "" };
    }
    if (name === "replacement-exists") {
      if (wanted?.ok) return { name, status: "passed", detail: "" };
      return {
        name,
        status: wanted?.kind === "unreadable" ? "unchecked" : "failed",
        detail: `the replacement: ${wanted?.why ?? "none is named"}`,
      };
    }
    const failed = name === "open" ? item.state !== "open" : item.merged;
    return {
      name,
      status: failed ? "failed" : "passed",
      detail: failed ? `it is ${stateOf(item)}` : "",
    };
  });
  return { guards, item: read.ok ? read.value : undefined };
}

function stopping(guards: Guard[]): Guard[] {
  return guards.filter((g) =>
    g.status === "failed" || g.status === "unchecked"
  );
}

/** "open failed (it is closed)". */
function guardWords(guards: Guard[]): string {
  return stopping(guards).map((g) =>
    `${g.name} ${
      g.status === "failed" ? "failed" : "could not be checked"
    } (${g.detail})`
  ).join("; ");
}

function applies(request: Request, item: Item): boolean {
  return request.guards.some((name) => APPLIES[name](item, request));
}

/** The same text, whatever GitHub does to line endings and the end. */
function sameText(a: string, b: string): boolean {
  const plain = (s: string) => s.replace(/\r\n?/g, "\n").trim();
  return plain(a) === plain(b);
}

/** What the methods call. */
export interface Behaviour {
  /** Shows the comment a run would post. Only reads. */
  run(args: Inputs, settings: { allowedOwners: string }): Promise<Report[]>;
  /** Posts the comment, and closes the item when asked and allowed. */
  post(
    args: Inputs,
    settings: { allowedOwners: string },
    store: StorePosted,
  ): Promise<PostResult>;
  /** Shows the comment last prepared for an item. Only reads. */
  preview(
    ref: Ref,
    settings: { allowedOwners: string },
    prepared: (key: string) => Promise<unknown>,
  ): Promise<PreviewItem[]>;
}

/** Builds the behaviour on a gh, a clock and a way to wait. */
export function makeBehaviour(deps: Deps): Behaviour {
  const reader = makeReader(deps.gh);

  /** The item as it ends up, read again for a moment if it still looks open. */
  async function settled(ref: Ref): Promise<Item | undefined> {
    let last: Item | undefined;
    for (let i = 0; i < 3; i++) {
      if (i > 0) await deps.sleep(1000);
      const read = await reader.item(ref);
      if (read.ok) last = read.value;
      if (read.ok && read.value.state === "closed") break;
    }
    return last;
  }

  function report(item: Item, request: Request, comment: string): Report {
    return {
      repo: item.repo,
      number: item.number,
      title: item.title,
      url: item.url,
      kind: item.kind,
      state: stateOf(item),
      comment,
      outcome: "preview",
      commentUrl: "",
      closeReason: request.closeReason,
      guards: [],
      finalState: "",
      finalStateReason: "",
      postable: request.problems.length === 0,
      text: "",
    };
  }

  async function run(
    args: Inputs,
    settings: { allowedOwners: string },
  ): Promise<Report[]> {
    if (args.post) throw new Error("run only shows a comment; use post.");
    const request = parseRequest(args, settings.allowedOwners);
    const item = await readItem(reader, request);
    if (!item) return [];
    const { guards } = await checkGuards(reader, request, item);
    const closing = !!request.closeReason && applies(request, item) &&
      stopping(guards).length === 0;
    // Hidden only when it couldn't be posted: else it is what would be posted.
    const comment = buildComment(
      request.problems.length
        ? {
          ...request,
          parts: {
            reason: hide(args.reason),
            // From the input: here a code may still part a token from a link.
            links: hide(args.links).split("\n").map((l) => l.trim()).filter((
              l,
            ) => l),
            testResults: hide(args.testResults).replace(/\n+$/, ""),
          },
        }
        : request,
      item.kind,
      closing,
    );
    const lines = [heading(item)];
    if (request.problems.length) {
      lines.push(
        `Not posted, and it could not be posted: ${
          request.problems.join("; ")
        }.`,
      );
    } else lines.push("Not posted. This is the comment it would post:");
    if (comment) lines.push("", comment);
    if (request.closeReason) {
      lines.push("", `To close it as ${reasonWords(request.closeReason)}:`);
      if (request.guards.length === 0) {
        lines.push("- a close would be refused: the run names no guard");
      } else if (!applies(request, item)) {
        lines.push(
          "- a close would be refused: no guard named applies to this item",
        );
      }
      for (const g of guards) {
        lines.push(`- ${g.name}: ${g.status}${g.detail && ` (${g.detail})`}`);
      }
    }
    return [{
      ...report(item, request, comment),
      guards,
      text: lines.join("\n"),
    }];
  }

  async function post(
    args: Inputs,
    settings: { allowedOwners: string },
    store: StorePosted,
  ): Promise<PostResult> {
    const request = parseRequest(args, settings.allowedOwners);
    if (!request.post) throw new Error("post needs post=true.");
    const writer = makeWriter(deps.gh);
    const item = await readItem(reader, request);
    if (!item) return { items: [], error: `${NOT_FOUND} Nothing was posted.` };
    if (request.close && !applies(request, item)) {
      throw new Error(
        `Nothing was posted. close is refused, because no guard named applies to this ${item.kind}. Name open as well.`,
      );
    }
    let guards = request.close
      ? (await checkGuards(reader, request, item)).guards
      : [];
    const comment = buildComment(
      request,
      item.kind,
      request.close && stopping(guards).length === 0,
    );

    // Taken before posting, so that a post whose result is lost can be told
    // from an older comment, or someone else's, with the same text.
    const login = await reader.login();
    const newest = await reader.newestCommentId(request.repo);
    if (!login.ok || !newest.ok) {
      const which = !login.ok ? login : newest as { why: string };
      throw new Error(
        `Nothing was posted: ${
          login.ok ? "the repository's comments" : "the signed-in login"
        } could not be read (${which.why}).`,
      );
    }

    const base = report(item, request, comment);
    const at = deps.now().toISOString();
    const finish = async (
      key: string | undefined,
      over: Partial<Report>,
      said: string,
      error: boolean,
    ): Promise<PostResult> => {
      const done: Report = { ...base, guards, ...over };
      if (error && key !== undefined) said += `\n${AGAIN}`;
      done.text = [heading(item), said, "", comment].join("\n");
      if (key !== undefined) {
        try {
          await store(key, record(key, done));
        } catch (cause) {
          // What happened on GitHub matters more than the storage error.
          throw new Error(
            `${request.repo}#${request.number}: ${said}\nThis could not be recorded.${
              error ? "" : ` ${AGAIN}`
            }`,
            { cause },
          );
        }
      }
      return {
        items: [done],
        ...(error
          ? { error: `${request.repo}#${request.number}: ${said}` }
          : {}),
      };
    };
    const record = (key: string, r: Report): PostedRecord => ({
      repo: r.repo,
      number: r.number,
      commentId: /^\d+$/.test(key) ? key : "",
      commentUrl: r.commentUrl,
      comment,
      at,
      closeAsked: request.close,
      closeReason: request.closeReason,
      guards: r.guards,
      outcome: r.outcome,
      finalState: r.finalState,
      finalStateReason: r.finalStateReason,
    });
    const notClosed = request.close ? " It was not closed." : "";

    const sent = await writer.comment(request, comment);
    if (sent.sent === "refused") {
      return finish(
        undefined,
        { outcome: "post-refused" },
        `The comment was not posted: ${sent.why}.${notClosed}`,
        true,
      );
    }
    if (sent.sent !== "done") {
      // Never sent again: look for it instead.
      const all = await reader.comments(request);
      const found = all.ok
        ? all.value.find((c) =>
          c.id > newest.value &&
          c.login.toLowerCase() === login.value.toLowerCase() &&
          sameText(c.body, comment)
        )
        : undefined;
      return finish(
        found ? String(found.id) : `unknown-${at.replace(/\D/g, "")}`,
        { outcome: "post-unknown", commentUrl: found?.url ?? "" },
        found
          ? `Posting ended without an answer (${sent.why}), but the comment is there: ${found.url}. It was not sent again.${notClosed}`
          : `Whether the comment was posted is not known: ${sent.why}, and ${
            all.ok
              ? "it is not among the item's comments now"
              : "the item's comments could not be read"
          }. Look at ${item.url} before you run this again.${notClosed}`,
        true,
      );
    }

    const { id, url } = sent.value;
    const key = String(id);
    const posted = `Posted: ${url}`;
    base.commentUrl = url;
    if (!request.close) {
      return finish(key, { outcome: "posted" }, posted, false);
    }
    // Recorded before anything else is tried.
    try {
      await store(key, record(key, { ...base, guards, outcome: "posted" }));
    } catch (cause) {
      throw new Error(
        `${request.repo}#${request.number}: ${posted}\nThis could not be recorded, so it was not closed. ${AGAIN}`,
        { cause },
      );
    }

    let now: Item | undefined = item;
    if (stopping(guards).length === 0) {
      ({ guards, item: now } = await checkGuards(reader, request));
    }
    if (stopping(guards).length > 0) {
      return finish(
        key,
        { outcome: "not-closed", finalState: now ? stateOf(now) : "" },
        `${posted}\nIt was not closed: ${guardWords(guards)}.`,
        true,
      );
    }
    let how = "";
    const already = now?.state === "closed";
    if (now && !already) {
      const closed = await writer.close(now, request.closeReason);
      if (closed.sent !== "done") how = ` (${closed.why})`;
      now = await settled(request);
    }
    if (!now) {
      return finish(
        key,
        { outcome: "close-unknown" },
        `${posted}\nA close was sent${how}, but its state is not known: it could not be read back. Look at ${item.url}.`,
        true,
      );
    }
    const final = {
      finalState: stateOf(now),
      finalStateReason: now.stateReason,
    };
    if (now.state !== "closed") {
      return finish(
        key,
        { outcome: "not-closed", ...final },
        `${posted}\nA close was sent, but it is still open${how}. It was not sent again.`,
        true,
      );
    }
    const wrong = now.kind === "issue" &&
      now.stateReason !== request.closeReason;
    const as = now.merged
      ? " (merged)"
      : now.kind === "issue"
      ? ` as ${reasonWords(now.stateReason || "no reason")}`
      : "";
    return finish(
      key,
      { outcome: already ? "already-closed" : "closed", ...final },
      `${posted}\n${
        already ? "It was already closed, so no close was sent" : "It is closed"
      }${as}.${
        wrong ? ` You asked for ${reasonWords(request.closeReason)}.` : ""
      }`,
      wrong,
    );
  }

  async function preview(
    ref: Ref,
    settings: { allowedOwners: string },
    prepared: (key: string) => Promise<unknown>,
  ): Promise<PreviewItem[]> {
    checkRef(ref, settings.allowedOwners);
    const item = await readItem(reader, ref);
    if (!item) return [];
    const parsed = PreparedSchema.safeParse(await prepared(itemKey(ref)));
    const last = parsed.success ? parsed.data : undefined;
    const lines = [heading(item)];
    if (!last) {
      lines.push(
        "No comment is prepared for it, so nothing would be posted. Run @puddleworks/github-comment with a reason, and without post, to prepare one.",
      );
    } else if (last.posted === "yes") {
      lines.push(
        `The comment last prepared for it was already posted: ${last.commentUrl}`,
        "",
        last.comment,
      );
    } else {
      lines.push(
        last.posted === "no"
          ? `Not posted. This is the comment prepared for it on ${
            last.at.slice(0, 16).replace("T", " ")
          } UTC:`
          : `Whether this comment was posted is not known. Look at ${
            last.commentUrl || item.url
          }:`,
        "",
        last.comment,
      );
    }
    return [{
      repo: item.repo,
      number: item.number,
      title: item.title,
      url: item.url,
      kind: item.kind,
      state: stateOf(item),
      comment: last?.comment ?? "",
      text: lines.join("\n"),
    }];
  }

  return { run, post, preview };
}
