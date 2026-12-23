/** What counts as a private detail, and what must not. */
import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { hide, plain, privateDetails } from "./comment.ts";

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
  ["token", "\u001b[32mghp" + "_" + "a1B2".repeat(9)],
  ["token", "[32mghp" + "_" + "a1B2".repeat(9)],
  ["token", "[1;32msk" + "-ant-api03-" + "aB3_".repeat(8)],
  ["home folder path", "\u001b[0m/Us" + "ers/sam/x"],
  ["home folder path", "[36m/ho" + "me/sam/x"],
  ["home folder path", "cc -I/ho" + "me/sam/include -L/Us" + "ers/sam/lib"],
  ["home folder path", "/mnt/c/Us" + "ers/sam/x"],
  ["home folder path", "/System/Volumes/Data/Us" + "ers/sam/x"],
  ["home folder path", "DELETE /Us" + "ers/sam/x"],
  ["home folder path", "GET /Us" + "ers/sam/x"],
  ["home folder path", "DELETE /ho" + "me/sam/x"],
  ["home folder path", "/var/ho" + "me/sam/x"],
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
  "GET /ho" + "me/dashboard 200",
  "\u001b[32mGET\u001b[0m /ho" + "me/dashboard 200",
  "src/Data/Us" +
  "ers/User.cs and https://github.com/puddle-works/demo/blob/main/Data/Us" +
  "ers/User.cs",
  at("icon", "2x.PNG") + " " + at("SAM", "EXAMPLE.COM"),
  "/ho" + "me/linuxbrew/.linuxbrew/bin, /ho" + "me/node/app, /ho" +
  "me/circleci/project",
  at("getty", "tty1.service") + " " + at("foo", "1.0.0.tgz") + " " +
  at("zod", "4.0.0-beta.next") + " " + at("foo", "v2.1.x-rc.next"),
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
    assertEquals(privateDetails(`x ${text} y`), [kind], text);
    const hidden = hide(`before\nx ${text} y`);
    assertEquals(hidden, `before\n(line hidden: ${kind})`, text);
  }
});

Deno.test("a private detail is found with terminal codes before it, inside it or after a word", () => {
  const E = "\u001b";
  const codes = [
    `${E}(B${E}[m`, // tput sgr0
    `${E}[0m`,
    `${E}[40G`,
    `${E}[01;31m${E}[K`, // grep --color
    `${E}7`,
    `${E}]0;title\u0007`,
    `${E}]8;;https://example.com${E}\\`,
    `${E}P1$r0m${E}\\`,
    "\u009b1m",
    "\u0008",
  ];
  const token = "ghp" + "_" + "a1B2".repeat(9);
  const home = "/Us" + "ers/sam/x";
  for (const code of codes) {
    const shown = JSON.stringify(code);
    for (const [kind, text] of [["token", token], ["home folder path", home]]) {
      const inside = text.slice(0, 6) + code + text.slice(6);
      for (const t of [code + text, `error${code}${text}`, inside]) {
        assertEquals(privateDetails(t), [kind], shown);
        assertEquals(hide(t), `(line hidden: ${kind})`, shown);
      }
    }
    assertEquals(plain(`PASS${code} ok\n`), "PASS ok\n", shown);
  }
});

Deno.test("a private key is hidden to its end", () => {
  const line = (w: string) => `-----${w} ` + "RSA PRIVATE KEY-----";
  assertEquals(
    hide(`a\n${line("BEGIN")}\nMIIabc\ndef\n${line("END")}\nb`),
    "a\n(line hidden: token)\n(line hidden: token)\n(line hidden: token)\n(line hidden: token)\nb",
  );
});

Deno.test("the longest comment is checked quickly, whatever is in it", () => {
  for (
    const part of ["a", "a.", "sk-", "-I", "/mnt/", "@a.", "eyJ", "[0;", "a@"]
  ) {
    const start = performance.now();
    privateDetails(part.repeat(65_536 / part.length));
    assert(performance.now() - start < 1_500, part);
  }
});

Deno.test("look-alikes are left alone", () => {
  for (const text of FINE) {
    assertEquals(privateDetails(text), [], text);
    assertEquals(hide(text), plain(text));
  }
});
