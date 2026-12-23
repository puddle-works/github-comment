/**
 * Tests of github-comment's behaviour, against a stand-in gh that keeps its
 * own issues, pull requests and comments (`_lib/fake_github.ts`).
 *
 * Run with: make test
 *
 * @module
 */
import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.19";
import { FakeGitHub, http, ok, TIMED_OUT } from "./_lib/fake_github.ts";
import {
  behaviour,
  model,
  PreviewResultSchema,
  ResultSchema,
  RunArgsSchema,
} from "./github_comment.ts";
import { makeBehaviour } from "./_lib/run.ts";

const SETTINGS = { allowedOwners: "puddle-works, alex-example" };
const CLOSE = {
  post: true,
  close: true,
  closeReason: "not planned",
  guards: "open",
};

/** Runs the model's methods as swamp does, keeping what they store. */
function world(gh = new FakeGitHub()) {
  const data = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  const log: string[] = [];
  const context = {
    globalArgs: SETTINGS,
    writeResource: (
      spec: string,
      name: string,
      value: Record<string, unknown>,
    ) => {
      assert(spec in model.resources, spec);
      if (spec === it.failing) return Promise.reject(new Error("disk full"));
      assert(/^[a-z0-9_-]+$/.test(name), name);
      const schema =
        model.resources[spec as keyof typeof model.resources].schema;
      assertEquals(schema.safeParse(value).error, undefined, spec);
      data.set(name, structuredClone(value));
      order.push(`${name} after ${gh.posts.length}p${gh.patches.length}c`);
      return Promise.resolve({ name });
    },
    readResource: (name: string) => Promise.resolve(data.get(name) ?? null),
    logger: {
      info: (m: string, p: Record<string, unknown> = {}) => {
        log.push(m.replace(/\{(\w+)\}/g, (_, k) => String(p[k])));
      },
    },
  };
  const real = { ...behaviour };
  const use = async <T>(work: () => Promise<T>) => {
    Object.assign(
      behaviour,
      makeBehaviour({
        gh: gh.gh,
        sleep: () => Promise.resolve(),
        now: () => new Date("2026-12-23T10:00:00Z"),
      }),
    );
    try {
      return await work();
    } finally {
      Object.assign(behaviour, real);
    }
  };
  // deno-lint-ignore no-explicit-any
  type Any = any;
  const it = {
    /** The kind of record that can't be stored. */
    failing: "",
    gh,
    data,
    order,
    log,
    run: (over: Record<string, unknown> = {}) =>
      use(async () => {
        const args = RunArgsSchema.parse({
          repo: "puddle-works/demo",
          number: 7,
          reason: "No longer needed.",
          ...over,
        });
        await model.methods.run.execute(args, context);
        return (data.get("result") as Any).items[0] as Any;
      }),
    preview: (repo = "puddle-works/demo", number = 7) =>
      use(async () => {
        await model.methods.preview.execute({ repo, number }, context);
        return (data.get("preview") as Any).items as Any[];
      }),
    item: () => (data.get("result") as Any)?.items[0] as Any,
    posted: () =>
      [...data].filter(([k]) => k.startsWith("posted-")).map(([, v]) =>
        v as Any
      ),
  };
  return it;
}

/** A world with one item. */
function withItem(over: Parameters<FakeGitHub["add"]>[0] = {}) {
  const w = world();
  w.gh.add(over);
  return w;
}

// ------------------------------------------------------------------ AC1, AC2

async function posts(pull: boolean) {
  const w = withItem({ pull });
  const item = await w.run({
    post: true,
    links: "https://example.com/a #12\npuddle-works/other#3",
  });
  assertEquals(w.gh.posts.length, 1);
  assertEquals(
    w.gh.posts[0].body,
    "No longer needed.\n\n**Links**\n- https://example.com/a\n- #12\n- puddle-works/other#3",
  );
  assertEquals(item.outcome, "posted");
  assertEquals(
    item.commentUrl,
    "https://github.com/puddle-works/demo/issues/7#issuecomment-1000",
  );
  assertEquals(w.posted()[0].commentUrl, item.commentUrl);
  assertEquals(w.posted()[0].comment, w.gh.posts[0].body);
  assertEquals(w.gh.patches, []);
}
Deno.test("AC1: with post, one comment with the reason and links goes on the issue and its address is recorded", () =>
  posts(false));
Deno.test("AC1: with post, one comment with the reason and links goes on the pull request and its address is recorded", () =>
  posts(true));

