/**
 * A stand-in for gh and GitHub, for tests only: it keeps its own items and
 * comments, counts what was sent, and can be told to misbehave. No test can
 * reach the real gh through it.
 *
 * @module
 */
import type { Gh, GhOptions, GhResult } from "./gh.ts";

/** One issue or pull request the stand-in keeps. */
export interface FakeItem {
  repo: string;
  number: number;
  title: string;
  pull: boolean;
  state: "open" | "closed";
  stateReason: string | null;
  mergedAt: string | null;
}

/** One comment the stand-in keeps. */
export interface FakeComment {
  id: number;
  repo: string;
  number: number;
  login: string;
  body: string;
}

/** How a write should go wrong. `arrives`: it took effect all the same. */
export interface Fault {
  result: GhResult;
  arrives: boolean;
}

/** A successful gh reply. */
export function ok(value: unknown): GhResult {
  return {
    code: 0,
    stdout: JSON.stringify(value),
    stderr: "",
    timedOut: false,
  };
}

/** A gh reply for an HTTP error, as gh api gives it. */
export function http(status: number, message = "Nope"): GhResult {
  return {
    code: 1,
    stdout: JSON.stringify({ message, status: String(status) }),
    stderr: `gh: ${message} (HTTP ${status})\n`,
    timedOut: false,
  };
}

/** What a call killed at its time limit gives back. */
export const TIMED_OUT: GhResult = {
  code: null,
  stdout: "",
  stderr: "",
  timedOut: true,
};

/** The stand-in. Change its public fields to set a scene. */
export class FakeGitHub {
  items: FakeItem[] = [];
  comments: FakeComment[] = [];
  login = "alex";
  nextId = 1000;
  calls: string[][] = [];
  posts: Array<{ path: string; body: string }> = [];
  patches: Array<{ path: string; body: Record<string, unknown> }> = [];
  postFault?: Fault;
  patchFault?: Fault;
  /** Runs after each comment is posted: what someone else does meanwhile. */
  afterPost?: () => void;
  /** Gives the reply for a GET instead of the stand-in, when it returns one. */
  onGet?: (path: string, nth: number) => GhResult | undefined;
  /** Old address "owner/name#1" to the new one it redirects to. */
  moved = new Map<string, string>();
  #gets = new Map<string, number>();

  /** Adds an item and returns it. */
  add(over: Partial<FakeItem> = {}): FakeItem {
    const item: FakeItem = {
      repo: "puddle-works/demo",
      number: 7,
      title: "Tidy the shed",
      pull: false,
      state: "open",
      stateReason: null,
      mergedAt: null,
      ...over,
    };
    this.items.push(item);
    return item;
  }

  find(repo: string, number: number): FakeItem | undefined {
    const at = this.moved.get(`${repo.toLowerCase()}#${number}`);
    if (at) {
      const [r, n] = at.split("#");
      return this.find(r, Number(n));
    }
    return this.items.find((i) =>
      i.repo.toLowerCase() === repo.toLowerCase() && i.number === number
    );
  }

  #json(i: FakeItem) {
    const kind = i.pull ? "pull" : "issues";
    return {
      number: i.number,
      title: i.title,
      state: i.state,
      state_reason: i.stateReason,
      html_url: `https://github.com/${i.repo}/${kind}/${i.number}`,
      repository_url: `https://api.github.com/repos/${i.repo}`,
      ...(i.pull ? { pull_request: { merged_at: i.mergedAt } } : {}),
    };
  }

  #comment(c: FakeComment) {
    return {
      id: c.id,
      body: c.body,
      user: { login: c.login },
      html_url:
        `https://github.com/${c.repo}/issues/${c.number}#issuecomment-${c.id}`,
    };
  }

  /** The stand-in as a {@link Gh}. */
  gh: Gh = (args: string[], options: GhOptions = {}) => {
    this.calls.push(args);
    return Promise.resolve(this.#answer(args, options));
  };

  #answer(args: string[], options: GhOptions): GhResult {
    if (args.slice(0, 3).join(" ") !== "api --hostname github.com") {
      throw new Error(`stand-in gh: not an allowed call: ${args.join(" ")}`);
    }
    const rest = args.slice(3);
    if (rest.length === 1) return this.#get(rest[0]);
    const [flag, method, path, input, dash] = rest;
    if (
      rest.length !== 5 || flag !== "--method" || input !== "--input" ||
      dash !== "-"
    ) throw new Error(`stand-in gh: not an allowed call: ${args.join(" ")}`);
    const body = JSON.parse(options.input ?? "");
    if (method === "POST") return this.#post(path, body);
    if (method === "PATCH") return this.#patch(path, body);
    throw new Error(`stand-in gh: ${method}`);
  }

  #get(path: string): GhResult {
    const nth = (this.#gets.get(path) ?? 0) + 1;
    this.#gets.set(path, nth);
    const set = this.onGet?.(path, nth);
    if (set) return set;
    if (path === "user") return ok({ login: this.login });
    let m = path.match(/^repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/);
    if (m) {
      const item = this.find(m[1], Number(m[2]));
      return item ? ok(this.#json(item)) : http(404, "Not Found");
    }
    m = path.match(
      /^repos\/([^/]+\/[^/]+)\/issues\/comments\?sort=created&direction=desc&per_page=1$/,
    );
    if (m) {
      const all = this.comments.filter((c) => c.repo === m![1])
        .sort((a, b) => b.id - a.id);
      return ok(all.slice(0, 1).map((c) => this.#comment(c)));
    }
    m = path.match(
      /^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments\?per_page=100&page=(\d+)$/,
    );
    if (m) {
      const all = this.comments.filter((c) =>
        c.repo === m![1] && c.number === Number(m![2])
      );
      const from = (Number(m[3]) - 1) * 100;
      return ok(all.slice(from, from + 100).map((c) => this.#comment(c)));
    }
    throw new Error(`stand-in gh: no such address: ${path}`);
  }

  #post(path: string, body: { body: string }): GhResult {
    this.posts.push({ path, body: body.body });
    const m = path.match(/^repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/);
    if (!m) throw new Error(`stand-in gh: POST ${path}`);
    const comment: FakeComment = {
      id: this.nextId++,
      repo: m[1],
      number: Number(m[2]),
      login: this.login,
      body: body.body,
    };
    const fault = this.postFault;
    if (!fault || fault.arrives) this.comments.push(comment);
    this.afterPost?.();
    return fault ? fault.result : ok(this.#comment(comment));
  }

  #patch(path: string, body: Record<string, unknown>): GhResult {
    this.patches.push({ path, body });
    const m = path.match(/^repos\/([^/]+\/[^/]+)\/(issues|pulls)\/(\d+)$/);
    if (!m) throw new Error(`stand-in gh: PATCH ${path}`);
    const item = this.find(m[1], Number(m[3]))!;
    const fault = this.patchFault;
    if (!fault || fault.arrives) {
      item.state = "closed";
      item.stateReason = (body.state_reason as string | undefined) ?? null;
    }
    return fault ? fault.result : ok(this.#json(item));
  }
}
