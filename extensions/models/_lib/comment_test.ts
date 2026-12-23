/** What counts as a private detail, and what must not. */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { privateDetails, redact } from "./comment.ts";

// Put together from parts, so that no file here holds a whole one.
const at = (a: string, b: string) => a + "@" + b;
const FLAGGED: Array<[string, string]> = [
  ["token", "gho" + "_" + "x".repeat(36)],
  ["token", "github" + "_pat_" + "A1".repeat(20)],
  ["token", "sk" + "-ant-api03-" + "aB3_".repeat(8)],
  ["token", "AKI" + "A" + "ABCDEFGH12345678"],
  ["token", "xox" + "b-123456789012-abcdefghij"],
  ["token", "-----BEGIN " + "OPENSSH PRIVATE KEY-----"],
  ["token", "ey" + "Jhbgciojiuzi1.ey" + "Jzdwiioiixmjm0.c2lnbmF0dXJl"],
  ["token", "npm" + "_" + "a1".repeat(18)],
  ["token", "glpat" + "-" + "a1_".repeat(8)],
  ["token", "Authorization: Bearer " + "abcdef0123456789abcdef"],
  ["token", "https://alex:" + "hunter22" + "@" + "example.com/x"],
  ["home folder path", "/Us" + "ers/sam/x"],
  ["home folder path", "file:///Us" + "ers/sam"],
  ["home folder path", "at /ho" + "me/sam/app/x.ts:3:1"],
  ["home folder path", "C:\\Us" + "ers\\Sam\\x"],
  ["home folder path", "projects/-Us" + "ers-sam-dev-app/x"],
  ["email address", at("sam", "corp.io")],
  ["email address", `Sam <${at("sam.o+x", "mail.corp.co.uk")}>`],
];
const FINE = [
  "npm:@std/assert@1.0.19 and jsr:@std/yaml@1",
  "uses: actions/checkout@v4.1.0",
  at("logo", "2x.png"),
  at("sam", "example.com"),
  at("1234+alex", "users.noreply.github.com"),
  at("noreply", "github.com"),
  at("git", "github.com:puddle-works/demo.git"),
  "@alex please look, @puddle-works/github-comment",
  "/ho" + "me/runner/work/demo/x.ts and /Us" + "ers/runner/work",
  "~/dev/demo/x.ts, /Users/<you>/x, $HOME/x",
  "https://example.com/users/sam and /api/users/sam",
  "commit fc3924eee82ce495835a419093ef3c02012e91f3",
  "risk-free sk-learn task-123, tokens: 512, password reset",
  "3 passed | 0 failed (12ms)",
  "npm_config_user_agent_string, npm_package_name",
  "the bearer responsibilities-and-duties of a sk-learn-compatible-estimator",
];

Deno.test("private details are found, named and hidden", () => {
  for (const [kind, text] of FLAGGED) {
    assertEquals(privateDetails(`x ${text} y`), [kind], kind);
    assertEquals(privateDetails(redact(`x ${text} y`)), [], kind);
  }
});

Deno.test("look-alikes are left alone", () => {
  for (const text of FINE) {
    assertEquals(privateDetails(text), [], text);
    assertEquals(redact(text), text);
  }
});