async function shows(name: string, pull: boolean) {
  const w = withItem({ pull });
  const item = await w.run({ testResults: "3 passed" });
  assertEquals([w.gh.posts, w.gh.patches], [[], []]);
  assertEquals(item.outcome, "preview");
  assertStringIncludes(
    item.text,
    "No longer needed.\n\n**Test results**\n```text\n3 passed\n```",
  );
  assertStringIncludes(item.text, `puddle-works/demo#7 (${name}, open)`);
  assertEquals(w.posted(), []);
}
Deno.test("AC2: without post nothing is sent for the issue, and the comment is shown", () =>
  shows("issue", false));
Deno.test("AC2: without post nothing is sent for the pull request, and the comment is shown", () =>
  shows("pull request", true));

// ------------------------------------------------------------------- AC3

async function closes(pull: boolean) {
  const w = withItem({ pull });
  const item = await w.run({ ...CLOSE, guards: "open, not-merged" });
  assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 1]);
  assertEquals(item.outcome, "closed");
  assertEquals(item.finalState, "closed");
  assertEquals(w.posted()[0].outcome, "closed");
  assertEquals(w.posted()[0].finalState, "closed");
  if (pull) {
    assertEquals(w.gh.patches[0], {
      path: "repos/puddle-works/demo/pulls/7",
      body: { state: "closed" },
    });
    assertStringIncludes(w.gh.posts[0].body, "Close reason: not planned");
    assertEquals(item.finalStateReason, "");
  } else {
    assertEquals(w.gh.patches[0], {
      path: "repos/puddle-works/demo/issues/7",
      body: { state: "closed", state_reason: "not_planned" },
    });
    assertFalse(w.gh.posts[0].body.includes("Close reason"));
    assertEquals(item.finalStateReason, "not_planned");
  }
}
Deno.test("AC3: with close and passing guards the issue is closed after posting, and the final state recorded", () =>
  closes(false));
Deno.test("AC3: with close and passing guards the pull request is closed after posting, and the final state recorded", () =>
  closes(true));

Deno.test("AC3: each close reason reaches an issue, and a duplicate names its replacement", async () => {
  for (
    const [given, sent] of [
      ["completed", "completed"],
      [
        "Not Planned",
        "not_planned",
      ],
      ["not_planned", "not_planned"],
      ["duplicate", "duplicate"],
    ]
  ) {
    const w = withItem();
    w.gh.add({ number: 12 });
    await w.run({
      ...CLOSE,
      closeReason: given,
      ...(given === "duplicate"
        ? { replacement: "#12", guards: "replacement-exists" }
        : {}),
    });
    assertEquals(w.gh.patches[0].body.state_reason, sent);
    assertEquals(
      w.gh.posts[0].body.includes("\n\nDuplicate of #12"),
      given === "duplicate",
    );
  }
});

Deno.test("the comment is recorded before the close is sent", async () => {
  const w = withItem();
  await w.run(CLOSE);
  assertEquals(w.order[0], "posted-puddle-works__demo__7__1000 after 1p0c");
});

// ------------------------------------------------------------------ AC4

Deno.test("AC4: a guard that fails before posting: comment posted, not closed, guard named", async () => {
  const cases = [
    {
      add: { state: "closed" as const, stateReason: "completed" },
      over: { guards: "open" },
      guard: "open",
    },
    {
      add: {
        pull: true,
        state: "closed" as const,
        mergedAt: "2026-12-01T00:00:00Z",
      },
      over: { guards: "not-merged" },
      guard: "not-merged",
    },
    {
      add: {},
      over: {
        guards: "open,replacement-exists",
        closeReason: "duplicate",
        replacement: "#99",
      },
      guard: "replacement-exists",
    },
  ];
  for (const { add, over, guard } of cases) {
    const w = withItem(add);
    const error = await assertRejects(
      () => w.run({ ...CLOSE, ...over }),
      Error,
      guard,
    );
    assertStringIncludes(error.message, "not closed");
    assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 0]);
    assertEquals(w.item().outcome, "not-closed");
    assertEquals(
      w.item().guards.find((g: { name: string }) => g.name === guard).status,
      "failed",
    );
    // A comment never announces a close that was already refused.
    assertEquals(w.gh.posts[0].body, "No longer needed.");
    assertEquals(w.posted()[0].outcome, "not-closed");
  }
});

