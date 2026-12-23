# github-comment

Post one structured comment on a GitHub issue or pull request, and close it
only if the checks you name pass.

## Why you would use it

Closing issues as duplicate, not planned or replaced usually means a loop of
`gh` commands. Nothing records which comment went where, and one wrong number
closes the wrong item.

This extension handles one issue or pull request per run:

- It **shows** you the comment first. It sends nothing until you add `post=true`.
- It **posts** one comment, made from a reason, links and test results, and
  records its address.
- It **closes** the item only if you also add `close=true` and every guard you
  name passes. It then reads the item back and records how it ended up.

No model is called.

## Install

You need [gh](https://cli.github.com), signed in to github.com with
`gh auth login`.

```bash
swamp extension pull @puddleworks/github-comment
swamp behavior create @puddleworks/github-comment github-comment-model \
  --global-arg allowedOwners=your-org,your-name
```

`allowedOwners` lists the GitHub owners whose repositories it may comment in.
Any other repository is refused.

## Use it

See the comment. Nothing is sent:

```bash
swamp workflow run @puddleworks/github-comment \
  --input repo=your-org/your-repo --input number=12 \
  --input reason="Fixed in the last release." \
  --input links="#15 https://example.com/notes"
```

Post it: the same command with `--input post=true`.

Post it and close the item:

```bash
swamp workflow run @puddleworks/github-comment \
  --input repo=your-org/your-repo --input number=12 \
  --input reason="Replaced by a newer issue." \
  --input closeReason=duplicate --input replacement="#15" \
  --input guards=open,replacement-exists \
  --input post=true --input close=true
```

| Input         | What it is                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------- |
| `repo`        | The repository, as owner/name                                                               |
| `number`      | The issue or pull request number                                                            |
| `reason`      | Why you are commenting, as Markdown. Posting needs one                                      |
| `links`       | Optional. `https` addresses, `#12` or `owner/name#12`, separated by spaces or new lines     |
| `testResults` | Optional. Plain text, shown as a code block                                                 |
| `post`        | `true` posts the comment publicly, as your gh login. Default `false`                        |
| `close`       | `true` closes the item after posting. Needs `post`, `closeReason` and `guards`              |
| `closeReason` | `completed`, `not planned` or `duplicate`                                                   |
| `guards`      | The checks that must pass before closing, separated by commas. See below                    |
| `replacement` | For a duplicate: the item that replaces this one, as `#12`, `owner/name#12` or its address  |

GitHub keeps a close reason for issues only. For a pull request the reason goes
in the comment, as "Close reason: not planned", and in the record.

### Guards

| Guard                | Passes when                                                                   |
| -------------------- | ----------------------------------------------------------------------------- |
| `open`               | The item is still open                                                        |
| `not-merged`         | The pull request hasn't merged. Doesn't apply to an issue                     |
| `replacement-exists` | The replacement can be read, and hasn't moved. Applies to a duplicate only    |

A close with no guard, or with none that applies to the item, is refused before
anything is posted. Guards are checked before posting and again right before
closing. One that fails or can't be checked stops the close.

### Ask for the prepared comment

With [@puddleworks/recipes](https://swamp-club.com/extensions/@puddleworks/recipes)
you can ask:

```text
comment preview for your-org/your-repo#12
```

The answer is the comment you last prepared for that item by a run without
`post`, with the item as it is now. If you haven't prepared one, it says so. It
only reads.

The extension can write, so the recipe asks you first. To let the preview
answer straight away, add this to your `puddlerouter.yaml`:

```yaml
reads:
  - "@puddleworks/github-comment preview"
```

## What to know before you use it

- **Comments are public** in a public repository, and people are notified.
  Text that looks like a token, a home folder path or an email address is not
  posted: the run tells you which input holds it. This catches common shapes
  only, so read the preview.
- **Never pass it a token**, even for a preview. A preview hides each line with
  such text in its answer and in this extension's records, but swamp itself
  keeps the inputs of each run in your swamp repo.
- **Terminal colour codes** and other control characters are taken out of the
  text. The rest is posted as you wrote it.
- **On the command line, write a leading `@` as `\@`**, such as
  `--input reason="\@alex please look"`. swamp reads `@name` as a file.
- **If a guard stops the close, the comment is still posted**, and the run ends
  as failed. The answer names the guard.
- **Running again posts again**, and so does `swamp workflow resume`. A comment
  and its close belong to the same run, so a second try after a failed close
  adds a second comment. To close the item then, use gh.
- **A lost answer is never sent twice.** If GitHub doesn't say whether the
  comment arrived, the run looks for it, tells you what it found and stops
  without closing.
- An item that is already closed is never changed. If you didn't name `open`,
  the run says it was already closed.
- An issue that was transferred, or a repository that was renamed, is not
  followed. Use the new address.
- Someone can still change the item in the moment between the last check and the
  close.
- It doesn't edit or delete comments, merge, reopen, or handle several items.

## What it records

- `result`: the latest run.
- `posted-…`: one for each posted comment: its address, text and time, the
  guards, and the item's final state.
- `prepared-…`: the comment last prepared for an item, and whether it was
  posted since.

It uses gh's own sign-in, and doesn't read or store a token.

## For developers

```bash
make test
make contracts-check
make guardrails-check
```

The tests use a stand-in for gh and never reach GitHub. See
[CLAUDE.md](CLAUDE.md) for the purpose, what is out of scope and how it is
built.
