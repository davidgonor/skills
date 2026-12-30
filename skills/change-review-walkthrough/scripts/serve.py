#!/usr/bin/env python3
"""Usage: serve.py data.json change.diff [--round round.diff] [--port 8765] [--dry-run]
       serve.py data.json change.diff --local <repo> [--round round.diff] [--port 8765]
       serve.py --refresh data.json [--port 8765]
       serve.py --start [--port 8765]
       serve.py --stop [--port 8765]
One shared review hub on 127.0.0.1 serves every walkthrough, each at its own /r/<id>/ URL, with an
index of all of them at /. The hub is a process of its own: every command here starts it when it is not
running, talks to it and exits, so the hub outlives whoever ran the command. It keeps its own copy of each
walkthrough, with your edits, decisions and comments, in ~/.local/state/change-review-walkthrough/<port>/
(under $XDG_STATE_HOME when set) and restores them all at the same URLs when it starts again. A hub running
an older version of this code is restarted. Its log is hub.log in that folder.
Adding the same data.json again replaces that walkthrough at the same URL and keeps its saved edits.
--refresh re-reads a PR walkthrough's diff, description, threads and comments from GitHub (the page offers
the same button when the PR changes), keeping every draft and comment: a draft whose line no longer exists is marked
outdated, never dropped. Remove on the index deletes the hub's copy of a walkthrough, and Clear all submitted
deletes every submitted one; the files it was added from are not touched. --start only starts the hub, and
--stop stops it. --hub runs it in the foreground, for a service manager.
PR mode (data.json has a GitHub PR url): uses the gh CLI and your gh login (no token in the page)
to show the PR description, existing comments and your review of it,  expand context, and post the comments you
approve as one review, plus file comments and thread replies, after a confirm in the page, once.
--dry-run prints to the hub's log instead of posting and keeps its saved state in a separate file.
Local mode (--local): expands context from the working tree, and Submit writes feedback.json next
to data.json, so whoever added the walkthrough can read the feedback and act on it."""
import contextlib, copy, fcntl, hashlib, html, json, os, pathlib, re, secrets, shutil, signal, subprocess, sys, threading, time, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from render import load, parse_diff, render


class ReviewError(Exception):
    pass


def gh(*a, stdin=None):
    return subprocess.run(["gh", *a], input=stdin, capture_output=True, text=True, timeout=60)


# a fenced block (an unclosed one runs to the end), or an inline span that stays within its paragraph
CODE = re.compile(r"^[ \t]*(```|~~~)[^\n]*(?:\n.*?)??(?:^[ \t]*\1[ \t]*$|\Z)|(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n).)+?(?<!`)\2(?!`)", re.M | re.S)


def plain(body):
    """Bot comments carry HTML and collapsed <details> blocks; keep the markdown text only. Code is kept as written."""
    code = []

    def hold(m):
        code.append(m[0])
        return f"\0{len(code) - 1}\0"

    body = CODE.sub(hold, (body or "").replace("\r", "").replace("\0", ""))
    body = re.sub(r"<details>.*?</details>", "", body, flags=re.S | re.I)
    body = re.sub(r"<br\s*/?>", "\n", body, flags=re.I)
    body = html.unescape(re.sub(r"<[^>]+>", "", body))
    body = re.sub(r"\n{3,}", "\n\n", body).strip()
    return re.sub("\0(\\d+)\0", lambda m: code[int(m[1])], body)


def line_map(old_hunks, new_hunks):
    """Where each line of one file's old diff sits in its new diff: {"R:72": 75, "L:10": None, ...}. R is the new side
    of the diff and L the old side; None means the line is gone or changed. A line follows its code and its
    neighbours, so a comment stays on the line it was about even when other edits shift the numbers."""
    def seq(hunks, side):
        rows = [(r[3] if side == "R" else r[2], r[1]) for h in hunks for r in h["rows"] if r[0] != ("-" if side == "R" else "+")]
        return [(ln, code, rows[i - 1][1] if i and rows[i - 1][0] == ln - 1 else None,
                 rows[i + 1][1] if i + 1 < len(rows) and rows[i + 1][0] == ln + 1 else None) for i, (ln, code) in enumerate(rows)]
    out = {}
    for side in "RL":
        by_code = {}
        for row in seq(new_hunks, side):
            by_code.setdefault(row[1], []).append(row)
        for ln, code, prev, nxt in seq(old_hunks, side):
            cands = by_code.get(code, [])
            pick = ([c for c in cands if (c[2], c[3]) == (prev, nxt)]
                    or [c for c in cands if (prev is not None and c[2] == prev) or (nxt is not None and c[3] == nxt)]
                    or (cands if len(cands) == 1 and len(code.strip()) > 3 else []))
            out[f"{side}:{ln}"] = min(pick, key=lambda c: abs(c[0] - ln))[0] if pick else None
    return out


def commits_after(pr, sha):
    """How many commits of the PR come after sha, or None when sha is no longer in it (a force push)."""
    oids = [c["oid"] for c in pr.get("commits", [])]
    return len(oids) - oids.index(sha) - 1 if sha in oids else None


def who(x):
    return (x.get("author") or {}).get("login", "?")


def conversation(pr):
    """The PR's comments that sit on no line: conversation comments and review summaries, oldest first."""
    out = [{"id": str(x["id"]), "author": who(x), "at": (x.get(when) or "")[:10], "body": plain(x.get("body")), "url": x.get("url") or ""}
           for key, when in (("comments", "createdAt"), ("reviews", "submittedAt")) for x in sorted(pr.get(key, []), key=lambda x: x.get(when) or "")
           if x.get("state") != "PENDING"]
    return sorted((c for c in out if c["body"]), key=lambda c: c["at"])