Deno.test("AC4: a guard is checked again right before closing", async () => {
  const changes: Array<[string, (w: ReturnType<typeof world>) => void]> = [
    ["open", (w) => w.gh.items[0].state = "closed"],
    ["not-merged", (w) => {
      w.gh.items[0].state = "closed";
      w.gh.items[0].mergedAt = "2026-12-23T10:00:00Z";
    }],
  ];
  for (const [guard, change] of changes) {
    const w = withItem({ pull: true });
    w.gh.afterPost = () => change(w);
    await assertRejects(() => w.run({ ...CLOSE, guards: guard }), Error, guard);
    assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 0]);
  }
});

Deno.test("AC4: a guard that can't be checked refuses the close", async () => {
  const w = withItem();
  w.gh.add({ number: 12 });
  w.gh.onGet = (path) => path.endsWith("/issues/12") ? http(502) : undefined;
  await assertRejects(
    () =>
      w.run({
        ...CLOSE,
        closeReason: "duplicate",
        replacement: "#12",
        guards: "replacement-exists",
      }),
    Error,
    "replacement-exists could not be checked",
  );
  assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 0]);
});

Deno.test("AC4: an item that can't be read again after posting isn't closed", async () => {
  const w = withItem();
  w.gh.onGet = (path, nth) =>
    path.endsWith("/issues/7") && nth === 2 ? TIMED_OUT : undefined;
  await assertRejects(() => w.run(CLOSE), Error, "could not be checked");
  assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 0]);
});

Deno.test("a replacement that moved is not taken as existing", async () => {
  const w = withItem();
  w.gh.add({ repo: "puddle-works/new", number: 1 });
  w.gh.moved.set("puddle-works/demo#12", "puddle-works/new#1");
  await assertRejects(
    () =>
      w.run({
        ...CLOSE,
        closeReason: "duplicate",
        replacement: "https://github.com/puddle-works/demo/issues/12",
        guards: "replacement-exists",
      }),
    Error,
    "replacement-exists",
  );
  assertEquals(w.gh.patches, []);
});

// ------------------------------------------------------------- AC5 and refusals

/** Expects a refusal before gh is started, and nothing stored. */
async function refused(over: Record<string, unknown>, why: string) {
  const w = withItem();
  await assertRejects(() => w.run(over), Error, why);
  assertEquals(w.gh.calls, [], JSON.stringify(over));
  assertEquals([...w.data.keys()], []);
}

Deno.test("AC5: close without post is refused before anything is read or written", async () => {
  await refused({ ...CLOSE, post: false }, "close needs post");
});

Deno.test("AC7: a repository of any other owner is refused, whole names ignoring case", async () => {
  for (
    const repo of [
      "someone/demo",
      "puddle-works-2/demo",
      "puddle/demo",
      "alex/demo",
    ]
  ) {
    for (const post of [false, true]) {
      await refused({ repo, post }, "allowedOwners");
    }
  }
  for (const repo of ["Puddle-Works/demo", "ALEX-example/demo"]) {
    const w = withItem({ repo });
    assertEquals((await w.run({ repo })).outcome, "preview");
  }
  const w = withItem();
  await assertRejects(() => w.preview("someone/demo"), Error, "allowedOwners");
  assertEquals(w.gh.calls, []);
});

Deno.test("AC7: an allowedOwners setting with no name in it refuses every repository", async () => {
  const gh = new FakeGitHub();
  const b = makeBehaviour({
    gh: gh.gh,
    sleep: () => Promise.resolve(),
    now: () => new Date(),
  });
  const args = RunArgsSchema.parse({ repo: "puddle-works/demo", number: 7 });
  for (const allowedOwners of ["", " , "]) {
    await assertRejects(
      () => b.run(args, { allowedOwners }),
      Error,
      "allowedOwners",
    );
  }
  assertEquals(gh.calls, []);
});

