# Walkthrough review rounds

## Local verdict

When the reviewer submits, the hub writes `feedback.json` alongside `data.json` and keeps serving. Wait for that file and read the verdict, line comments, file comments, and replies.

| Verdict | Action |
| --- | --- |
| `QUESTIONS` | Answer every comment against the current code. Keep the code as reviewed and show the answers as threads in the next round. |
| `FIX` | Address the approved feedback, starting with the reviewer's own comments and then approved agent drafts. Run the relevant checks and describe the outcome of each comment in the next round. |
| `APPROVE` | The verdict authorizes committing the reviewed changes, pushing, and opening a PR, subject to any limits the user set in chat. Use the walkthrough summary for the commit message. Create a branch first if on the default branch. Open a draft PR unless `ready_for_review` is true. Report the result and PR link. |

## Build the next round

1. Use **Capture the change** in the [main workflow](../SKILL.md) to refresh the complete `change.diff`. Save the changes since the last review as `round.diff`, using the previous and new snapshot trees locally or the previous and new head SHAs for a PR.
2. Review `round.diff`. Rebuild the page data for the full change. Keep earlier drafts that the reviewer neither approved nor dismissed, updating their anchors to the new diff, and add the new findings. For local rounds, carry forward the previous comments with their answers as threads. Set the round label and note using the [page data reference](page-data.md).
3. Render and smoke-test the page. Pass `--round round.diff` to both `render.py` and `serve.py`. Put each round's files in a new directory so prior feedback cannot be mistaken for a new submission. Record the new snapshot or head for the next round and hand over the verified URL.