def github_state(pr, me):
    """Where the PR and your own review of it stand. A later plain comment does not undo an approval or a change request."""
    mine = sorted((r for r in pr.get("reviews", []) if who(r) == me and r["state"] != "PENDING"), key=lambda r: r.get("submittedAt") or "")
    last = ([r for r in mine if r["state"] != "COMMENTED"] or mine or [None])[-1]
    verdict = last["state"] if last and last["state"] != "DISMISSED" else ""
    state, parts = pr.get("state", "OPEN"), []
    if verdict:
        text = {"APPROVED": "Approved", "CHANGES_REQUESTED": "Changes requested", "COMMENTED": "Commented"}[verdict]
        older = ((last.get("commit") or {}).get("oid") or pr["headRefOid"]) != pr["headRefOid"]
        parts.append(f"{text} on GitHub {(last.get('submittedAt') or '')[:10]}" + (", before the latest commits" if older else ""))
    if state != "OPEN":
        parts.append("PR " + state.lower())
    return {"label": ". ".join(parts), "done": verdict in ("APPROVED", "CHANGES_REQUESTED") or state != "OPEN"}


def write_file(path, text):
    """Replaces path in one step, readable by this user only."""
    tmp = path.with_suffix(".tmp")
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        f.write(text)
    tmp.replace(path)


