---
name: change-review-walkthrough
description: Build an interactive review walkthrough for a pull request or uncommitted changes.
---

# Change review walkthrough

1. **Capture the change.** Keep the diff, page data, and server state in scratch space outside the reviewed repo. Save the diff as `change.diff`. If it is empty, report that and stop.
   - **PR:** Use `gh pr view` for the PR metadata and head SHA, and `gh pr diff` for the diff. Recheck the head after fetching the diff and recapture both if it moved.
   - **Local:** Save a tree ID with [`rounds.py tree`](scripts/rounds.py), then diff `HEAD` against that tree with `git diff --no-color --no-ext-diff HEAD <snapshot>`. Use the same snapshot ID as the baseline for the next round.
2. **Review the captured diff.** Use `code-review` when available, at the effort requested or high by default. Give each finding one inline draft on a new-side diff line. For an off-diff location, anchor to the nearest new-side line in that file and lead with the actual line number. If the file has no new-side diff line, include the finding and its location in the summary.
   - **PR:** Read the existing inline threads, review bodies, and conversation comments before drafting. A finding someone other than the user already raised becomes a short agreeing [reply](references/page-data.md#replies-to-existing-comments) on their thread instead of a new comment. A finding the user already raised needs no draft.
3. **Build and check the page.** Follow the [page data reference](references/page-data.md) to write `data.json`. Render with [`render.py`](scripts/render.py) and check the page with [`smoke.js`](scripts/smoke.js). The reference covers the saved-draft smoke-test exception.
4. **Hand over the page.** Run [`serve.py`](scripts/serve.py) in the background with the mode for the review. It adds the walkthrough to the shared review hub, starting the hub when none is running, and prints the walkthrough's URL. Always use the default port (8765) so every walkthrough reuses the one running hub; never pass `--port`. If the port is held by something other than the hub, report that instead of starting another server. Verify the URL serves this walkthrough. Share the source, where to start, and the URL.
   - **PR:** The reviewer confirms selected actions from the page. Use dry-run mode for rehearsals. The page flags PR changes and the reviewer refreshes it in place, keeping every draft. After you push or edit the PR, run `serve.py --refresh data.json`. Rebuild only when the change needs new findings.
   - **Local:** Keep the working tree read-only during review and wait for the submitted verdict in `feedback.json`.

Follow [review rounds](references/review-rounds.md) when local feedback arrives or the PR needs review against a new head.
