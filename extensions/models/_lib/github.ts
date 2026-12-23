/**
 * The only requests github-comment can make. A {@link Reader} has four, all
 * GET; a {@link Writer} has two: post one comment, close one item. Nothing
 * else in this extension starts gh.
 *
 * @module
 */
import { z } from "npm:zod@4";
import type { Gh, GhResult } from "./gh.ts";

/** One issue or pull request, by address. */
export interface Ref {
  /** The repository, as owner/name. */
  repo: string;
  /** Its number. */
  number: number;
}

/** What GitHub says about an item. */
export interface Item extends Ref {
  /** The title, on one line, without control characters. */
  title: string;
  /** Its page on GitHub. */
  url: string;
  /** Issue or pull request. */
  kind: "issue" | "pull request";
  /** Open or closed; a merged pull request is closed. */
  state: "open" | "closed";
  /** GitHub's close reason, for an issue; empty when there is none. */
  stateReason: string;
  /** Whether a pull request has merged. */
  merged: boolean;
}

/** A reading, or why there is none. */
export type Read<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "missing" | "moved" | "unreadable"; why: string };

/** What became of a write. `unknown`: it may or may not have taken effect. */
export type Sent<T> =
  | { sent: "done"; value: T }
  | { sent: "refused" | "unknown"; why: string };

/** A comment as posted. */
export interface Posted {
  /** GitHub's id for it. */
  id: number;
  /** Its address. */
  url: string;
}

/** A comment as read back. */
export interface Comment extends Posted {
  /** Who wrote it. */
  login: string;
  /** Its text. */
  body: string;
}

/** Reads GitHub and can't change it. */
export interface Reader {
  /** Reads one issue or pull request. */
  item(ref: Ref): Promise<Read<Item>>;
  /** Reads the signed-in login. */
  login(): Promise<Read<string>>;
  /** Reads the id of the repository's newest comment; 0 when it has none. */
  newestCommentId(repo: string): Promise<Read<number>>;
  /** Reads every comment on an item. */
  comments(ref: Ref): Promise<Read<Comment[]>>;
}

/** Sends the two changes this extension can make, each once. */
export interface Writer {
  /** Posts one comment. */
  comment(ref: Ref, body: string): Promise<Sent<Posted>>;
  /** Closes one item; `reason` is sent for an issue only. */
  close(item: Item, reason: string): Promise<Sent<null>>;
}

const HOST = ["api", "--hostname", "github.com"];
const PAGE = 100;
/** The most pages of comments read: 20,000 comments. */
const MAX_PAGES = 200;

const ItemReply = z.object({
  number: z.number().int(),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  state_reason: z.string().nullish(),
  html_url: z.string(),
  repository_url: z.string(),
  pull_request: z.object({ merged_at: z.string().nullish() }).nullish(),
});
const PostedReply = z.object({
  id: z.number().int().positive(),
  html_url: z.string().startsWith("https://"),
});
const CommentReply = z.object({
  id: z.number().int(),
  html_url: z.string(),
  body: z.string().nullish(),
  user: z.object({ login: z.string() }).nullish(),
});

/** The HTTP status gh reports for a failed request, or 0. */
function status(result: GhResult): number {
  return Number(result.stderr.match(/\(HTTP (\d{3})\)/)?.[1] ?? 0);
}