class Review:
    """One walkthrough: its data, diff, saved state and the checks on what it may post."""

    replaced = False  # set once the same data.json is added again; this copy then saves nothing
    login = ""

    def me(self):
        if not self.login:
            r = gh("api", "user", "--jq", ".login")
            self.login = "" if r.returncode else r.stdout.strip()
        return self.login

    def github(self, pr):
        """github_state, or what was last known when gh cannot say who you are."""
        me = self.me()
        return github_state(pr, me) if me else self.data.get("gh")

    def __init__(self, data_path, diff_path, local_repo=None, round_path=None, dry=False):
        self.data_path = str(pathlib.Path(data_path).resolve())
        self.local_repo, self.dry = local_repo, dry
        try:
            data, self.diff_text = load(data_path, diff_path)
            self.round_text = pathlib.Path(round_path).read_text() if round_path else None
        except (OSError, ValueError) as e:
            raise ReviewError(f"could not read the walkthrough files: {e}")
        if local_repo:
            self.repo = self.number = None
            data["mode"] = "local"
        else:
            m = re.match(r"https://github\.com/([^/]+/[^/]+)/pull/(\d+)", data.get("url", ""))
            if not m:
                raise ReviewError("data.json needs a GitHub PR url, or pass --local <repo>; or use render.py for a static page")
            self.repo, self.number = m.group(1), m.group(2)
            data["mode"] = "pr"
        self.token = secrets.token_urlsafe(24)
        self.feedback_path = pathlib.Path(self.data_path).parent / "feedback.json"
        self.lock = threading.Lock()
        self.head = "DRYRUN"
        if self.repo:
            pr = self.view_pr()
            me = self.me()
            data["gh"], data["conversation"] = github_state(pr, me) if me else None, conversation(pr)
            data["pr_body"] = plain(pr.get("body") or "")
            reviewed = data.get("review", {}).get("head", "")
            if not dry:
                self.head = pr["headRefOid"]
                if reviewed and not self.head.startswith(reviewed):
                    raise ReviewError(f"PR head is now {self.head[:8]} but the review was made at {reviewed}; re-run the review so lines match")
            self.file_ref = pr["headRefOid"]
            data["threads"] = self.fetch_threads()
        data["post"] = {"token": self.token, "repo": self.repo or "", "number": self.number or "", "dry": dry}
        self.gen, self.maps, self.new_ids, self.watch, self.watch_lock = 0, [], {}, {"at": 0, "res": None}, threading.Lock()
        if self.repo:
            self.written = self.file_ref  # the head the walkthrough was written against; refreshes re-anchor from it
            data["live"] = {"written": self.written[:8], "head": self.written[:8], "behind": 0, "gen": 0, "maps": []}
        self.data = data
        self.file_cache = {}
        render(data, self.diff_text, self.round_text)  # fail now, not on the first page load
        self.base_data, self.base_text, self.base_round = copy.deepcopy(data), self.diff_text, self.round_text
        self.base_diff = parse_diff(self.base_text)
        self.derive()

    # Everything a restarted hub needs to serve this walkthrough as it was, without asking GitHub.
    SAVED = ("data_path", "added", "local_repo", "dry", "repo", "number", "token", "head", "gen", "maps", "new_ids",
             "data", "diff_text", "round_text", "base_data", "base_text", "base_round")

    @classmethod
    def restore(cls, folder):
        """The walkthrough saved in folder. A PR that moved since is served as it was; the page then offers Refresh."""
        self, saved = cls.__new__(cls), json.loads((folder / "walkthrough.json").read_text())
        for k in cls.SAVED:
            setattr(self, k, saved[k])
        self.feedback_path = pathlib.Path(self.data_path).parent / "feedback.json"
        self.lock, self.watch_lock = threading.Lock(), threading.Lock()
        self.watch, self.file_cache = {"at": 0, "res": None}, {}
        self.base_diff = parse_diff(self.base_text)
        if self.repo:
            self.written, self.file_ref = saved["written"], saved["file_ref"]
        self.derive()
        self.keep_in(folder)
        return self

    def keep_in(self, folder):
        self.folder = folder
        self.state_path = folder / ("dry-state.json" if self.dry else "state.json")

    def save(self):
        saved = {k: getattr(self, k) for k in self.SAVED}
        if self.repo:
            saved.update(written=self.written, file_ref=self.file_ref)
        write_file(self.folder / "walkthrough.json", json.dumps(saved, ensure_ascii=False))

    def derive(self):
        """What may be posted: Claude's drafts by (path, line), and your own comments on any diff row."""
        files, threads = self.data["files"], self.data.get("threads", [])
        self.diff = parse_diff(self.diff_text)
        self.allowed = {(f["path"], c["line"]) for f in files for c in f.get("comments", []) if not c.get("outdated")}
        self.paths = {f["path"] for f in files if not f.get("gone")}
        self.rows = {p: self.row_index(p) for p in self.paths}
        self.thread_ids = {str(t.get("id")) for t in threads}
        self.resolvable = {str(t["id"]): t["node"] for t in threads if t.get("mine") and t.get("node") and not t.get("resolved")}

    def where(self):
        if self.local_repo:
            return f"local changes in {self.local_repo}"
        return f"{self.repo}#{self.number}{' (dry run)' if self.dry else ''}"

    def slug(self):
        if self.local_repo:
            base = "local-" + pathlib.Path(self.local_repo).resolve().name
        else:
            base = self.repo.split("/")[1] + "-" + self.number + ("-dry" if self.dry else "")
        return re.sub(r"[^A-Za-z0-9._-]+", "-", base).strip("-") or "review"

    def row_index(self, path):
        """(side, line) -> (hunk, row) for every row a GitHub line comment can attach to."""
        out = {}
        for h, hunk in enumerate(self.diff.get(path, [])):
            for i, (t, _, o, n) in enumerate(hunk["rows"]):
                out[("LEFT", o) if t == "-" else ("RIGHT", n)] = (h, i)
        return out

    def read_state(self):
        try:
            return json.loads(self.state_path.read_text())
        except (OSError, ValueError):
            return {"page": {}, "submitted": None, "posted": []}

    def write_state(self, s):
        write_file(self.state_path, json.dumps(s, ensure_ascii=False, indent=1))

    def fetch_threads(self, strict=False):
        repo, number = self.repo, self.number
        r = gh("api", "--paginate", "--slurp", f"repos/{repo}/pulls/{number}/comments?per_page=100")
        if r.returncode:
            if strict:
                raise ReviewError("gh could not read the PR threads: " + r.stderr.strip())
            print("warning: could not read existing PR threads: " + r.stderr.strip())
            return []
        raw = [c for page in json.loads(r.stdout) for c in page]
        roots = {}
        for c in sorted(raw, key=lambda c: c["created_at"]):
            root = c.get("in_reply_to_id") or c["id"]
            t = roots.setdefault(root, {"id": str(root), "path": c["path"], "side": c.get("side") or "RIGHT", "line": c.get("line"),
                                        "original_line": c.get("original_line"), "url": c["html_url"], "comments": []})
            t["comments"].append({"id": c["id"], "author": (c.get("user") or {}).get("login", "?"), "at": c["created_at"][:10],
                                  "body": plain(c["body"]), "url": c["html_url"]})
        out = list(roots.values())
        me = self.me()
        nodes, cursor = {}, None
        q = "query($o:String!,$n:String!,$p:Int!,$c:String){repository(owner:$o,name:$n){pullRequest(number:$p){reviewThreads(first:100,after:$c){pageInfo{hasNextPage endCursor} nodes{id isResolved comments(first:1){nodes{databaseId}}}}}}}"
        owner, name = repo.split("/")
        while True:
            args = ["api", "graphql", "-f", "query=" + q, "-f", "o=" + owner, "-f", "n=" + name, "-F", "p=" + str(number)]
            if cursor:
                args += ["-f", "c=" + cursor]
            g = gh(*args)
            if g.returncode:
                print("warning: could not read thread resolve state: " + g.stderr.strip())
                break
            rt = json.loads(g.stdout)["data"]["repository"]["pullRequest"]["reviewThreads"]
            for n in rt["nodes"]:
                for c in n["comments"]["nodes"]:
                    nodes[str(c["databaseId"])] = n
            if not rt["pageInfo"]["hasNextPage"]:
                break
            cursor = rt["pageInfo"]["endCursor"]
        for t in out:
            n = nodes.get(t["id"])
            if n:
                t["node"], t["resolved"] = n["id"], n["isResolved"]
            t["mine"] = bool(me) and t["comments"][0]["author"] == me
        return out

    def view_pr(self):
        r = gh("pr", "view", self.number, "--repo", self.repo, "--json", "headRefOid,body,commits,state,reviews,comments")
        if r.returncode:
            raise ReviewError("gh could not read the PR: " + r.stderr.strip())
        return json.loads(r.stdout)

    def status(self):
        """What changed on GitHub since this page was built. Several open tabs share one read for 20 seconds."""
        if self.local_repo:
            return {"changed": False, "gen": self.gen}
        with self.watch_lock:
            if self.watch["res"] and time.monotonic() - self.watch["at"] < 20:
                return self.watch["res"]
            pr = self.view_pr()
            moved = pr["headRefOid"] != self.file_ref
            state = self.github(pr)
            with self.lock:  # your review and the PR's state show at once; everything else waits for Refresh
                if state != self.data.get("gh") and not self.replaced and self.folder.exists():
                    self.data["gh"] = state
                    self.save()
            seen = {c["id"] for c in self.data.get("conversation", [])}
            talk = len({c["id"] for c in conversation(pr)} - seen)
            known = {c.get("id") for t in self.data.get("threads", []) for c in t["comments"]}
            r = gh("api", "--paginate", "--slurp", f"repos/{self.repo}/pulls/{self.number}/comments?per_page=100")
            fresh = 0 if r.returncode else len({c["id"] for page in json.loads(r.stdout) for c in page} - known)
            body = plain(pr.get("body") or "") != self.data.get("pr_body", "")
            res = {"gen": self.gen, "head": pr["headRefOid"][:8], "moved": moved, "behind": commits_after(pr, self.file_ref) if moved else 0,
                   "body": body, "comments": fresh + talk, "changed": moved or body or fresh + talk > 0, "gh": state}
            self.watch = {"at": time.monotonic(), "res": res}
            return res

    def refresh(self):
        """Re-reads the PR's diff, description and threads and re-anchors the walkthrough on them. Nothing a person
        wrote is touched: Claude's drafts keep their text, edits and decisions, your own comments keep theirs, and
        a draft whose line no longer exists is marked outdated instead of dropped. Anchors are re-derived from the
        walkthrough as first built, so the result does not depend on how many refreshes came before."""
        if self.local_repo:
            raise ReviewError("only PR walkthroughs can refresh")
        with self.lock:
            if self.read_state().get("submitted"):
                raise ReviewError("a review was already submitted for this walkthrough")
            for _ in range(3):
                pr = self.view_pr()
                d = gh("pr", "diff", self.number, "--repo", self.repo, "--color=never")
                if d.returncode:
                    raise ReviewError("gh could not read the PR diff: " + d.stderr.strip())
                if self.view_pr()["headRefOid"] == pr["headRefOid"]:
                    break
            else:
                raise ReviewError("the PR kept changing while it was read; try again")
            head, text, new = pr["headRefOid"], d.stdout, parse_diff(d.stdout)
            if not text.strip():
                raise ReviewError("the PR diff is now empty")
            data = copy.deepcopy(self.base_data)
            data["threads"], data["pr_body"] = self.fetch_threads(strict=True), plain(pr.get("body") or "")
            data["gh"], data["conversation"] = self.github(pr), conversation(pr)
            known = {f["path"] for f in data["files"]}
            anchor = {p: line_map(self.base_diff.get(p, []), new.get(p, [])) for p in known}
            thread_ids = {str(t.get("id")) for t in data["threads"]}
            for f in data["files"]:
                if f["path"] not in new:
                    f["gone"] = True
                for c in f.get("comments", []):
                    deleted = c.get("reply_to") is not None and str(c["reply_to"]) not in thread_ids
                    to = None if deleted else anchor[f["path"]].get(f"R:{c['line']}")
                    if to is None:
                        c["outdated"], c["was"] = True, c["line"]
                    else:
                        c["line"] = to
            for x in data.get("focus", []) + data.get("judgment", []):
                m = anchor.get(next((f["path"] for f in data["files"] if f["id"] == x["file"]), ""), {})
                to = m.get(f"R:{x['line']}")
                if to is None:
                    x["outdated"] = True
                else:
                    x["line"] = to
                    if "lines" in x:
                        x["lines"] = [m[k] for k in (f"R:{n}" for n in x["lines"]) if m.get(k) is not None]
            # a file is routine only as it was read: one that changed since leaves its skim group
            code = lambda hunks: [(r[0], r[1]) for h in hunks for r in h["rows"]]
            same = {f["id"] for f in data["files"] if code(self.base_diff.get(f["path"], [])) == code(new.get(f["path"], []))}
            for g in data.get("skim", []):
                g["files"] = [i for i in g["files"] if i in same]
            added = [p for p in new if p not in known]
            for p in added:
                data["files"].append({"id": self.new_ids.setdefault(p, f"n{len(self.new_ids) + 1}"), "path": p, "deps": [],
                                      "generated": False, "what": "Added to the PR after this walkthrough was written.",
                                      "why": "It has no walkthrough notes. Read it from the diff.", "added": [], "lost": [], "checks": [], "comments": []})
            behind = commits_after(pr, self.written) if head != self.written else 0
            round_text = self.base_round
            if head != self.written:
                cmp = gh("api", "-H", "Accept: application/vnd.github.diff", f"repos/{self.repo}/compare/{self.written}...{head}")
                round_text = cmp.stdout if not cmp.returncode and cmp.stdout.strip() else None
                n = "new commits" if behind is None else f"{behind} new commit{'s' if behind != 1 else ''}"
                data["round"] = {"label": f"Updated to {head[:8]}", "note": f"{n} since the walkthrough was written at {self.written[:8]}"
                                 + ("" if round_text else "; the changed lines could not be marked")}
            moved = {}
            for p in set(self.diff) | set(new):
                m = {k: v for k, v in line_map(self.diff.get(p, []), new.get(p, [])).items() if v != int(k[2:])}
                if m:
                    moved[p] = m
            gen = self.gen + 1
            maps = self.maps + [{"gen": gen, "files": moved}]
            data["live"] = {"written": self.written[:8], "head": head[:8], "behind": behind, "gen": gen, "maps": maps}
            try:
                render(data, text, round_text)  # nothing changes unless the refreshed page renders
            except SystemExit as e:
                raise ReviewError(f"the refreshed walkthrough does not render: {e}")
            self.data, self.diff_text, self.round_text, self.gen, self.maps = data, text, round_text, gen, maps
            self.derive()
            self.file_cache, self.file_ref = {}, head
            if not self.dry:
                self.head = head
            self.watch = {"at": 0, "res": None}
            self.save()

    def file_lines(self, path):
        """The changed file as it is now: the PR head, or the local working tree."""
        if path not in self.paths:
            raise ValueError("not a file in this change")
        if path not in self.file_cache:
            if self.local_repo:
                root = pathlib.Path(self.local_repo).resolve()
                p = (root / path).resolve()
                if not str(p).startswith(str(root) + "/"):
                    raise ValueError("path outside the repository")
                text = p.read_text(errors="replace")
            else:
                r = gh("api", "-H", "Accept: application/vnd.github.raw", f"repos/{self.repo}/contents/{path}?ref={self.file_ref}")
                if r.returncode:
                    raise ValueError("gh could not read the file: " + r.stderr.strip()[:200])
                text = r.stdout
            lines = text.split("\n")
            self.file_cache[path] = lines[:-1] if lines and lines[-1] == "" else lines
        return self.file_cache[path]

    def check_comment(self, c):
        path, body = c["path"], str(c["body"]).strip()
        if path not in self.paths or not body:
            raise ValueError(f"unknown file or empty comment at {path}")
        side, line = c.get("side", "RIGHT"), int(c["line"])
        if c.get("source") == "claude":
            if (path, line) not in self.allowed or side != "RIGHT":
                raise ValueError(f"not one of Claude's drafts: {path}:{line}")
        end = self.rows[path].get((side, line))
        if not end:
            raise ValueError(f"line {line} ({side}) is not in the diff of {path}")
        out = {"path": path, "line": line, "side": side, "body": body}
        if c.get("start_line") is not None:
            ss, sl = c.get("start_side", side), int(c["start_line"])
            start = self.rows[path].get((ss, sl))
            if not start or start[0] != end[0] or start[1] > end[1]:
                raise ValueError(f"comment range on {path} must stay inside one hunk")
            if (ss, sl) != (side, line):
                out.update(start_line=sl, start_side=ss)
        return out

    def check_review(self, req):
        event = req.get("event", "COMMENT")
        events = ("QUESTIONS", "FIX", "APPROVE") if self.local_repo else ("COMMENT", "APPROVE", "REQUEST_CHANGES")
        if event not in events:
            raise ValueError(f"unknown review verdict {event}")
        body = str(req.get("body", "")).strip()
        cs = [self.check_comment(c) for c in req.get("comments", [])]
        files = []
        for f in req.get("files", []):
            if f["path"] not in self.paths or not str(f["body"]).strip():
                raise ValueError("unknown file or empty file comment")
            files.append({"path": f["path"], "body": str(f["body"]).strip()})
        replies = []
        for r in req.get("replies", []):
            if str(r["thread"]) not in self.thread_ids or not str(r["body"]).strip():
                raise ValueError("unknown thread or empty reply")
            replies.append({"thread": str(r["thread"]), "body": str(r["body"]).strip()})
        resolves = []
        for t in req.get("resolves", []):
            if str(t) not in self.resolvable:
                raise ValueError("you can only resolve open threads you started")
            resolves.append(str(t))
        return event, body, cs, files, replies, resolves

    def page(self):
        with self.lock:
            s = self.read_state()
        saved = {**s.get("page", {}), "reviewUrl": s.get("submitted") or "", "posted": s.get("posted", [])}
        return render({**self.data, "saved": saved}, self.diff_text, self.round_text)

    def save_page(self, req):
        """False when the page was built before the last refresh: its anchors are old, so it must not overwrite the saved ones."""
        with self.lock:
            if int(req.get("gen") or 0) != self.gen:
                return False
            s = self.read_state()
            s["page"] = {k: req.get(k) for k in ("edits", "dec", "review", "event", "viewed", "own", "nid", "ready", "res", "gen")}
            self.write_state(s)
            return True

    def submit(self, req):
        """Returns (http status, response body)."""
        repo, number, head = self.repo, self.number, self.head
        with self.lock:
            if not self.folder.exists():
                return 404, {"error": "this walkthrough was removed from the hub"}
            if self.read_state().get("submitted"):
                return 409, {"error": "a review was already submitted for this walkthrough"}
            if int(req.get("gen") or 0) != self.gen:
                return 409, {"error": "this page is out of date because the walkthrough was refreshed; reload it"}
            if self.repo and not self.dry:
                try:
                    if self.view_pr()["headRefOid"] != self.file_ref:
                        return 409, {"error": "the PR has new commits since this page was built; refresh the walkthrough first, your drafts are kept"}
                except ReviewError as e:
                    return 502, {"error": str(e)}
            try:
                event, body, cs, files, replies, resolves = self.check_review(req)
            except (KeyError, TypeError, ValueError) as e:
                return 400, {"error": str(e) or "bad request"}
            keys = [str(k) for k in req.get("keys", [])]
            errors = []
            if self.local_repo:
                feedback = {"verdict": event, "ready_for_review": bool(req.get("ready")), "summary": body,
                            "comments": [{**c, **{k: v for k, v in src.items() if k in ("source", "title")}}
                                         for c, src in zip(cs, req.get("comments", []))],
                            "file_comments": files, "replies": replies, "round": self.data.get("round", {}).get("label", "Round 1")}
                try:
                    write_file(self.feedback_path, json.dumps(feedback, ensure_ascii=False, indent=1))
                except OSError as e:  # the session that added it may be gone, and its scratch folder with it
                    return 500, {"error": f"could not write {self.feedback_path}, where the agent reads your feedback: {e.strerror}. Your review is still saved here"}
                url = "sent"
                print(f"Feedback for {self.where()} written to {self.feedback_path}")
            elif self.dry:
                print(f"[dry-run] {repo}#{number} {event} review: {body}")
                for c in cs:
                    rng = f"{c['start_line']}-" if "start_line" in c else ""
                    print(f"  {c['path']}:{rng}{c['line']} {c['side']}\n    " + c["body"].replace("\n", "\n    "))
                for f in files:
                    print(f"  file {f['path']}\n    " + f["body"].replace("\n", "\n    "))
                for r in replies:
                    print(f"  reply to thread {r['thread']}\n    " + r["body"].replace("\n", "\n    "))
                for t in resolves:
                    print(f"  resolve thread {t}")
                url = "dry-run"
            else:
                # GitHub refuses a COMMENT review with no body and no line comments, so replies and file comments go alone.
                url = ""
                if event != "COMMENT" or body or cs:
                    payload = json.dumps({"commit_id": head, "event": event, "body": body, "comments": cs})
                    r = gh("api", "-X", "POST", f"repos/{repo}/pulls/{number}/reviews", "--input", "-", stdin=payload)
                    if r.returncode:
                        return 502, {"error": (r.stderr or r.stdout).strip()[:500]}
                    url = json.loads(r.stdout).get("html_url", "") or "posted"
                # File comments and replies cannot be part of a review on the REST API; post them right after it.
                for f in files:
                    r = gh("api", "-X", "POST", f"repos/{repo}/pulls/{number}/comments", "--input", "-",
                           stdin=json.dumps({"commit_id": head, "path": f["path"], "body": f["body"], "subject_type": "file"}))
                    if r.returncode:
                        errors.append(f"file comment on {f['path']}: {(r.stderr or r.stdout).strip()[:200]}")
                    else:
                        url = url or json.loads(r.stdout or "{}").get("html_url", "")
                for rp in replies:
                    r = gh("api", "-X", "POST", f"repos/{repo}/pulls/{number}/comments/{rp['thread']}/replies", "-f", f"body={rp['body']}")
                    if r.returncode:
                        errors.append(f"reply to thread {rp['thread']}: {(r.stderr or r.stdout).strip()[:200]}")
                    else:
                        url = url or json.loads(r.stdout or "{}").get("html_url", "")
                for t in resolves:
                    r = gh("api", "graphql", "-f", "query=mutation($t:ID!){resolveReviewThread(input:{threadId:$t}){thread{isResolved}}}", "-f", "t=" + self.resolvable[t])
                    if r.returncode:
                        errors.append(f"resolve thread {t}: {(r.stderr or r.stdout).strip()[:200]}")
                if not url and errors and len(errors) == len(files) + len(replies) + len(resolves):
                    return 502, {"error": "; ".join(errors)[:500]}  # nothing reached GitHub, so Submit stays available
                url = url or "posted"
            s = self.read_state()
            s["submitted"], s["posted"] = url, keys
            self.write_state(s)
        return 200, {"url": url, "errors": errors}

    def submitted(self):
        with self.lock:
            return self.read_state().get("submitted")


