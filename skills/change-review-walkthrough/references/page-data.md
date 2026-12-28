# Walkthrough page data

Write `data.json` as JSON. This example is for a PR. For local changes, set `mode` to `local` and omit `ref`, `url`, and `review.head`.

```json
{
  "title": "Retry transient export errors",
  "mode": "pr",
  "ref": "PR 482",
  "url": "https://github.com/org/repo/pull/482",
  "source": "PR 482 against main",
  "base": "main",
  "review": {
    "head": "b42a17cd",
    "body": "Draft review summary"
  },
  "judgment": [
    {
      "file": "f1",
      "line": 72,
      "question": "Can the export provider take three times the calls during an outage?",
      "risk": "If not, retries push it over its rate limit and healthy exports fail too.",
      "checked": "Each export makes at most three calls, with no shared limit across exports (`retry.go:72`).",
      "open": "The provider's rate limit on our plan."
    }
  ],
  "skim": [
    {
      "title": "Tests that only pass the new argument",
      "why": "Existing cases with the same assertions.",
      "files": ["f2"]
    }
  ],
  "files": [
    {
      "id": "f1",
      "path": "internal/export/retry.go",
      "deps": [],
      "generated": false,
      "what": "Adds retry handling to the export.",
      "why": "Transient errors can succeed on a subsequent attempt.",
      "added": ["Retries transient export errors."],
      "lost": [],
      "checks": ["Verified the retry limit for transient errors."],
      "comments": [
        {
          "line": 72,
          "sev": "important",
          "title": "Permanent errors",
          "body": "Can we add a case that verifies permanent errors return immediately?"
        }
      ]
    }
  ]
}
```

- Set `review.head` to at least the first eight characters of the reviewed PR head SHA.
- Include every diff file once with a unique ID. List dependencies by ID and place each dependency before its callers. Prefer types, then callers, then tests and generated files where dependencies permit.
- Write a short review summary. Write each inline draft as ready-to-post Markdown with one concern and a concrete ask or question. `sev` accepts `important`, `question`, `suggestion`, `nit`, or `optional`.

Resolve every render and smoke failure before serving.

## Judgment

`judgment` holds the questions only the reviewer can answer: product intent, rollout order, a sign-off, how production uses this. Settle anything the code can settle, and leave a point a draft already makes to that draft.

- Read the PR description first for open points, risks, migration steps and conditions on shipping, then the diff.
- `question` is one decision, phrased so it can be answered. `risk` is what breaks if the answer is the wrong one. `checked` is what you verified, with `file:line`. `open` is the missing fact.
- Anchor each item to a new-side diff line, the one the answer would change.
- Order by the cost of a wrong answer and keep at most five. When nothing qualifies, use `[]`: the page says so.

## Skim

`skim` groups the files the reviewer can mark viewed in one click. A file belongs once you have read its whole diff, the change is mechanical, and no draft, judgment item or finding depends on it. Judge the change, not its size: one line can carry risk. Leave tests with new cases for the reviewer to read.

`title` says what the files share, and `why` says what makes them safe. The page adds the count. It also drops a file that has a thread or changes in a later refresh. Use `[]` when no file qualifies.

## Replies to existing comments

When someone else's inline thread already makes the point, the draft agrees with it: add `reply_to`, the ID of the thread's first comment, and keep the body to a sentence, such as `Agreed - this also affects the CSV export.` Put it in `comments` of the file the thread is on, with `line` set to the thread's line, or the nearest new-side line. The page shows it inside the thread and posts it as a reply once approved.

```json
{ "reply_to": "2041234567", "line": 72, "sev": "important", "title": "Permanent errors", "body": "Agreed - a permanent error is retried here too." }
```

A review body or conversation comment has no thread to reply on: mention the agreement in the review summary.

## Fields for later rounds

Set `"round": {"label": "Round 2", "note": "What changed since Round 1"}`. In local rounds, add `threads` for earlier comments and replies. The server fetches GitHub threads for PR rounds.

```json
{
  "threads": [
    {
      "id": "r1-1",
      "path": "internal/export/retry.go",
      "side": "RIGHT",
      "line": 72,
      "comments": [
        { "author": "you", "body": "What happens on a permanent error?" },
        { "author": "Claude", "body": "It returns immediately." }
      ]
    }
  ]
}
```