Deno.test("wrong input is refused before gh is started", async () => {
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ repo: "demo" }, "owner/name"],
    [{ repo: "puddle-works/.." }, "owner/name"],
    [{ repo: "puddle-works/a/b" }, "owner/name"],
    [{ repo: "puddle-works/a?b" }, "owner/name"],
    [{ number: 0 }, "number"],
    [{ number: -3 }, "number"],
    [{ post: true, reason: " \n" }, "reason"],
    [{ ...CLOSE, closeReason: "" }, "closeReason"],
    [{ ...CLOSE, closeReason: "wontfix" }, "closeReason"],
    [{ ...CLOSE, guards: "" }, "names no guard"],
    [{ ...CLOSE, guards: " , " }, "names no guard"],
    [{ ...CLOSE, guards: "open,mergd" }, "mergd"],
    [{ guards: "mergd" }, "mergd"],
    [{ ...CLOSE, closeReason: "duplicate" }, "replacement"],
    [{ ...CLOSE, replacement: "#12" }, "replacement"],
    [
      { ...CLOSE, closeReason: "duplicate", replacement: "#7" },
      "itself",
    ],
    [
      {
        ...CLOSE,
        closeReason: "duplicate",
        replacement: "https://github.com/Puddle-Works/demo/pull/7",
      },
      "itself",
    ],
    [
      { ...CLOSE, closeReason: "duplicate", replacement: "twelve" },
      "replacement",
    ],
    [{ post: true, closeReason: "completed" }, "close is off"],
    [{ post: true, guards: "open" }, "close is off"],
    [{ post: true, replacement: "#12" }, "close is off"],
    [{ links: "http://example.com" }, "links"],
    [{ links: "javascript:alert(1)" }, "links"],
    [{ links: "https://user:pass@example.com/" }, "links"],
    [{ links: "example.com" }, "links"],
    [{ links: "https://" }, "links"],
    [{ reason: "x".repeat(65_537) }, "65,536"],
  ];
  for (const [over, why] of cases) await refused(over, why);
});

Deno.test("a comment of exactly GitHub's limit is allowed", async () => {
  const w = withItem();
  await w.run({ post: true, reason: "x".repeat(65_536) });
  assertEquals(w.gh.posts.length, 1);
});

Deno.test("a close whose only guard doesn't apply is refused before posting", async () => {
  for (
    const over of [
      { ...CLOSE, guards: "not-merged" },
      { ...CLOSE, guards: "replacement-exists" },
      { ...CLOSE, guards: "not-merged,replacement-exists" },
    ]
  ) {
    const w = withItem();
    await assertRejects(() => w.run(over), Error, "applies");
    assertEquals(w.gh.posts, []);
  }
});

// ------------------------------------------------------------------ AC6

Deno.test("AC6: an item that doesn't exist is reported as not found and nothing is posted", async () => {
  const w = world();
  await w.run();
  assertEquals(w.item(), undefined);
  assertEquals(await w.preview(), []);
  assert(w.log.includes("No issue or PR matches that number."));
  await assertRejects(
    () => w.run({ post: true }),
    Error,
    "No issue or PR matches",
  );
  w.gh.onGet = () => http(410, "This issue was deleted");
  await assertRejects(
    () => w.run(CLOSE),
    Error,
    "No issue or PR matches",
  );
  assertEquals(w.gh.posts, []);
});

Deno.test("AC6: an item that can't be read fails as not found or unreadable, and nothing is posted", async () => {
  const replies = [
    http(401),
    http(403),
    http(500),
    TIMED_OUT,
    { ...TIMED_OUT, timedOut: false },
    ok([]),
    ok({ number: 7 }),
    { code: 0, stdout: "<html>", stderr: "", timedOut: false },
    { code: 4, stdout: "", stderr: "run gh auth login", timedOut: false },
  ];
  for (const reply of replies) {
    const w = withItem();
    w.gh.onGet = () => reply;
    for (const work of [() => w.run(), () => w.run(CLOSE), () => w.preview()]) {
      const e = await assertRejects(
        work,
        Error,
        "not found or could not be read",
      );
      assertStringIncludes(e.message, "Nothing was posted");
    }
    assertEquals(w.gh.posts, []);
  }
});

Deno.test("a transferred issue or a repository renamed to another owner is not followed", async () => {
  const w = world();
  w.gh.add({ repo: "someone/else", number: 40 });
  w.gh.moved.set("puddle-works/demo#7", "someone/else#40");
  for (const work of [() => w.run(), () => w.run(CLOSE), () => w.preview()]) {
    await assertRejects(work, Error, "moved to someone/else#40");
  }
  w.gh.add({ repo: "someone/demo" });
  w.gh.moved.set("puddle-works/demo#7", "someone/demo#7");
  await assertRejects(() => w.run(CLOSE), Error, "moved to someone/demo#7");
  assertEquals([w.gh.posts, w.gh.patches], [[], []]);
});

// ------------------------------------------------------- posts that go wrong

Deno.test("the first comment in a repository can be posted", async () => {
  const w = withItem();
  assertEquals(w.gh.comments, []);
  assertEquals((await w.run({ post: true })).outcome, "posted");
});