class Hub:
    """Every walkthrough the hub serves, by id, in the order they were added. Each is saved in its own folder."""

    def __init__(self, port):
        self.port, self.store = port, store_dir(port)
        known = read_hub_file(port)  # the same tokens as last time, so pages left open keep working
        self.token = known.get("token") or secrets.token_urlsafe(24)
        self.index_token = known.get("index_token") or secrets.token_urlsafe(24)  # for the index page's own buttons, never for adding or stopping
        self.reviews, self.lock = {}, threading.Lock()

    def restore(self):
        found = []
        for f in self.store.glob("*/walkthrough.json"):
            try:
                found.append((f.parent.name, Review.restore(f.parent)))
            except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
                print(f"warning: could not restore {f.parent}, left as it is: {e!r}")
        self.reviews = dict(sorted(found, key=lambda x: x[1].added))
        print(f"Restored {len(found)} walkthroughs from {self.store}")

    def add(self, review):
        with self.lock:
            rid = next((k for k, r in self.reviews.items() if r.data_path == review.data_path), None)
            old = self.reviews.get(rid)
            if old is None:
                base, n = review.slug(), 1
                rid = base
                while rid in self.reviews or (self.store / rid).exists():
                    n += 1
                    rid = f"{base}-{n}"
            review.added = old.added if old else time.time()
            if old:
                review.lock = old.lock  # both write the same saved state
                old.replaced = True
            with review.lock:
                review.keep_in(self.store / rid)
                review.folder.mkdir(mode=0o700, exist_ok=True)
                # Earlier versions saved your edits next to data.json; carry them over once.
                before = pathlib.Path(review.data_path).with_suffix(".dry-state.json" if review.dry else ".state.json")
                if not review.state_path.exists() and before.exists():
                    write_file(review.state_path, before.read_text())
                review.save()
            self.reviews[rid] = review
        return rid, f"http://127.0.0.1:{self.port}/r/{rid}/"

    def find(self, data_path):
        with self.lock:
            return next((r for r in self.reviews.values() if r.data_path == data_path), None)

    def remove(self, rid):
        """Deletes the hub's copy of a walkthrough, with its saved edits. The files it was added from stay."""
        with self.lock:
            review = self.reviews.get(rid)
            if not review:
                return False
            with review.lock:  # never under a review that is being posted
                shutil.rmtree(review.folder)
            del self.reviews[rid]
            return True

    def clear_submitted(self):
        with self.lock:
            items = list(self.reviews.items())
        return sum(self.remove(rid) for rid, r in items if r.submitted())

    def sync(self):
        """Reads GitHub for every PR walkthrough not submitted here. True when what the index shows changed."""
        with self.lock:
            reviews = [r for r in self.reviews.values() if r.repo and not r.submitted()]

        def changed(r):
            before = r.data.get("gh")
            try:
                r.status()
            except (ReviewError, OSError, ValueError, subprocess.SubprocessError) as e:
                print(f"warning: could not check {r.where()}: {e}")
            return r.data.get("gh") != before

        with ThreadPoolExecutor(8) as pool:
            return any(list(pool.map(changed, reviews)))

    def get(self, rid):
        with self.lock:
            return self.reviews.get(rid)

    def index(self):
        with self.lock:
            items = list(self.reviews.items())
        esc = html.escape
        rows, done_count, submitted_count = [], 0, 0
        for rid, r in reversed(items):
            d, done = r.data, r.submitted()
            on_gh = d.get("gh") or {}
            finished = bool(done) or bool(on_gh.get("done"))
            done_count += finished
            submitted_count += bool(done)
            rowsets = [row for hunks in r.diff.values() for h in hunks for row in h["rows"]]
            add, dele = sum(x[0] == "+" for x in rowsets), sum(x[0] == "-" for x in rowsets)
            sevs = {}
            for f in d["files"]:
                for c in f.get("comments", []):
                    sevs[c.get("sev", "nit")] = sevs.get(c.get("sev", "nit"), 0) + 1
            chips = "".join(f'<span class="sev {k}">{sevs[k]} {k}</span>' for k in SEVS if sevs.get(k))
            n_files, n_threads = len(d["files"]), len(d.get("threads", []))
            facts = f"{n_files} file{'s' if n_files != 1 else ''}"
            if n_threads:
                facts += f", {n_threads} existing thread{'s' if n_threads != 1 else ''}"
            rnd = d.get("round", {}).get("label")
            if r.local_repo:
                ref, src = "", f"Local changes in {r.local_repo}."
            else:
                ref = f' <a class="prlink" href="{esc(d.get("url", ""))}" target="_blank" rel="noopener">{esc(d.get("ref") or r.where())}</a>'
                src = f"{d.get('source') or r.where()}." + (" Dry run: nothing reaches GitHub." if r.dry else "")
            if not done:
                state = f'<span class="stc{" posted" if finished else ""}">{esc(on_gh.get("label") or "Open")}</span>'
            elif str(done).startswith("http"):
                state = f'<a class="stc posted" href="{esc(done)}" target="_blank" rel="noopener">Posted</a>'
            else:
                state = f'<span class="stc posted">{"Sent" if r.local_repo else "Dry run" if r.dry else "Posted"}</span>'
            rows.append(f'<li class="hl{" done" if finished else ""}"><h2><a href="/r/{esc(rid)}/">{esc(d.get("title") or rid)}</a>{ref}</h2>'
                        f'<div class="hst">{state}<button type="button" class="hrm" data-remove="{esc(rid)}" data-open="{0 if done else 1}" '
                        f'aria-label="Remove {esc(d.get("title") or rid)} from this list">Remove</button></div>'
                        f'<p class="src">{esc(src)}{" <b>" + esc(rnd) + "</b>" if rnd else ""}</p>'
                        f'<p class="hfacts"><span class="stat"><span class="a">+{add}</span> <span class="d">-{dele}</span></span>'
                        f'<span>{esc(facts)}</span>{chips}</p></li>')
        total = len(items)
        clear = '<button type="button" class="hrm" data-clear>Clear all submitted</button>' if submitted_count else ""
        prog = (f'<div class="prog"><div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="{total}" aria-valuenow="{done_count}" '
                f'aria-label="Walkthroughs done"><span style="width:{done_count / total * 100:.0f}%"></span></div>'
                f'<span>{done_count} of {total} done</span>'
                f'{clear}</div>') if total else ""
        body = (f'<ol class="panel hlist">{"".join(rows)}</ol>' if rows else
                '<section class="panel hempty"><h2>No walkthroughs yet</h2><p class="mute">Run serve.py with a walkthrough\'s data.json and diff to add one here.</p></section>')
        assets = pathlib.Path(__file__).resolve().parents[1] / "assets"
        fonts = re.search(r'<link href="https://fonts[^>]+>', (assets / "index.html").read_text())
        return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review walkthroughs</title>
{fonts.group(0) if fonts else ""}
<style>
{(assets / "app.css").read_text()}
</style>
</head>
<body>
<main class="wrap hubwrap">
<header class="head"><div><h1>Review walkthroughs</h1><p class="src">Every walkthrough on this hub, newest first.</p></div>{prog}</header>
{body}
</main>
<div id="status" class="sr" role="status" aria-live="polite"></div>
<script>const HUB_TOKEN = {json.dumps(self.index_token)};
{INDEX_JS}</script>
</body>
</html>"""


SEVS = ("important", "question", "suggestion", "nit", "optional")

INDEX_JS = """
const post = (path, body) => fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Index-Token': HUB_TOKEN}, body: JSON.stringify(body)});
document.addEventListener('click', async ev => {
  const b = ev.target.closest('button[data-remove],button[data-clear]');
  if (!b) return;
  if (b.dataset.open === '1' && !confirm("This review isn't submitted yet. Remove it anyway? Your drafts and comments on it will be permanently deleted.")) return;
  b.disabled = true;
  const r = await post('clear' in b.dataset ? '/hub/clear-submitted' : '/hub/remove', {id: b.dataset.remove}).catch(() => null);
  if (r && r.ok) return location.reload();
  b.disabled = false;
  document.getElementById('status').textContent = 'Could not remove. Is the review hub still running?';
  alert('Could not remove. Is the review hub still running?');
});
// reviews, merges and closes made on GitHub since the pages were last open
post('/hub/sync', {}).then(r => r.json()).then(j => { if (j.changed) location.reload(); }).catch(() => {});
"""


def store_dir(port):
    """The hub's own folder: its tokens, its log and one folder per walkthrough. Each port has its own hub."""
    base = os.environ.get("XDG_STATE_HOME") or pathlib.Path.home() / ".local" / "state"
    p = pathlib.Path(base) / "change-review-walkthrough" / str(port)
    p.mkdir(parents=True, exist_ok=True)
    p.chmod(0o700)
    return p


