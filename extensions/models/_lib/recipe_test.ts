/** The recipe's tag: the phrase it answers, and those it leaves alone. */
import { assertEquals } from "jsr:@std/assert@1.0.19";
import { parse } from "jsr:@std/yaml@1.0.10";
import { model } from "../github_comment.ts";

const workflow = parse(
  await Deno.readTextFile(
    new URL(
      "../../../workflows/workflow-github-comment-recipe.yaml",
      import.meta.url,
    ),
  ),
) as {
  tags: { puddlerouterRecipe: string };
  jobs: Array<
    {
      steps: Array<
        { task: { methodName: string; inputs: Record<string, string> } }
      >;
    }
  >;
};
const tag = JSON.parse(workflow.tags.puddlerouterRecipe);
// As @puddleworks/recipes compiles it.
const pattern = new RegExp(`^(?:${tag.pattern})$`, "i");
const pieces = (phrase: string) => pattern.exec(phrase)?.slice(1);

Deno.test("the agreed phrase matches, with and without closing punctuation", () => {
  for (const end of ["", ".", "?", "!", " ?", "..."]) {
    assertEquals(
      pieces(`comment preview for puddle-works/harvester#12${end}`),
      ["puddle-works/harvester", "12"],
    );
  }
});

Deno.test("near misses are left alone", () => {
  for (
    const phrase of [
      "comment preview",
      "comment preview for #12",
      "comment preview for harvester#12",
      "comment preview for puddle-works/harvester",
      "comment preview for puddle-works/harvester#0",
      "comment preview for puddle-works/harvester#12 and #13",
      "comment preview for a/b/c#12",
      "post the comment preview for puddle-works/harvester#12",
      "close puddle-works/harvester#12",
    ]
  ) assertEquals(pieces(phrase), undefined, phrase);
});

Deno.test("it calls preview, which has no way to post or close", () => {
  const [step] = workflow.jobs.flatMap((j) => j.steps);
  assertEquals(step.task.methodName, "preview");
  assertEquals(Object.keys(step.task.inputs).sort(), ["number", "repo"]);
  assertEquals(Object.keys(tag.inputs).sort(), ["number", "repo"]);
  assertEquals(
    Object.keys(model.methods.preview.arguments.shape).sort(),
    ["number", "repo"],
  );
  assertEquals([tag.dataName, tag.each, tag.template, tag.empty], [
    "preview",
    { path: "items", line: "{text}" },
    "{lines}",
    "No issue or PR matches that number.",
  ]);
});
