# Change Review Walkthrough

Review a pull request or uncommitted changes in one browser page. The walkthrough suggests a reading order and shows the diff, the changes worth focusing on, draft findings, and existing review threads. You can edit draft comments or add your own. [Skill instructions](SKILL.md)

## Demo

The screenshots show a fictional PR that adds retries for transient export failures. This view shows the diff alongside an existing thread and an editable draft review comment.

![Review walkthrough showing a code diff, an existing thread, and an editable draft finding](../../docs/demo/inline-finding-and-thread.png)

![Review plan with focus areas and the suggested file order](../../docs/demo/review-plan.png)

![Pending review with comment decisions, the selected verdict, and the dependency map](../../docs/demo/pending-review-and-dependency-map.png)

## Requirements and review actions

The walkthrough uses Git, Python 3, Node.js, and a browser. One local review hub serves every walkthrough at its own URL, with an index of all of them. Remove a walkthrough from the index when you are done with it; `serve.py --stop` stops the hub. GitHub PRs also require an authenticated GitHub CLI (`gh`).

- **PR review.** Submit posts the review you approve. For a rehearsal, run the page in dry-run mode.
- **Local review.** Submit can return questions or requested changes to the agent. Approving the changes authorizes the agent to commit, push, and open a PR.