def read_hub_file(port):
    """The tokens of the hub on this port, running or not."""
    try:
        return json.loads((store_dir(port) / "hub.json").read_text())
    except (OSError, ValueError):
        return {}


def code_version():
    here = pathlib.Path(__file__).resolve().parent
    return hashlib.sha256(b"".join((here / n).read_bytes() for n in ("serve.py", "render.py"))).hexdigest()[:16]


def call_hub(port, path, body, timeout=180):
    """POST to a running hub. Returns (status, json) or None when no hub answers on the port."""
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "X-Hub-Token": read_hub_file(port).get("token", "")})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}
    except (urllib.error.URLError, ConnectionError, TimeoutError, ValueError):
        return None


def stop_hub(port):
    """Asks the hub to stop and waits until it has. False when no hub of yours is running."""
    r = call_hub(port, "/hub/stop", {})
    if not r or r[0] != 200:
        return False
    for _ in range(1800):  # it finishes a review that is being posted first
        try:
            os.kill(r[1]["pid"], 0)
        except ProcessLookupError:
            return True
        time.sleep(0.1)
    sys.exit("The review hub is still finishing a request; try again in a minute.")


def ensure_hub(port):
    """Leaves a hub with this version of the code running on the port, as a process that outlives this one."""
    store, version = store_dir(port), code_version()
    with open(store / "start.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)  # two agents starting at once share one hub
        r = call_hub(port, "/hub/ping", {}, timeout=10)
        if r and r[0] == 200:
            if r[1]["version"] == version:
                return
            stop_hub(port)
        with open(store / "hub.log", "w") as log:
            # A session of its own, with no terminal, pipe or working directory of the caller's to hold on to.
            hub = subprocess.Popen([sys.executable, "-u", str(pathlib.Path(__file__).resolve()), "--hub", "--port", str(port)],
                                   stdin=subprocess.DEVNULL, stdout=log, stderr=log, cwd=store, start_new_session=True)
        for _ in range(300):
            if hub.poll() is not None:
                sys.exit((store / "hub.log").read_text().strip() or "The review hub stopped as it started.")
            r = call_hub(port, "/hub/ping", {}, timeout=10)
            if r and r[0] == 200:
                return
            time.sleep(0.1)
        sys.exit(f"The review hub did not answer; see {store / 'hub.log'}")


def run_hub(port):
    version = code_version()
    hub = Hub(port)
    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(hub, version))
    except OSError as e:
        sys.exit(f"Could not listen on port {port}, which something other than your review hub may be using: {e.strerror}")
    hub.restore()
    write_file(hub.store / "hub.json", json.dumps({"token": hub.token, "index_token": hub.index_token}))
    signal.signal(signal.SIGTERM, lambda *a: threading.Thread(target=server.shutdown, daemon=True).start())
    print(f"Review hub {version} at http://127.0.0.1:{port}/")
    with contextlib.suppress(KeyboardInterrupt):
        server.serve_forever()
    server.server_close()
    hub.lock.acquire()
    for r in hub.reviews.values():  # let a review that is being posted finish and be recorded, then take no more
        r.lock.acquire()