Deno.test("nothing is posted when the login or the newest comment can't be read", async () => {
  for (const what of ["user", "sort=created"]) {
    const w = withItem();
    w.gh.onGet = (path) => path.includes(what) ? http(500) : undefined;
    await assertRejects(() => w.run(CLOSE), Error, "Nothing was posted");
    assertEquals(w.gh.posts, []);
  }
});

Deno.test("a refused post fails the run and closes nothing", async () => {
  for (const status of [403, 404, 410, 422, 429]) {
    const w = withItem();
    w.gh.postFault = { result: http(status), arrives: false };
    await assertRejects(() => w.run(CLOSE), Error, "was not posted");
    assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 0]);
    assertEquals(w.item().outcome, "post-refused");
    assertEquals(w.posted(), []);
    // It leaves no trace of a comment that was never there.
    assertStringIncludes(
      (await w.preview())[0].text,
      "No comment is prepared",
    );
  }
});

const UNKNOWN = [
  TIMED_OUT,
  http(502),
  http(500),
  http(408),
  { code: 1, stdout: "", stderr: "connection reset", timedOut: false },
  ok({ id: 5 }),
  ok({ html_url: "https://github.com/x" }),
  { code: 0, stdout: "cut o", stderr: "", timedOut: false },
];

Deno.test("a post whose result isn't known, but which arrived, is found, never resent, and nothing is closed", async () => {
  for (const result of UNKNOWN) {
    const w = withItem();
    w.gh.postFault = { result, arrives: true };
    await assertRejects(() => w.run(CLOSE), Error, "issuecomment-1000");
    assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 0]);
    assertEquals(w.item().outcome, "post-unknown");
    assertStringIncludes(w.posted()[0].commentUrl, "issuecomment-1000");
  }
});

Deno.test("a post that didn't arrive is not known, whatever older or other comments say the same", async () => {
  for (const result of UNKNOWN) {
    const w = withItem();
    const same = {
      repo: "puddle-works/demo",
      number: 7,
      body: "No longer needed.",
    };
    w.gh.comments.push({ ...same, id: 900, login: "alex" });
    w.gh.postFault = { result, arrives: false };
    w.gh.afterPost = () =>
      w.gh.comments.push({ ...same, id: 1500, login: "sam" });
    await assertRejects(() => w.run(CLOSE), Error, "not known");
    assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 0]);
    assertEquals(w.item().commentUrl, "");
    assertEquals(w.posted()[0].outcome, "post-unknown");
  }
});

Deno.test("a post that arrived is found past the first page, with line endings changed by GitHub", async () => {
  const w = withItem();
  for (let id = 1; id <= 250; id++) {
    w.gh.comments.push({
      id,
      repo: "puddle-works/demo",
      number: 7,
      login: "sam",
      body: "+1",
    });
  }
  w.gh.postFault = { result: TIMED_OUT, arrives: true };
  w.gh.afterPost = () => {
    const last = w.gh.comments.at(-1)!;
    last.body = last.body.replaceAll("\n", "\r\n") + "\n";
  };
  await assertRejects(
    () => w.run({ post: true, reason: "one\ntwo" }),
    Error,
    "issuecomment-1000",
  );
  assertEquals(w.gh.posts.length, 1);
});

Deno.test("an unknown post whose comments can't be read stays not known", async () => {
  const w = withItem();
  w.gh.postFault = { result: TIMED_OUT, arrives: true };
  w.gh.onGet = (path) =>
    path.includes("page=") && !path.includes("sort") ? http(502) : undefined;
  await assertRejects(() => w.run({ post: true }), Error, "not known");
  assertEquals(w.item().commentUrl, "");
});

Deno.test("when a posted comment can't be recorded, nothing is closed and the address is given", async () => {
  const gh = new FakeGitHub();
  gh.add();
  const b = makeBehaviour({
    gh: gh.gh,
    sleep: () => Promise.resolve(),
    now: () => new Date(),
  });
  const args = RunArgsSchema.parse({
    repo: "puddle-works/demo",
    number: 7,
    reason: "x",
    ...CLOSE,
  });
  await assertRejects(
    () => b.post(args, SETTINGS, () => Promise.reject(new Error("disk full"))),
    Error,
    "issuecomment-1000",
  );
  assertEquals([gh.posts.length, gh.patches.length], [1, 0]);
});

