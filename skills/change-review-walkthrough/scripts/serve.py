#!/usr/bin/env python3
"""Usage: serve.py data.json change.diff [--round round.diff] [--port 8765] [--dry-run]
       serve.py data.json change.diff --local <repo> [--round round.diff] [--port 8765]
       serve.py --stop [--port 8765]
One shared review hub on 127.0.0.1 serves every walkthrough, each at its own /r/<id>/ URL, with an
index of all of them at /. The first call starts the hub and keeps running; later calls add their
walkthrough to the running hub, print its URL and exit. Adding the same data.json again replaces
that walkthrough at the same URL. Remove on the index takes one off the list, and Clear all
submitted takes every submitted one off; their files stay on disk. --stop stops the hub.
Your edits, decisions and own comments are saved next to data.json, so a reload loses nothing.
PR mode (data.json has a GitHub PR url): uses the gh CLI and your gh login (no token in the page)
to show the PR description and existing threads, expand context, and post the comments you
approve as one review, plus file comments and thread replies, after a confirm in the page, once.
--dry-run prints instead of posting and keeps its saved state in a separate file.
Local mode (--local): expands context from the working tree, and Submit writes feedback.json next
to data.json, so whoever added the walkthrough can read the feedback and act on it."""
import html, json, os, pathlib, re, secrets, subprocess, sys, tempfile, threading, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from render import load, parse_diff, render


class ReviewError(Exception):
    pass


def gh(*a, stdin=None):
    return subprocess.run(["gh", *a], input=stdin, capture_output=True, text=True, timeout=60)


def plain(body):
    """Bot comments carry HTML and collapsed <details> blocks; keep the markdown text only."""
    body = re.sub(r"<details>.*?</details>", "", body or "", flags=re.S | re.I)
    body = re.sub(r"<br\s*/?>", "\n", body, flags=re.I)
    body = html.unescape(re.sub(r"<[^>]+>", "", body))
    return re.sub(r"\n{3,}", "\n\n", body).strip()


class Review:
    """One walkthrough: its data, diff, saved state and the checks on what it may post."""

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
        self.state_path = pathlib.Path(self.data_path).with_suffix(".dry-state.json" if dry else ".state.json")
        self.feedback_path = pathlib.Path(self.data_path).parent / "feedback.json"
        self.lock = threading.Lock()
        # What may be posted: Claude's drafts by (path, line), and your own comments on any diff row.
        self.diff = parse_diff(self.diff_text)
        self.allowed = {(f["path"], c["line"]) for f in data["files"] for c in f.get("comments", [])}
        self.paths = {f["path"] for f in data["files"]}
        self.rows = {p: self.row_index(p) for p in self.paths}
        self.head = "DRYRUN"
        if self.repo:
            r = gh("pr", "view", self.number, "--repo", self.repo, "--json", "headRefOid,body")
            if r.returncode:
                raise ReviewError("gh could not read the PR: " + r.stderr.strip())
            pr = json.loads(r.stdout)
            data["pr_body"] = plain(pr.get("body") or "")
            reviewed = data.get("review", {}).get("head", "")
            if not dry:
                self.head = pr["headRefOid"]
                if reviewed and not self.head.startswith(reviewed):
                    raise ReviewError(f"PR head is now {self.head[:8]} but the review was made at {reviewed}; re-run the review so lines match")
            self.file_ref = pr["headRefOid"]
            data["threads"] = self.fetch_threads()
        self.thread_ids = {str(t.get("id")) for t in data.get("threads", [])}
        self.resolvable = {str(t["id"]): t["node"] for t in data.get("threads", []) if t.get("mine") and t.get("node") and not t.get("resolved")}
        data["post"] = {"token": self.token, "repo": self.repo or "", "number": self.number or "", "dry": dry}
        self.data = data
        self.file_cache = {}
        render(data, self.diff_text, self.round_text)  # fail now, not on the first page load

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
        tmp = self.state_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(s, ensure_ascii=False, indent=1))
        tmp.replace(self.state_path)

    def fetch_threads(self):
        repo, number = self.repo, self.number
        r = gh("api", "--paginate", "--slurp", f"repos/{repo}/pulls/{number}/comments?per_page=100")
        if r.returncode:
            print("warning: could not read existing PR threads: " + r.stderr.strip())
            return []
        raw = [c for page in json.loads(r.stdout) for c in page]
        roots = {}
        for c in sorted(raw, key=lambda c: c["created_at"]):
            root = c.get("in_reply_to_id") or c["id"]
            t = roots.setdefault(root, {"id": str(root), "path": c["path"], "side": c.get("side") or "RIGHT", "line": c.get("line"),
                                        "original_line": c.get("original_line"), "url": c["html_url"], "comments": []})
            t["comments"].append({"author": (c.get("user") or {}).get("login", "?"), "at": c["created_at"][:10],
                                  "body": plain(c["body"]), "url": c["html_url"]})
        out = list(roots.values())
        me = gh("api", "user", "--jq", ".login")
        me = me.stdout.strip() if not me.returncode else ""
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
        with self.lock:
            s = self.read_state()
            s["page"] = {k: req.get(k) for k in ("edits", "dec", "review", "event", "viewed", "own", "nid", "ready", "res")}
            self.write_state(s)

    def submit(self, req):
        """Returns (http status, response body)."""
        repo, number, head = self.repo, self.number, self.head
        with self.lock:
            if self.read_state().get("submitted"):
                return 409, {"error": "a review was already submitted for this walkthrough"}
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
                self.feedback_path.write_text(json.dumps(feedback, ensure_ascii=False, indent=1))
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
                for rp in replies:
                    r = gh("api", "-X", "POST", f"repos/{repo}/pulls/{number}/comments/{rp['thread']}/replies", "-f", f"body={rp['body']}")
                    if r.returncode:
                        errors.append(f"reply to thread {rp['thread']}: {(r.stderr or r.stdout).strip()[:200]}")
                for t in resolves:
                    r = gh("api", "graphql", "-f", "query=mutation($t:ID!){resolveReviewThread(input:{threadId:$t}){thread{isResolved}}}", "-f", "t=" + self.resolvable[t])
                    if r.returncode:
                        errors.append(f"resolve thread {t}: {(r.stderr or r.stdout).strip()[:200]}")
            s = self.read_state()
            s["submitted"], s["posted"] = url, keys
            self.write_state(s)
        return 200, {"url": url, "errors": errors}

    def submitted(self):
        with self.lock:
            return self.read_state().get("submitted")