def make_handler(hub, version):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def send(self, code, body, ctype="application/json", extra=()):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            for k, v in extra:
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body if isinstance(body, bytes) else json.dumps(body).encode())

        def host_ok(self):
            return self.headers.get("Host") in (f"127.0.0.1:{hub.port}", f"localhost:{hub.port}")

        def route(self):
            m = re.fullmatch(r"/r/([A-Za-z0-9._-]+)(/(review|state|file|status|refresh)?)?", self.path.split("?")[0])
            return (m.group(1), m.group(2), m.group(3)) if m else (None, None, None)

        def do_GET(self):
            if not self.host_ok():
                return self.send(404, {"error": "not found"})
            if self.path.split("?")[0] == "/":
                return self.send(200, hub.index().encode(), "text/html; charset=utf-8")
            rid, slash, action = self.route()
            review = hub.get(rid) if rid else None
            if not review or action:
                return self.send(404, {"error": "not found"})
            if not slash:  # the page calls review/state/file relative to its own URL
                return self.send(301, b"", "text/plain", [("Location", f"/r/{rid}/")])
            try:
                page = review.page()
            except SystemExit as e:  # render.py reports bad data by exiting
                return self.send(500, {"error": str(e)})
            self.send(200, page.encode(), "text/html; charset=utf-8")

        def body(self):
            try:
                return json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            except ValueError:
                return None

        def do_POST(self):
            if not self.host_ok():
                return self.send(403, {"error": "forbidden"})
            if self.path in ("/hub/remove", "/hub/clear-submitted", "/hub/sync"):
                if not secrets.compare_digest(self.headers.get("X-Index-Token", ""), hub.index_token):
                    return self.send(403, {"error": "forbidden"})
                req = self.body()
                if self.path == "/hub/sync":
                    return self.send(200, {"changed": hub.sync()})
                try:
                    if self.path == "/hub/clear-submitted":
                        return self.send(200, {"removed": hub.clear_submitted()})
                    if not isinstance(req, dict) or not hub.remove(str(req.get("id", ""))):
                        return self.send(404, {"error": "no such walkthrough"})
                except OSError as e:
                    return self.send(500, {"error": f"could not delete it: {e}"})
                return self.send(200, {"removed": 1})
            if self.path in ("/hub/add", "/hub/ping", "/hub/stop", "/hub/refresh"):
                if not secrets.compare_digest(self.headers.get("X-Hub-Token", ""), hub.token):
                    return self.send(403, {"error": "forbidden"})
                if self.path == "/hub/ping":
                    return self.send(200, {"version": version})
                if self.path == "/hub/stop":
                    self.send(200, {"pid": os.getpid()})
                    return threading.Thread(target=self.server.shutdown, daemon=True).start()
                req = self.body()
                if self.path == "/hub/refresh":
                    review = hub.find(str((req or {}).get("data", "")))
                    if not review:
                        return self.send(404, {"error": "that walkthrough is not on the running hub; add it with serve.py first"})
                    try:
                        review.refresh()
                    except ReviewError as e:
                        return self.send(409, {"error": str(e)})
                    return self.send(200, {"gen": review.gen, "head": review.file_ref[:8], "where": review.where()})
                if not isinstance(req, dict) or not req.get("data") or not req.get("diff"):
                    return self.send(400, {"error": "bad request"})
                try:
                    review = Review(req["data"], req["diff"], req.get("local"), req.get("round"), bool(req.get("dry")))
                except ReviewError as e:
                    return self.send(400, {"error": str(e)})
                except SystemExit as e:
                    return self.send(400, {"error": str(e)})
                rid, url = hub.add(review)
                print(f"Serving {review.where()} at {url} with {len(review.data.get('threads', []))} existing threads. Saved state: {review.state_path}")
                return self.send(200, {"id": rid, "url": url, "where": review.where(), "threads": len(review.data.get("threads", [])),
                                       "state": str(review.state_path)})
            rid, _, action = self.route()
            review = hub.get(rid) if rid else None
            if not review or not action or not secrets.compare_digest(self.headers.get("X-Token", ""), review.token):
                return self.send(403, {"error": "forbidden"})
            req = self.body()
            if not isinstance(req, dict):
                return self.send(400, {"error": "bad request"})
            if action == "state":
                if not review.save_page(req):
                    return self.send(409, {"error": "this page is out of date; reload it"})
                return self.send(200, {"ok": True})
            if action in ("status", "refresh"):
                try:
                    if action == "refresh":
                        review.refresh()
                        return self.send(200, {"gen": review.gen})
                    return self.send(200, review.status())
                except ReviewError as e:
                    return self.send(409 if action == "refresh" else 502, {"error": str(e)})
            if action == "file":
                try:
                    return self.send(200, {"lines": review.file_lines(str(req.get("path", "")))})
                except (OSError, ValueError) as e:
                    return self.send(400, {"error": str(e)})
            self.send(*review.submit(req))

    return H


