/** The real way of starting a program, with a script in place of gh. */
import {
  assert,
  assertEquals,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.19";
import { makeRealGh } from "./gh.ts";

async function script(text: string, work: (path: string) => Promise<void>) {
  const dir = await Deno.makeTempDir();
  try {
    const path = `${dir}/stand-in`;
    await Deno.writeTextFile(path, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    await work(path);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("arguments and standard input arrive unchanged", async () => {
  await script(
    'printf "%s|" "$@"; cat; echo oops >&2; exit 3',
    async (path) => {
      const input = "a `b` $(c) 🦆\n".repeat(20_000);
      const out = await makeRealGh(path)(["-x", "$HOME", "a b"], { input });
      assertEquals(out.stdout, `-x|$HOME|a b|${input}`);
      assertEquals([out.code, out.stderr, out.timedOut], [3, "oops\n", false]);
    },
  );
});

Deno.test("a program that doesn't read its input or is missing doesn't break the run", async () => {
  await script("exec 0<&-; exit 1", async (path) => {
    const out = await makeRealGh(path)([], { input: "x".repeat(1_000_000) });
    assertEquals(out.code, 1);
  });
  const none = await makeRealGh("/nowhere/gh")(["api"]);
  assertEquals(none.code, null);
  assertStringIncludes(none.stderr, "could not start");
});

Deno.test("a program that hangs is stopped at the time limit", async () => {
  await script("sleep 20", async (path) => {
    const start = Date.now();
    const out = await makeRealGh(path)([], { timeoutMs: 300 });
    assertEquals([out.code, out.timedOut], [null, true]);
    assert(Date.now() - start < 5_000);
  });
});