Deno.test("when storing fails later, the error still says what happened on GitHub", async () => {
  const start = (failFrom: number) => {
    const gh = new FakeGitHub();
    gh.add();
    const b = makeBehaviour({
      gh: gh.gh,
      sleep: () => Promise.resolve(),
      now: () => new Date(),
    });
    let stores = 0;
    const work = () =>
      b.post(
        RunArgsSchema.parse({
          repo: "puddle-works/demo",
          number: 7,
          reason: "x",
          ...CLOSE,
        }),
        SETTINGS,
        () =>
          ++stores >= failFrom
            ? Promise.reject(new Error("disk full"))
            : Promise.resolve(),
      );
    return { gh, work };
  };
  const closed = start(2);
  let e = await assertRejects(closed.work, Error, "could not be recorded");
  assertStringIncludes(e.message, "issuecomment-1000");
  assertStringIncludes(e.message, "It is closed");
  const lost = start(1);
  lost.gh.postFault = { result: TIMED_OUT, arrives: false };
  e = await assertRejects(lost.work, Error, "could not be recorded");
  assertStringIncludes(e.message, "not known");
});

Deno.test("a failure after a comment warns that another run sends it again; a refused post doesn't", async () => {
  const again = "sends the comment again";
  const a = withItem();
  a.gh.patchFault = { result: http(403), arrives: false };
  await assertRejects(() => a.run(CLOSE), Error, again);
  const b = withItem({ state: "closed" });
  await assertRejects(() => b.run(CLOSE), Error, again);
  const c = withItem();
  c.gh.postFault = { result: http(403), arrives: false };
  const e = await assertRejects(() => c.run(CLOSE), Error);
  assertFalse(e.message.includes(again));
});

// ------------------------------------------------------- closes that go wrong

Deno.test("a close GitHub ignores or refuses is not called closed, and is sent once", async () => {
  for (
    const result of [ok({}), http(403), http(422), TIMED_OUT, http(502)]
  ) {
    const w = withItem();
    w.gh.patchFault = { result, arrives: false };
    await assertRejects(() => w.run(CLOSE), Error, "still open");
    assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 1]);
    assertEquals([w.item().outcome, w.item().finalState], [
      "not-closed",
      "open",
    ]);
  }
});

Deno.test("a close that timed out but worked is closed, from the read-back", async () => {
  const w = withItem();
  w.gh.patchFault = { result: TIMED_OUT, arrives: true };
  assertEquals((await w.run(CLOSE)).outcome, "closed");
  assertEquals(w.gh.patches.length, 1);
});

Deno.test("a read-back that fails gives state not known", async () => {
  const w = withItem();
  w.gh.onGet = (path, nth) =>
    path.endsWith("/issues/7") && nth > 2 ? http(502) : undefined;
  await assertRejects(() => w.run(CLOSE), Error, "state is not known");
  assertEquals(w.item().outcome, "close-unknown");
  assertEquals(w.item().finalState, "");
});

Deno.test("a read-back that is late is read again", async () => {
  const w = withItem();
  const open = w.gh.items[0];
  w.gh.onGet = (path, nth) =>
    path.endsWith("/issues/7") && nth === 3
      ? ok({
        number: 7,
        title: open.title,
        state: "open",
        state_reason: null,
        html_url: "https://github.com/puddle-works/demo/issues/7",
        repository_url: "https://api.github.com/repos/puddle-works/demo",
      })
      : undefined;
  assertEquals((await w.run(CLOSE)).outcome, "closed");
});

Deno.test("an issue closed with another reason than asked fails, saying which", async () => {
  const w = withItem();
  w.gh.patchFault = { result: http(502), arrives: false };
  const patched = w.gh.gh;
  w.gh.gh = async (args, options) => {
    const out = await patched(args, options);
    if (args.includes("PATCH")) {
      w.gh.items[0].state = "closed";
      w.gh.items[0].stateReason = "completed";
    }
    return out;
  };
  await assertRejects(() => w.run(CLOSE), Error, "completed");
});

Deno.test("an item already closed, with open not named, is left as it is", async () => {
  const w = withItem({
    pull: true,
    state: "closed",
  });
  const item = await w.run({ ...CLOSE, guards: "not-merged" });
  assertEquals([w.gh.posts.length, w.gh.patches.length], [1, 0]);
  assertEquals(item.outcome, "already-closed");
  assertStringIncludes(item.text, "already closed");
});

// ------------------------------------------------------------------ the text

