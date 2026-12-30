# Change Review Walkthrough

Review a pull request or uncommitted changes in the browser, in three stages:

1. **Brief** shows the PR description, the questions only you can answer, and the files that are safe to skim.
2. **Review** goes through the files one at a time in a suggested order. Draft findings and existing review threads sit in the diff under their line. Add each draft to your review, edit it, or skip it.
3. **Send** lists what goes out and what is still undecided, next to the review summary and your verdict.

Scrolling runs on from one file into the next, and the route on the left follows along. Select line numbers to write your own comment. Next draft takes you to the next one you have not decided on, and the arrows on each comment (or `p` and `n`) step through all of them. The page follows your system's dark or light theme. A finding someone else already raised is drafted as a short agreeing reply on their thread. Diffs are syntax-highlighted by file type, offline. [Skill instructions](SKILL.md)

## Demo

The screenshots show a fictional PR that puts warehouse-local dates on shipping manifests.

![Brief with the PR description, a question that needs judgment, and the files to skim](../../docs/demo/change-review-walkthrough/brief.png)

![Review of a file, with an existing thread and a draft finding inside the diff](../../docs/demo/change-review-walkthrough/review.png)

![Send page with the comments in the review, the summary, and the verdict](../../docs/demo/change-review-walkthrough/send.png)

## Requirements and review actions

The walkthrough uses Git, Python 3, Node.js, and a browser. GitHub PRs also require an authenticated GitHub CLI (`gh`).

One local review hub serves every walkthrough at its own URL, with an index of all of them at http://127.0.0.1:8765/. The hub runs on its own, so it keeps going when the agent that started it ends. Walkthroughs, drafts and comments are saved in `~/.local/state/change-review-walkthrough/`. After a reboot, the next walkthrough or `serve.py --start` brings the hub back with all of them. `serve.py --stop` stops it.

Remove on the index permanently deletes the hub's copy of a walkthrough, including your drafts, and asks first when you have not submitted it. Clear all submitted deletes every submitted one. Neither touches your repo, the PR, or the files the agent made.

When a PR gets new commits, a description edit or new comments (on a line or in the conversation) while its page is open, the page shows a banner at the top with Refresh and Dismiss, and an edge tab in the right margin while the banner is scrolled out of view. Neither moves what you are reading. Refresh reloads the diff, description, threads and conversation and keeps every draft, edit and comment of yours: one whose line changed is marked outdated instead of deleted. The summary, file notes and findings stay as written and are labelled with the head they were written at. `serve.py --refresh data.json` does the same from a script or hook.

Your review of the PR on GitHub, and a merge or close, show on the page and on the index without a Refresh. An approved, change-requested, merged or closed PR counts as done on the index. Clear all submitted leaves it, since only a walkthrough submitted from its page has nothing left unsent.

- **PR review.** Submit posts the review you approve. For a rehearsal, run the page in dry-run mode.
- **Local review.** Submit can return questions or requested changes to the agent. Approving the changes authorizes the agent to commit, push, and open a PR.