class Hub:
    """Every walkthrough the hub serves, by id, in the order they were added."""

    def __init__(self, port):
        self.port, self.token = port, secrets.token_urlsafe(24)
        self.index_token = secrets.token_urlsafe(24)  # for the index page's own buttons, never for adding or stopping
        self.reviews, self.lock = {}, threading.Lock()

    def add(self, review):
        with self.lock:
            rid = next((k for k, r in self.reviews.items() if r.data_path == review.data_path), None)
            if rid is None:
                base, n = review.slug(), 1
                rid = base
                while rid in self.reviews:
                    n += 1
                    rid = f"{base}-{n}"
            self.reviews[rid] = review
        return rid, f"http://127.0.0.1:{self.port}/r/{rid}/"

    def remove(self, rid):
        """Drops a walkthrough from the hub. Its data, saved drafts and feedback stay on disk."""
        with self.lock:
            return self.reviews.pop(rid, None) is not None

    def clear_submitted(self):
        with self.lock:
            items = list(self.reviews.items())
        gone = [rid for rid, r in items if r.submitted()]
        with self.lock:
            for rid in gone:
                self.reviews.pop(rid, None)
        return len(gone)

    def get(self, rid):
        with self.lock:
            return self.reviews.get(rid)

    def index(self):
        with self.lock:
            items = list(self.reviews.items())
        esc = html.escape
        rows, done_count = [], 0
        for rid, r in reversed(items):
            d, done = r.data, r.submitted()
            done_count += bool(done)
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
                state = '<span class="stc">Open</span>'
            elif str(done).startswith("http"):
                state = f'<a class="stc posted" href="{esc(done)}" target="_blank" rel="noopener">Posted</a>'
            else:
                state = f'<span class="stc posted">{"Sent" if r.local_repo else "Dry run" if r.dry else "Posted"}</span>'
            rows.append(f'<li class="hl{" done" if done else ""}"><h2><a href="/r/{esc(rid)}/">{esc(d.get("title") or rid)}</a>{ref}</h2>'
                        f'<div class="hst">{state}<button type="button" class="hrm" data-remove="{esc(rid)}" data-open="{0 if done else 1}" '
                        f'aria-label="Remove {esc(d.get("title") or rid)} from this list">Remove</button></div>'
                        f'<p class="src">{esc(src)}{" <b>" + esc(rnd) + "</b>" if rnd else ""}</p>'
                        f'<p class="hfacts"><span class="stat"><span class="a">+{add}</span> <span class="d">-{dele}</span></span>'
                        f'<span>{esc(facts)}</span>{chips}</p></li>')
        total = len(items)
        clear = '<button type="button" class="hrm" data-clear>Clear all submitted</button>' if done_count else ""
        prog = (f'<div class="prog"><div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="{total}" aria-valuenow="{done_count}" '
                f'aria-label="Walkthroughs submitted"><span style="width:{done_count / total * 100:.0f}%"></span></div>'
                f'<span>{done_count} of {total} submitted</span>'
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
  if (b.dataset.open === '1' && !confirm("This review isn't submitted yet. Remove it anyway? Your saved drafts stay on disk.")) return;
  b.disabled = true;
  const r = await post('clear' in b.dataset ? '/hub/clear-submitted' : '/hub/remove', {id: b.dataset.remove}).catch(() => null);
  if (r && r.ok) return location.reload();
  b.disabled = false;
  document.getElementById('status').textContent = 'Could not remove. Is the review hub still running?';
  alert('Could not remove. Is the review hub still running?');
});
"""


def hub_file(port):
    """Where the running hub leaves its port token, readable by this user only."""
    return pathlib.Path(tempfile.gettempdir()) / f"change-review-walkthrough-{os.getuid()}-{port}.json"


def write_hub_file(hub):
    p = hub_file(hub.port)
    tmp = p.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump({"port": hub.port, "token": hub.token, "pid": os.getpid()}, f)
    tmp.replace(p)


def read_hub_token(port):
    p = hub_file(port)
    try:
        if p.stat().st_uid != os.getuid():
            return None
        return json.loads(p.read_text()).get("token")
    except (OSError, ValueError):
        return None


def call_hub(port, path, body, token):
    """POST to a running hub. Returns (status, json) or None when no hub answers on the port."""
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "X-Hub-Token": token or ""})
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}
    except (urllib.error.URLError, ConnectionError, TimeoutError, ValueError):
        return None


def make_handler(hub):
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
            m = re.fullmatch(r"/r/([A-Za-z0-9._-]+)(/(review|state|file)?)?", self.path.split("?")[0])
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
            if self.path in ("/hub/remove", "/hub/clear-submitted"):
                if not secrets.compare_digest(self.headers.get("X-Index-Token", ""), hub.index_token):
                    return self.send(403, {"error": "forbidden"})
                if self.path == "/hub/clear-submitted":
                    return self.send(200, {"removed": hub.clear_submitted()})
                req = self.body()
                if not isinstance(req, dict) or not hub.remove(str(req.get("id", ""))):
                    return self.send(404, {"error": "no such walkthrough"})
                return self.send(200, {"removed": 1})
            if self.path in ("/hub/add", "/hub/stop"):
                if not secrets.compare_digest(self.headers.get("X-Hub-Token", ""), hub.token):
                    return self.send(403, {"error": "forbidden"})
                if self.path == "/hub/stop":
                    self.send(200, {"ok": True})
                    return threading.Thread(target=self.server.shutdown, daemon=True).start()
                req = self.body()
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
                review.save_page(req)
                return self.send(200, {"ok": True})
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
    if "--stop" in args:
        r = call_hub(port, "/hub/stop", {}, read_hub_token(port))
        if not r or r[0] != 200:
            sys.exit(f"No review hub of yours answered on port {port}.")
        print("Stopped the review hub.")
        return
    flags = {"--port", "--local", "--round"}
    pos = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] not in flags)]
    if len(pos) != 2:
        sys.exit(__doc__)
    req = {"data": str(pathlib.Path(pos[0]).resolve()), "diff": str(pathlib.Path(pos[1]).resolve()),
           "local": str(pathlib.Path(opt("--local")).resolve()) if opt("--local") else None,
           "round": str(pathlib.Path(opt("--round")).resolve()) if opt("--round") else None, "dry": "--dry-run" in args}
    sys.stdout.reconfigure(line_buffering=True)

    token = read_hub_token(port)
    if token:
        r = call_hub(port, "/hub/add", req, token)
        if r and r[0] == 200:
            j = r[1]
            print(f"Added {j['where']} to the running review hub at {j['url']} with {j['threads']} existing threads. "
                  f"Saved state: {j['state']}. All walkthroughs: http://127.0.0.1:{port}/")
            return
        if r:
            sys.exit(r[1].get("error") or f"the review hub on port {port} refused the walkthrough ({r[0]})")

    hub = Hub(port)
    try:
        review = Review(req["data"], req["diff"], req["local"], req["round"], req["dry"])
    except ReviewError as e:
        sys.exit(str(e))
    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(hub))
    except OSError:
        sys.exit(f"Port {port} is in use by something other than your review hub; pass --port with a free port")
    write_hub_file(hub)
    rid, url = hub.add(review)
    print(f"Started the review hub at http://127.0.0.1:{port}/ (Ctrl+C or serve.py --stop to stop).")
    print(f"Serving {review.where()} at {url} with {len(review.data.get('threads', []))} existing threads. Saved state: {review.state_path}")
    try:
        server.serve_forever()
    finally:
        try:
            if read_hub_token(port) == hub.token:
                hub_file(port).unlink()
        except OSError:
            pass


if __name__ == "__main__":
    main()
