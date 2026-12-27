# Change Review Walkthrough

Review a pull request or uncommitted changes in one browser page. The walkthrough suggests a reading order and shows the diff, the changes worth focusing on, draft findings, and existing review threads. You can edit draft comments or add your own, and jump between drafts with the arrows on each comment (or `p` and `n`). A finding someone else already raised is drafted as a short agreeing reply on their thread. Diffs are syntax-highlighted by file type, offline. [Skill instructions](SKILL.md)

## Demo

The screenshots show a fictional PR that adds retries for transient export failures. This view shows the diff alongside an existing thread and an editable draft review comment.

![Review walkthrough showing a code diff, an existing thread, and an editable draft finding](../../docs/demo/change-review-walkthrough/inline-finding-and-thread.png)

![Review plan with focus areas and the suggested file order](../../docs/demo/change-review-walkthrough/review-plan.png)

![Pending review with comment decisions, the selected verdict, and the dependency map](../../docs/demo/change-review-walkthrough/pending-review-and-dependency-map.png)

## Requirements and review actions

The walkthrough uses Git, Python 3, Node.js, and a browser. One local review hub serves every walkthrough at its own URL, with an index of all of them. Remove a walkthrough from the index when you are done with it; `serve.py --stop` stops the hub. GitHub PRs also require an authenticated GitHub CLI (`gh`).

When a PR gets new commits, a description edit or new comments while its page is open, the page shows an edge tab in its right margin, which opens to Refresh and Dismiss; it never covers or shifts the page. Refresh reloads the diff, description and threads and keeps every draft, edit and comment of yours: one whose line changed is marked outdated instead of deleted. The summary, file notes and findings stay as written and are labelled with the head they were written at. `serve.py --refresh data.json` does the same from a script or hook.

- **PR review.** Submit posts the review you approve. For a rehearsal, run the page in dry-run mode.
- **Local review.** Submit can return questions or requested changes to the agent. Approving the changes authorizes the agent to commit, push, and open a PR.