/** Why a request failed, in our own words: gh's may hold private text. */
function why(result: GhResult): string {
  const http = status(result);
  if (result.timedOut) return "GitHub took too long to answer";
  if (result.code === null) return "gh could not be started";
  if (http === 401 || result.code === 4) return "gh is not signed in";
  if (http) return `GitHub answered HTTP ${http}`;
  if (result.code === 0) return "GitHub's answer could not be read";
  return `gh could not reach GitHub (exit code ${result.code})`;
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Whether two repositories are the same: GitHub ignores case. */
export function sameRepo(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Makes a {@link Reader}. */
export function makeReader(gh: Gh): Reader {
  async function get<T>(path: string, shape: z.ZodType<T>): Promise<Read<T>> {
    const result = await gh([...HOST, path]);
    if (result.code === 0) {
      const parsed = shape.safeParse(json(result.stdout));
      if (parsed.success) return { ok: true, value: parsed.data };
    }
    const gone = [404, 410].includes(status(result));
    return {
      ok: false,
      kind: gone ? "missing" : "unreadable",
      why: gone ? "it doesn't exist" : why(result),
    };
  }
  return {
    async item(ref) {
      const read = await get(
        `repos/${ref.repo}/issues/${ref.number}`,
        ItemReply,
      );
      if (!read.ok) return read;
      const it = read.value;
      // GitHub follows renamed repositories and transferred issues. This
      // doesn't: the new place may belong to an owner that isn't allowed.
      const repo = it.repository_url.split("/").slice(-2).join("/");
      if (!sameRepo(repo, ref.repo) || it.number !== ref.number) {
        return {
          ok: false,
          kind: "moved",
          why: `it has moved to ${repo}#${it.number}`,
        };
      }
      return {
        ok: true,
        value: {
          repo,
          number: it.number,
          title: it.title.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim(),
          url: it.html_url,
          kind: it.pull_request ? "pull request" : "issue",
          state: it.state,
          stateReason: it.state_reason ?? "",
          merged: !!it.pull_request?.merged_at,
        },
      };
    },
    async login() {
      const read = await get("user", z.object({ login: z.string().min(1) }));
      return read.ok ? { ok: true, value: read.value.login } : read;
    },
    async newestCommentId(repo) {
      const read = await get(
        `repos/${repo}/issues/comments?sort=created&direction=desc&per_page=1`,
        z.array(CommentReply),
      );
      return read.ok ? { ok: true, value: read.value[0]?.id ?? 0 } : read;
    },
    async comments(ref) {
      const all: Comment[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const read = await get(
          `repos/${ref.repo}/issues/${ref.number}/comments?per_page=${PAGE}&page=${page}`,
          z.array(CommentReply),
        );
        if (!read.ok) return read;
        for (const c of read.value) {
          all.push({
            id: c.id,
            url: c.html_url,
            login: c.user?.login ?? "",
            body: c.body ?? "",
          });
        }
        if (read.value.length < PAGE) return { ok: true, value: all };
      }
      return { ok: false, kind: "unreadable", why: "it has too many comments" };
    },
  };
}

/** Makes a {@link Writer}. */
export function makeWriter(gh: Gh): Writer {
  async function send<T>(
    method: "POST" | "PATCH",
    path: string,
    body: Record<string, string>,
    shape: z.ZodType<T>,
  ): Promise<Sent<T>> {
    const result = await gh(
      [...HOST, "--method", method, path, "--input", "-"],
      { input: JSON.stringify(body) },
    );
    if (result.code === 0) {
      const parsed = shape.safeParse(json(result.stdout));
      if (parsed.success) return { sent: "done", value: parsed.data };
    }
    // Only GitHub saying no means it didn't happen. A time-out, a cut
    // connection or a server error can come after the change was made.
    const http = status(result);
    const refused = http >= 400 && http < 500 && http !== 408;
    return { sent: refused ? "refused" : "unknown", why: why(result) };
  }
  return {
    async comment(ref, body) {
      const sent = await send(
        "POST",
        `repos/${ref.repo}/issues/${ref.number}/comments`,
        { body },
        PostedReply,
      );
      return sent.sent === "done"
        ? {
          sent: "done",
          value: { id: sent.value.id, url: sent.value.html_url },
        }
        : sent;
    },
    async close(item, reason) {
      const pull = item.kind === "pull request";
      const sent = await send(
        "PATCH",
        `repos/${item.repo}/${pull ? "pulls" : "issues"}/${item.number}`,
        pull ? { state: "closed" } : { state: "closed", state_reason: reason },
        z.unknown(),
      );
      return sent.sent === "done" ? { sent: "done", value: null } : sent;
    },
  };
}