def main():
    args = sys.argv[1:]
    opt = lambda name: args[args.index(name) + 1] if name in args else None
    port = int(opt("--port") or 8765)
    if "--hub" in args:
        return run_hub(port)
    if "--stop" in args:
        if not stop_hub(port):
            sys.exit(f"No review hub of yours answered on port {port}.")
        print("Stopped the review hub. Its walkthroughs are saved and return when it starts again.")
        return
    if "--start" in args:
        ensure_hub(port)
        print(f"The review hub is running at http://127.0.0.1:{port}/")
        return
    if "--refresh" in args:
        pos = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] != "--port")]
        if len(pos) != 1:
            sys.exit(__doc__)
        ensure_hub(port)
        r = call_hub(port, "/hub/refresh", {"data": str(pathlib.Path(pos[0]).resolve())})
        if not r:
            sys.exit(f"The review hub on port {port} did not answer; run the same command again.")
        if r[0] != 200:
            sys.exit(r[1].get("error") or f"the review hub on port {port} refused the refresh ({r[0]})")
        print(f"Refreshed {r[1]['where']} to head {r[1]['head']}; drafts and comments kept.")
        return
    flags = {"--port", "--local", "--round"}
    pos = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] not in flags)]
    if len(pos) != 2:
        sys.exit(__doc__)
    req = {"data": str(pathlib.Path(pos[0]).resolve()), "diff": str(pathlib.Path(pos[1]).resolve()),
           "local": str(pathlib.Path(opt("--local")).resolve()) if opt("--local") else None,
           "round": str(pathlib.Path(opt("--round")).resolve()) if opt("--round") else None, "dry": "--dry-run" in args}
    ensure_hub(port)
    r = call_hub(port, "/hub/add", req)
    if not r:
        sys.exit(f"The review hub on port {port} did not answer; run the same command again.")
    if r[0] != 200:
        sys.exit(r[1].get("error") or f"the review hub on port {port} refused the walkthrough ({r[0]})")
    j = r[1]
    print(f"Added {j['where']} to the review hub at {j['url']} with {j['threads']} existing threads. "
          f"Saved state: {j['state']}. All walkthroughs: http://127.0.0.1:{port}/")


if __name__ == "__main__":
    main()