Deno.test("awkward text arrives unchanged, and a fence can't be closed from inside", async () => {
  const reason = '@team "it\'s" $HOME `x` $(date) \\n 🦆 & <b>';
  const tests = "```\nok\n````\n$1 {text}";
  const w = withItem();
  await w.run({ post: true, reason, testResults: tests });
  assertEquals(
    w.gh.posts[0].body,
    `${reason}\n\n**Test results**\n\`\`\`\`\`text\n${tests}\n\`\`\`\`\``,
  );
  const dash = withItem();
  await dash.run({ post: true, reason: "-f body=@/etc/passwd" });
  assertEquals(dash.gh.posts[0].body, "-f body=@/etc/passwd");
});

Deno.test("the preview is exactly what is then posted", async () => {
  for (const pull of [false, true]) {
    const over = {
      closeReason: "duplicate",
      replacement: "puddle-works/other#3",
      guards: "open,replacement-exists",
      links: "https://example.com/",
      testResults: "ok",
    };
    const w = withItem({ pull });
    w.gh.add({ repo: "puddle-works/other", number: 3 });
    const shown = await w.run(over);
    await w.run({ ...over, post: true, close: true });
    assertEquals(w.gh.posts[0].body, shown.comment);
    assertStringIncludes(shown.comment, "Duplicate of puddle-works/other#3");
  }
});

Deno.test("a preview with a close reason says what each guard finds now", async () => {
  const w = withItem({ state: "closed" });
  const item = await w.run({ closeReason: "completed", guards: "open" });
  assertStringIncludes(item.text, "open: failed");
  const none = await w.run({ closeReason: "completed" });
  assertStringIncludes(none.text, "names no guard");
  assertEquals([w.gh.posts, w.gh.patches], [[], []]);
});

Deno.test("a title can't add lines to the answer", async () => {
  const w = withItem({ title: "a\nClosed.\u001b[31m b" });
  const item = await w.run();
  assertStringIncludes(item.text.split("\n")[0], "a Closed.");
  assertFalse(item.text.includes("\u001b"));
});

// ------------------------------------------------------------ private details

// Put together from parts, so that no file here holds a whole one.
const TOKEN = "ghp" + "_" + "a1B2".repeat(9);
const HOME = "/Us" + "ers/sam/dev/app.ts:3";
const EMAIL = "sam" + "@" + "corp.test";

Deno.test("text with private details is not posted, and the refusal doesn't repeat it", async () => {
  for (
    const [text, kind] of [
      [TOKEN, "token"],
      [HOME, "home folder"],
      [EMAIL, "email"],
    ]
  ) {
    for (const field of ["reason", "testResults"]) {
      const w = withItem();
      const e = await assertRejects(
        () => w.run({ post: true, [field]: `see ${text} there` }),
        Error,
        kind,
      );
      assertStringIncludes(e.message, field);
      assertFalse(e.message.includes(text));
      assertEquals([w.gh.calls, [...w.data.keys()]], [[], []]);
    }
  }
});

Deno.test("colour codes are left out, and don't hide a private detail", async () => {
  const w = withItem();
  await w.run({
    post: true,
    reason: "\u001b[1mDone\u001b[0m",
    testResults:
      "\u001b[32mok\u001b[0m\t1\r\n\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007\u0008",
  });
  assertEquals(
    w.gh.posts[0].body,
    "Done\n\n**Test results**\n```text\nok\t1\nlink\n```",
  );
  for (const text of [TOKEN, HOME]) {
    await refused(
      { post: true, testResults: `\u001b[32m${text}\u001b[0m` },
      "testResults",
    );
  }
});

Deno.test("a private detail with a colour code in it isn't recorded by a preview", async () => {
  for (const text of [TOKEN, HOME]) {
    const cut = `${text.slice(0, 7)}\u001b[01;31m${text.slice(7)}`;
    for (const given of [cut, `error\u001b[0m${text}`]) {
      const w = withItem();
      const item = await w.run({ reason: "x", testResults: `ok\n${given}` });
      assertStringIncludes(item.text, "could not be posted");
      const all = JSON.stringify([...w.data, w.log]);
      for (const part of [text, text.slice(0, 7), text.slice(7)]) {
        assertFalse(all.includes(part), part);
      }
      assertStringIncludes(all, "ok");
    }
  }
});

Deno.test("a private detail that a colour code joins to a link isn't shown or recorded", async () => {
  for (const text of [TOKEN, HOME]) {
    const w = withItem();
    const links = `https://example.com/a\u001b[0m${text}\n#12`;
    const item = await w.run({ links });
    assertStringIncludes(item.text, "could not be posted");
    assertStringIncludes(item.text, "- #12");
    assertFalse(JSON.stringify([...w.data, w.log, item]).includes(text));
  }
});

Deno.test("when the result can't be stored after a post, the error says what was posted", async () => {
  for (const failing of ["result", "prepared"]) {
    const w = withItem();
    w.failing = failing;
    const e = await assertRejects(
      () => w.run(CLOSE),
      Error,
      "could not be recorded",
    );
    assertStringIncludes(e.message, "issuecomment-1000");
    assertStringIncludes(e.message, "It is closed");
    assertStringIncludes(e.message, "sends the comment again");
    const p = withItem();
    p.failing = failing;
    const plain = await assertRejects(() => p.run(), Error, "disk full");
    assertFalse(plain.message.includes("again"));
  }
});

Deno.test("what follows the address of a replacement isn't recorded", async () => {
  const w = withItem();
  w.gh.add({ number: 12 });
  await w.run({
    closeReason: "duplicate",
    replacement: "https://github.com/puddle-works/demo/issues/12?key=hunter22",
  });
  assertFalse(JSON.stringify([...w.data, w.log]).includes("hunter22"));
});

Deno.test("a preview of such text warns, hides it everywhere, and keeps the earlier prepared comment", async () => {
  const w = withItem();
  await w.run({ reason: "A good one." });
  for (const text of [TOKEN, HOME, EMAIL]) {
    const item = await w.run({ reason: `see ${text}`, testResults: text });
    assertStringIncludes(item.text, "could not be posted");
    assertFalse(JSON.stringify([...w.data, w.log]).includes(text));
  }
  await w.run({ reason: "" });
  assertStringIncludes(w.item().text, "reason");
  assertStringIncludes((await w.preview())[0].text, "A good one.");
});

// ------------------------------------------------------------ preview by phrase

Deno.test("the preview shows the comment last prepared, with the item as it is now", async () => {
  const w = withItem({ pull: true });
  await w.run({ reason: "First." });
  await w.run({ reason: "Second." });
  w.gh.items[0].state = "closed";
  w.gh.items[0].mergedAt = "2026-12-23T09:00:00Z";
  const [item] = await w.preview("Puddle-Works/Demo");
  assertStringIncludes(item.text, "(pull request, merged): Tidy the shed");
  assertStringIncludes(item.text, "Second.");
  assertFalse(item.text.includes("First."));
  assertEquals(
    PreviewResultSchema.safeParse(w.data.get("preview")).success,
    true,
  );
});

Deno.test("the preview says when none is prepared, when it was posted, and when that isn't known", async () => {
  const w = withItem();
  assertStringIncludes((await w.preview())[0].text, "No comment is prepared");
  await w.run();
  await w.run({ post: true });
  assertStringIncludes(
    (await w.preview())[0].text,
    "already posted: https://github.com/puddle-works/demo/issues/7#issuecomment-1000",
  );
  w.gh.postFault = { result: TIMED_OUT, arrives: false };
  await assertRejects(() => w.run({ post: true }));
  assertStringIncludes((await w.preview())[0].text, "not known");
});

Deno.test("the preview only reads GitHub, and one item's comment isn't shown for another", async () => {
  const w = withItem();
  w.gh.add({ number: 8 });
  await w.run();
  w.gh.calls.length = 0;
  await w.preview();
  assertStringIncludes(
    (await w.preview("puddle-works/demo", 8))[0].text,
    "No comment is prepared",
  );
  for (const call of w.gh.calls) assertEquals(call.length, 4, call.join(" "));
  assertEquals([w.gh.posts, w.gh.patches], [[], []]);
});

Deno.test("names that look alike are kept apart", async () => {
  const w = world();
  const repos = ["puddle-works/a.b", "puddle-works/a_b", "puddle-works/.a"];
  for (const repo of repos) w.gh.add({ repo });
  for (const repo of repos) await w.run({ repo, reason: `for ${repo}!` });
  for (const repo of repos) {
    assertStringIncludes((await w.preview(repo))[0].text, `for ${repo}!`);
  }
});

Deno.test("results fit their schema when nothing was found", async () => {
  const w = world();
  await w.run();
  assert(ResultSchema.safeParse(w.data.get("result")).success);
});
