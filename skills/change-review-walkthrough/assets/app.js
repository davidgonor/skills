/* Data shape is documented in references/page-data.md. render.py attaches each file's full diff as f.diff
   (rows are [sign, code, old line, new line, changed-this-round flag]). Nothing leaves this page unless
   it is served by serve.py and you confirm the submit. */
const D = JSON.parse(document.getElementById('data').textContent);
const FILES = D.files, BASE = D.base || 'base', LIVE = !!D.post, FOCUS = D.focus || [];
/* JUDGE: questions only the reviewer can answer. Pages built before it existed have focus items instead. */
const JUDGE = D.judgment || null;
const LOCAL = D.mode === 'local';
const byId = Object.fromEntries(FILES.map(f => [f.id, f]));
const IDX = Object.fromEntries(FILES.map((f, i) => [f.id, i])), idxOf = id => id in IDX ? IDX[id] : -1;
const base = p => p.split('/').pop();
const dirOf = p => p.includes('/') ? p.split('/').slice(0, -1).join('/') + '/' : '';
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

/* ---------- syntax highlighting: a small offline tokenizer, one line at a time, no dependencies ----------
   st carries an open block comment or multi-line string from row to row ({end, cls}); langOf picks a spec by file name. */
const W = s => new Set(s.split(' '));
const CL = {lc: ['//'], ml: [['/*', '*/', 'c']], q: '"\''};
const HASH = {lc: ['#'], lcWs: 1, q: '"\''};
const LANGS = {
  js: {...CL, q: '"\'`', bt: 1, caps: 1, kw: W('async await break case catch class const continue debugger default delete do else enum export extends finally for from function if implements import in instanceof interface let new of package private protected public readonly return static super switch this throw try type typeof var void while with yield as is keyof namespace declare abstract null undefined true false NaN Infinity')},
  go: {...CL, q: '"\'`', bt: 1, caps: 1, kw: W('break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false iota'), ty: W('string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 bool byte rune error any complex64 complex128')},
  py: {...HASH, ml: [['"""', '"""', 's'], ["'''", "'''", 's']], caps: 1, kw: W('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield None True False self cls match case')},
  rb: {...HASH, caps: 1, kw: W('alias and begin break case class def do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require require_relative attr_accessor attr_reader attr_writer')},
  sh: {...HASH, dollar: 1, kw: W('if then else elif fi for while until do done case esac in function return exit export local readonly set unset source echo cd test select break continue shift trap eval exec')},
  java: {...CL, caps: 1, kw: W('abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield null true false'), ty: W('int long short byte char float double boolean String Object')},
  kt: {...CL, caps: 1, kw: W('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where abstract actual annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg')},
  swift: {...CL, caps: 1, kw: W('actor associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough fileprivate final for func guard if import in indirect infix init inout internal is lazy let mutating nil nonmutating open operator override postfix precedencegroup prefix private protocol public repeat rethrows return self Self static struct subscript super switch throw throws true false try typealias var weak where while')},
  cs: {...CL, caps: 1, kw: W('abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile while record init required get set')},
  rs: {...CL, caps: 1, chr: 1, kw: W('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while macro_rules'), ty: W('i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box')},
  c: {...CL, caps: 0, kw: W('auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while class namespace template typename public private protected virtual new delete this using try catch throw nullptr true false bool constexpr override final NULL #include #define #ifdef #ifndef #endif #if #else #pragma')},
  php: {...CL, lc: ['//', '#'], caps: 1, dollar: 1, kw: W('abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile extends final finally fn for foreach function global if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait true false try unset use var while yield')},
  sql: {lc: ['--'], ml: [['/*', '*/', 'c']], q: '\'"`', ci: 1, kw: W('select from where and or not in is null as join left right inner outer full cross on group by order having limit offset insert into values update set delete create alter drop table index view database schema primary key foreign references unique default constraint check distinct union all exists between like ilike case when then else end with returning begin commit rollback true false asc desc count sum avg min max cascade add column if'), ty: W('int integer bigint smallint serial text varchar char boolean bool date time timestamp timestamptz numeric decimal float double json jsonb uuid')},
  css: {ml: [['/*', '*/', 'c']], q: '"\'', hex: 1, at: 1, dash: 1, kw: W('important inherit initial unset none auto')},
  html: {ml: [['<!--', '-->', 'c']], q: '"\'', tag: 1},
  json: {q: '"', json: 1, kw: W('true false null')},
  yaml: {...HASH, key: /^(\s*(?:-\s+)*)([\w.\/"'-]+)(\s*:)(?=\s|$)/, kw: W('true false null yes no on off')},
  toml: {...HASH, key: /^(\s*)([\w."'-]+)(\s*=)/, kw: W('true false')},
  lua: {lc: ['--'], ml: [['--[[', ']]', 'c']], q: '"\'', kw: W('and break do else elseif end false for function goto if in local nil not or repeat return then true until while')},
  dockerfile: {...HASH, ci: 0, kw: W('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS')},
  /* ci: keywords are case-blind. esc: what escapes a character inside "double quotes"; single quotes have no escape. */
  ps: {...HASH, ml: [['<#', '#>', 'c'], ['@"', '"@', 's'], ["@'", "'@", 's']], ci: 1, esc: '`', ps: 1, dollar: /^\$(?:\w+(?::\w+)?|\{[^}]*\}|[?$^])/, kw: W('begin break catch class continue data do dynamicparam else elseif end enum exit filter finally for foreach from function hidden if in param process return static switch throw trap try until using while -eq -ne -gt -ge -lt -le -like -notlike -match -notmatch -replace -contains -notcontains -in -notin -is -isnot -as -and -or -not -xor -band -bor -split -join -f')},
  hcl: {...CL, lc: ['#', '//'], q: '"', dash: 1, kw: W('resource data variable output locals module provider terraform for in if dynamic true false null')},
  proto: {...CL, caps: 1, kw: W('syntax package import option message enum service rpc returns stream repeated optional required map oneof reserved extend true false'), ty: W('double float int32 int64 uint32 uint64 sint32 sint64 fixed32 fixed64 sfixed32 sfixed64 bool string bytes')},
  make: {...HASH, dollar: /^\$(?:\([^)]*\)|\{[^}]*\}|[@<^?*$])/, kw: W('include ifeq ifneq ifdef ifndef else endif define endef export override')},
  md: {md: 1}
};
const EXTS = {js: 'js mjs cjs jsx ts tsx mts cts vue svelte', go: 'go', py: 'py pyi', rb: 'rb rake gemspec', sh: 'sh bash zsh ksh', java: 'java scala groovy gradle', kt: 'kt kts', swift: 'swift', cs: 'cs', rs: 'rs',
  c: 'c h cc cpp cxx hpp hh m mm dart', ps: 'ps1 psm1 psd1', hcl: 'tf tfvars hcl', proto: 'proto', make: 'mk', md: 'md markdown mdx', php: 'php', sql: 'sql', css: 'css scss less', html: 'html htm xml svg xhtml plist', json: 'json jsonc json5 geojson', yaml: 'yml yaml', toml: 'toml ini cfg conf', lua: 'lua'};
const EXT_LANG = {}; Object.keys(EXTS).forEach(k => EXTS[k].split(' ').forEach(e => { EXT_LANG[e] = k; }));
const NAME_LANG = {dockerfile: 'dockerfile', 'jenkinsfile': 'java', 'gemfile': 'rb', 'rakefile': 'rb', makefile: 'make', gnumakefile: 'make'};
const langCache = {};
function langOf(path) {
  if (path in langCache) return langCache[path];
  const name = path.split('/').pop().toLowerCase(), dot = name.lastIndexOf('.');
  const k = NAME_LANG[name] || (dot >= 0 ? EXT_LANG[name.slice(dot + 1)] : null);
  if (k === 'js' && /\.(vue|svelte)$/.test(name)) return langCache[path] = LANGS.html;
  return langCache[path] = k ? LANGS[k] : null;
}
const NUM = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)[a-zA-Z%]*/;
/* Markdown is coloured one line at a time and carries nothing over: a hunk that starts inside a fenced block would otherwise invert the rest. */
const MD_TOKEN = /(`[^`]+`)|(\[[^\]]*\]\([^)\s]*\))|(\*\*[^*]+\*\*)/g;
function hlMd(code) {
  const span = (cls, s) => '<span class="t-' + cls + '">' + esc(s) + '</span>';
  if (/^\s{0,3}#{1,6}\s/.test(code)) return span('k', code);
  if (/^\s*(```|~~~|>)/.test(code)) return span('c', code);
  const m = /^(\s*)([-*+]|\d+\.)(?=\s)/.exec(code);
  let out = m ? m[1] + span('n', m[2]) : '', at = m ? m[0].length : 0;
  for (const t of code.slice(at).matchAll(MD_TOKEN)) {
    const i = (m ? m[0].length : 0) + t.index;
    out += esc(code.slice(at, i)) + span(t[1] ? 's' : t[2] ? 'f' : 't', t[0]); at = i + t[0].length;
  }
  return out + esc(code.slice(at));
}
function hl(code, L, st) {
  if (!L || code.length > 2000) return esc(code);
  if (L.md) return hlMd(code);
  let out = '', plain = '', i = 0;
  const flush = () => { if (plain) { out += esc(plain); plain = ''; } };
  const put = (cls, s) => { flush(); out += '<span class="t-' + cls + '">' + esc(s) + '</span>'; };
  if (st.end) {
    const j = code.indexOf(st.end);
    if (j < 0) { put(st.cls, code); return out; }
    put(st.cls, code.slice(0, j + st.end.length)); i = j + st.end.length; st.end = null;
  }
  if (L.key) {
    const m = L.key.exec(code.slice(i));
    if (m) { plain += m[1]; put('f', m[2]); plain += m[3]; i += m[0].length; }
  }
  while (i < code.length) {
    const ch = code[i];
    let hit = false;
    for (const [o, c, cls] of L.ml || []) {
      if (!code.startsWith(o, i)) continue;
      const j = code.indexOf(c, i + o.length);
      if (j < 0) { put(cls, code.slice(i)); st.end = c; st.cls = cls; return out; }
      put(cls, code.slice(i, j + c.length)); i = j + c.length; hit = true; break;
    }
    if (hit) continue;
    if (L.lc && L.lc.some(p => code.startsWith(p, i) && (!L.lcWs || i === 0 || /\s/.test(code[i - 1])))) { put('c', code.slice(i)); break; }
    if (L.q && L.q.includes(ch) && !(L.chr && ch === "'" && !/^'(?:\\.[^']*|[^\\'])'/.test(code.slice(i)))) {
      let j = i + 1;
      const bs = L.esc ? (ch === '"' ? L.esc : '') : '\\';
      while (j < code.length && code[j] !== ch) j += code[j] === bs ? 2 : 1;
      if (j >= code.length) {  // no closing quote on this line
        put('s', code.slice(i)); if (L.bt && ch === '`') { st.end = '`'; st.cls = 's'; }
        break;
      }
      const s = code.slice(i, j + 1);
      i = j + 1;
      put(L.json && /^\s*:/.test(code.slice(i)) ? 'f' : 's', s);
      continue;
    }
    if (L.tag && ch === '<') {
      const m = /^<\/?[A-Za-z][\w:.-]*/.exec(code.slice(i));
      if (m) { put('k', m[0]); i += m[0].length; continue; }
    }
    if (L.at && ch === '@') { const m = /^@[\w-]+/.exec(code.slice(i)); if (m) { put('k', m[0]); i += m[0].length; continue; } }
    if (L.hex && ch === '#') { const m = /^#[\da-fA-F]{3,8}\b/.exec(code.slice(i)); if (m) { put('n', m[0]); i += m[0].length; continue; } }
    if (L.dollar && ch === '$') { const m = (L.dollar.exec ? L.dollar : /^\$(?:\w+|\{[^}]*\})/).exec(code.slice(i)); if (m) { put('t', m[0]); i += m[0].length; continue; } }
    if (L.ps && ch === '[' && !/[\w)}]/.test(code[i - 1] || '')) { const m = /^\[[A-Za-z_][\w.]*(?:\[\])?\]/.exec(code.slice(i)); if (m) { put('t', m[0]); i += m[0].length; continue; } }  // [string], not $a[i]
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(code[i + 1] || ''))) {
      const m = NUM.exec(code.slice(i + (ch === '.' ? 1 : 0)));
      if (m) { const len = m[0].length + (ch === '.' ? 1 : 0); put('n', code.slice(i, i + len)); i += len; continue; }
    }
    const idRe = L.ps ? /^-?[A-Za-z_][\w-]*/ : L.dash ? /^-{0,2}[A-Za-z_][\w-]*/ : /^[A-Za-z_$#][\w$]*/;
    const m = idRe.exec(code.slice(i));
    if (m && !(ch === '#' && !(L.kw && L.kw.has('#include')))) {
      const w = m[0], k = L.ci ? w.toLowerCase() : w, after = code.slice(i + w.length);
      let cls = '';
      if (L.kw && L.kw.has(k)) cls = 'k';
      else if (L.ty && L.ty.has(w)) cls = 't';
      else if (L.ps && w.includes('-')) cls = 'f';  // Verb-Noun commands and -Parameters
      else if (L.tag ? /^\s*=/.test(after) : L.dash ? /^\s*:/.test(after) : /^\s*\(/.test(after)) cls = 'f';
      else if (L.caps && /^[A-Z][a-z]/.test(w)) cls = 't';
      if (cls) put(cls, w); else plain += w;
      i += w.length; continue;
    }
    plain += ch; i++;
  }
  flush();
  return out;
}
const T = FILES.reduce((a, f) => ({add: a.add + (f.add || 0), del: a.del + (f.del || 0)}), {add: 0, del: 0});
const SEV = ['important', 'question', 'suggestion', 'nit', 'optional'];
const SEVN = {important: 'Important', question: 'Question', suggestion: 'Suggestion', nit: 'Nit', optional: 'Optional'};
/* Claude's drafts are numbered in reading order (file order, then line) so numbers match the diff top to bottom. */
const CM = FILES.flatMap((f, fi) => (f.comments || []).map((c, ci) => ({...c, fid: f.id, key: f.id + '.' + ci, ref: f.path + ':' + c.line, fi}))).sort((a, b) => a.fi - b.fi || a.line - b.line);
CM.forEach((c, i) => c.n = i + 1);
const BYSEV = CM.slice().sort((a, b) => SEV.indexOf(a.sev) - SEV.indexOf(b.sev) || a.n - b.n);
/* A draft whose line changed or is gone after a refresh is outdated: kept and shown, never placed on a line or posted. */
const cmOf = id => CM.filter(c => c.fid === id && !c.outdated);
const lostOf = id => CM.filter(c => c.fid === id && c.outdated);
const START = FILES[0];
const THREADS = D.threads || [];
/* A draft with reply_to agrees with someone's existing thread: it sits in that thread and is posted as a reply on it. */
const threadOf = c => c.reply_to == null ? null : THREADS.find(t => String(t.id) === String(c.reply_to));
const replyChip = c => c.reply_to == null ? '' : '<span class="chip th-chip">Reply</span>';
const thOf = f => THREADS.filter(t => t.path === f.path);
/* files safe to skim; one with a draft or a thread is never routine, even when the thread arrived after the page was written */
const SKIM = (D.skim || []).map(g => ({...g, files: g.files.map(id => byId[id]).filter(f => f && !f.gone && !(f.comments || []).length && !thOf(f).length)})).filter(g => g.files.length);
const ROUTINE = new Set(SKIM.flatMap(g => g.files.map(f => f.id)));
const ORPHANS = THREADS.filter(t => !FILES.some(f => f.path === t.path));
const ROUND = D.round && D.round.label ? D.round : null;
const LV = D.live || null;
const inRound = f => (f.diff || []).some(h => h.rows.some(r => r[4]));
const shownFiles = () => FILES.filter(f => !S.onlyRound || inRound(f));
const EVENTS = LOCAL ? [['QUESTIONS', 'Questions'], ['FIX', 'Fix these'], ['APPROVE', 'Looks good']] : [['COMMENT', 'Comment'], ['APPROVE', 'Approve'], ['REQUEST_CHANGES', 'Request changes']];

/* The page has three stages: brief (where to look), review (every file, one after the other) and send (what goes out). */
const STAGES = [['brief', 'Brief'], ['review', 'Review'], ['send', 'Send']];
const S = {stage: 'brief', cur: START.id, viewed: new Set(), collapsed: new Set(FILES.filter(f => f.generated).map(f => f.id)), edits: {}, dec: {}, event: LOCAL ? 'FIX' : 'COMMENT', ready: false,
  own: [], nid: 0, posted: {}, err: {}, busy: '', copied: '', flash: '', status: '', review: (D.review && D.review.body) || '', reviewUrl: '', reviewErr: '', reviewWarn: '',
  ed: {}, navKey: '', gh: D.gh || null, thOpen: {}, cmc: {}, res: {}, desc: false, descAll: false, sk: {}, onlyRound: false, exp: {}, ft: {}, focusKey: '', gen: LV ? LV.gen : 0, upd: null, updSig: '', dot: false, pulse: 0, note: '', stale: false, liveErr: ''};
/* Restore saved edits, decisions and your own comments: from serve.py when served, else from this browser. */
const STORE = 'walkthrough:' + (D.url || D.title) + ':' + ((D.review && D.review.head) || '') + ':' + (ROUND ? ROUND.label : '');
const SAVED = D.saved || (() => { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; } })();
if (SAVED) {
  Object.assign(S.edits, SAVED.edits || {}); Object.assign(S.dec, SAVED.dec || {});
  if (typeof SAVED.review === 'string') S.review = SAVED.review;
  if (SAVED.event && EVENTS.some(e => e[0] === SAVED.event)) S.event = SAVED.event;
  Object.assign(S.res, SAVED.res || {}); S.ready = !!SAVED.ready; S.own = Array.isArray(SAVED.own) ? SAVED.own.filter(o => o && o.key && (byId[o.fid] || o.kind === 'reply')) : []; S.nid = SAVED.nid || S.own.length;
  (SAVED.viewed || []).forEach(id => { if (byId[id]) { S.viewed.add(id); S.collapsed.add(id); } });
  S.reviewUrl = SAVED.reviewUrl || '';
  (SAVED.posted || []).forEach(k => { S.posted[k] = S.reviewUrl || 'posted'; });
}
/* serve.py refreshes a PR walkthrough when the PR moves. Carry each of your own line comments to where its line sits now;
   one whose line changed or is gone is marked outdated and kept. `from` is the refresh these anchors were last carried to. */
function carryOwn(from) {
  const maps = LV ? LV.maps.filter(m => m.gen > from) : [];
  if (!maps.length) return;
  S.own.forEach(o => {
    if (o.kind !== 'line' || o.outdated) return;
    const f = byId[o.fid], to = p => {
      let line = p.line;
      for (const m of maps) { const v = (m.files[f.path] || {})[(p.side === 'LEFT' ? 'L:' : 'R:') + line]; if (v === null) return null; if (v !== undefined) line = v; }
      return {side: p.side, line};
    };
    const find = p => { for (let h = 0; h < (f.diff || []).length; h++) { const i = f.diff[h].rows.findIndex(r => p.side === 'LEFT' ? r[0] === '-' && r[2] === p.line : r[0] !== '-' && r[3] === p.line); if (i >= 0) return [h, i]; } return null; };
    const a = to(o.start), b = to(o.end), x = a && find(a), y = b && find(b);
    if (!x || !y || x[0] !== y[0] || x[1] > y[1]) { o.outdated = true; return; }
    Object.assign(o, {start: a, end: b, h: x[0], lo: x[1], hi: y[1]});
  });
}
carryOwn(SAVED && SAVED.gen || 0);
let saveTimer = null, lastSaved = '';
const stateBlob = () => JSON.stringify({edits: S.edits, dec: S.dec, review: S.review, event: S.event, viewed: [...S.viewed], own: S.own, nid: S.nid, ready: S.ready, res: S.res, gen: S.gen});
const saveReq = blob => fetch('state', {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Token': D.post.token}, body: blob});
function persist() {
  const blob = stateBlob();
  if (blob === lastSaved) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    lastSaved = blob;
    if (LIVE) saveReq(blob).then(r => { if (r.status === 409) { S.stale = true; paintLive(); } else if (!r.ok) lastSaved = ''; }).catch(() => { lastSaved = ''; });
    else try { localStorage.setItem(STORE, blob); } catch (e) {}
  }, 400);
}
async function flushState() {
  clearTimeout(saveTimer);
  const blob = stateBlob(), r = await saveReq(blob);
  if (!r.ok) throw new Error(r.status === 409 ? 'This page is out of date. Reload it first.' : 'Could not save your drafts, so nothing was refreshed.');
  lastSaved = blob;
}

/* ---------- drafts: Claude's (CM) and yours (S.own: line ranges, whole files, thread replies) ---------- */
const txt = c => S.edits[c.key] !== undefined ? S.edits[c.key] : c.body;
/* Claude's drafts start undecided; yours start approved, since you wrote them. Only approved ones are sent. */
const stateOf = c => S.posted[c.key] ? 'posted' : c.outdated ? 'outdated' : S.dec[c.key] || 'draft';
const ownState = o => S.posted[o.key] ? 'posted' : o.outdated ? 'outdated' : o.dec || 'approved';
const STN = {draft: 'Not decided', approved: 'Added to review', dismissed: 'Skipped', outdated: 'Outdated', posted: LOCAL ? 'Sent' : 'Posted'};
const pending = () => CM.filter(c => stateOf(c) === 'approved' && txt(c).trim());  // an outdated draft is never 'approved', so it is never posted
const ownPending = () => S.own.filter(o => ownState(o) === 'approved' && o.body.trim());
const countOf = s => CM.filter(c => stateOf(c) === s).length;
const sideOf = r => r[0] === '-' ? {side: 'LEFT', line: r[2]} : {side: 'RIGHT', line: r[3]};
const ownLabel = o => o.kind === 'file' ? 'Whole file' : o.kind === 'reply' ? 'Reply' :
  (o.start.side === o.end.side && o.start.line === o.end.line ? 'Line ' : 'Lines ' + (o.start.side === 'LEFT' ? 'old ' : '') + o.start.line + '-') + (o.end.side === 'LEFT' ? 'old ' : '') + o.end.line;
const ownPath = o => byId[o.fid] ? byId[o.fid].path : o.path;
const ownRef = o => ownPath(o) + (o.kind === 'line' ? ':' + (o.start.line === o.end.line && o.start.side === o.end.side ? '' : o.start.line + '-') + o.end.line : '');
const totalPending = () => pending().length + ownPending().length;

/* ---------- small markdown renderer: escapes everything, then adds a safe subset ---------- */
function inline(s) {
  return esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}
/* nested lists: a deeper indent than the first item belongs to the item above it */
function mdList(ls) {
  const LI = /^(\s*)([-*+]|\d+\.)\s+(.*)/, base = ls[0].match(LI)[1].length, ord = /\d/.test(ls[0].match(LI)[2]); let h = '', k = 0;
  while (k < ls.length) {
    const x = ls[k++].match(LI)[3], sub = [];
    while (k < ls.length && ls[k].match(LI)[1].length > base) sub.push(ls[k++]);
    const t = x.match(/^\[([ xX])\]\s+(.*)/);
    h += (t ? '<li class="task"><span class="box" aria-hidden="true">' + (t[1] === ' ' ? '&#9744;' : '&#9745;') + '</span> ' + inline(t[2]) : '<li>' + inline(x)) + (sub.length ? mdList(sub) : '') + '</li>';
  }
  return (ord ? '<ol>' : '<ul>') + h + (ord ? '</ol>' : '</ul>');
}
function md(src) {
  const L = String(src || '').replace(/\r/g, '').split('\n'); let out = '', i = 0;
  const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/, SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const isTable = k => k + 1 < L.length && L[k].includes('|') && L[k + 1].includes('-') && SEP.test(L[k + 1]);
  const isBlock = (l, k) => /^\s*```/.test(l) || /^#{1,6}\s/.test(l) || /^>/.test(l) || HR.test(l) || /^\s*([-*+]|\d+\.)\s+/.test(l) || isTable(k);
  while (i < L.length) {
    const l = L[i];
    let m = l.match(/^\s*```\s*(\S*)/);
    if (m) {
      const code = []; i++;
      while (i < L.length && !/^\s*```/.test(L[i])) code.push(L[i++]);
      i++;
      out += '<div class="mdcode">' + (m[1] === 'suggestion' ? '<div class="mdsl">Suggested change</div>' : '') + '<pre><code>' + esc(code.join('\n')) + '</code></pre></div>';
      continue;
    }
    if ((m = l.match(/^(#{1,6})\s+(.*)/))) { out += '<p class="mdh h' + m[1].length + '">' + inline(m[2]) + '</p>'; i++; continue; }
    if (HR.test(l)) { out += '<hr>'; i++; continue; }
    if (isTable(i)) {
      const head = cells(L[i]); i += 2; const rows = [];
      while (i < L.length && L[i].trim() && L[i].includes('|')) rows.push(cells(L[i++]));
      out += '<div class="mdtbl"><table><thead><tr>' + head.map(c => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>' +
        rows.map(r => '<tr>' + head.map((_, j) => '<td>' + inline(r[j] || '') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
      continue;
    }
    if (/^>/.test(l)) { const q = []; while (i < L.length && /^>/.test(L[i])) q.push(L[i++].replace(/^>\s?/, '')); out += '<blockquote>' + md(q.join('\n')) + '</blockquote>'; continue; }
    if ((m = l.match(/^\s*([-*+]|\d+\.)\s+/))) {
      const run = []; while (i < L.length && /^\s*([-*+]|\d+\.)\s+/.test(L[i])) run.push(L[i++].replace(/\t/g, '    '));
      out += mdList(run);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const p = [];
    while (i < L.length && L[i].trim() && !isBlock(L[i], i)) p.push(L[i++]);
    out += '<p>' + p.map(inline).join('<br>') + '</p>';
  }
  return out;
}

const stat = f => '<span class="stat"><span class="a">+' + (f.add || 0) + '</span> <span class="d">-' + (f.del || 0) + '</span></span>';
const sevChip = (s, label) => '<span class="sev ' + s + '">' + (label || SEVN[s]) + '</span>';
const goneBadge = f => f.gone ? '<span class="chip rnd-chip">no longer in the PR</span>' : '';
const roundBadge = f => ROUND && inRound(f) ? '<span class="chip rnd-chip">changed in ' + esc(ROUND.label) + '</span>' : '';
const btn = (a, id, cls, inner, key, attrs) => '<button type="button" class="' + cls + '" data-act="' + a + '" data-id="' + esc(id || '') + '" data-fk="' + esc(key || a + '-' + (id || '')) + '" ' + (attrs || '') + '>' + inner + '</button>';
/* textarea height that fits the draft without scrolling (about 95 characters per line at the comment width) */
const rowsFor = s => Math.max(3, s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 95)), 1));
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const list = a => a.map(x => '<li>' + inline(x) + '</li>').join('');
const where = LOCAL ? 'Claude' : (D.post ? D.post.repo + '#' + D.post.number : '');

/* ---------- views ---------- */
function progress() {
  const t = CM.filter(c => !c.outdated), d = t.filter(c => stateOf(c) !== 'draft').length;
  if (!t.length) return '<div class="prog"><span>' + S.viewed.size + ' of ' + plural(FILES.length, 'file') + ' viewed</span></div>';
  return '<div class="prog">' + (t.length <= 12 ? '<span class="segs" aria-hidden="true">' + t.map(c => '<i class="' + stateOf(c) + '"></i>').join('') + '</span>' : '') +
    '<span>' + d + ' of ' + plural(t.length, 'draft') + ' decided</span></div>';
}
const sendLabel = () => { const n = totalPending(); return 'Send' + (n ? ' (' + n + ')' : ''); };
const isUrl = u => /^https?:\/\//.test(u || '');
function header() {
  return '<header class="top"><div class="ttl">' + (LIVE ? '<a class="hub" href="../../" aria-label="All walkthroughs" title="All walkthroughs">&#8592;</a>' : '') + '<span class="tname">' + esc(D.title) + '</span>' +
    (isUrl(D.url) ? '<a class="prlink" href="' + esc(D.url) + '" target="_blank" rel="noopener">' + esc(D.ref || D.url) + '</a>' : '<span class="mute">' + (LOCAL ? 'Local changes' : '') + '</span>') + (ROUND ? '<span class="chip rnd-chip">' + esc(ROUND.label) + '</span>' : '') +
    (D.pr_body && S.stage !== 'brief' ? btn('desc', '', 'txt sm', (S.desc ? 'Hide' : 'Show') + ' description', 'desc', 'aria-expanded="' + S.desc + '"') : '') + '</div>' +
    '<nav class="stages" aria-label="Review stages">' + STAGES.map(([k, l]) => btn('stage', k, 'stg' + (S.stage === k ? ' on' : ''), k === 'send' ? sendLabel() : l, 'stage-' + k, S.stage === k ? 'aria-current="step"' : '')).join('') + '</nav>' + progress() + '</header>' +
    (D.pr_body && S.desc && S.stage !== 'brief' ? '<section class="descp" aria-label="PR description"><h2>PR description</h2><div class="md">' + md(D.pr_body) + '</div></section>' : '');
}

/* every draft comment, yours and Claude's, in the order the page shows them: [file, hunk, row, place within the row] */
let listed = null;  // the list while the review files are drawn, since every comment shows its place in it
function draftList() {
  if (listed) return listed;
  const rowAt = (f, test) => { for (let h = 0; h < (f.diff || []).length; h++) { const i = f.diff[h].rows.findIndex(test); if (i >= 0) return [h, i]; } return null; };
  const lineAt = (f, side, line) => rowAt(f, r => side === 'LEFT' ? r[0] === '-' && r[2] === line : r[0] !== '-' && r[3] === line);
  const out = [];
  const add = (key, fid, at, sub, skip, thread) => {
    const f = byId[fid], hidden = S.onlyRound && !!f && (!inRound(f) || (!thread && at[0] >= 0 && !f.diff[at[0]].rows.some(r => r[4])));
    out.push({key, fid, thread, hidden, skip: skip || hidden, pos: [f ? idxOf(fid) : -1, at[0], at[1], sub]});
  };
  const inThread = (key, t, skip) => { const f = FILES.find(x => x.path === t.path); add(key, f ? f.id : '', (f && lineAt(f, t.side, t.line)) || [-1, THREADS.indexOf(t)], 0, skip, t); };
  CM.forEach(c => {
    if (c.outdated) return;
    const t = threadOf(c), skip = stateOf(c) === 'dismissed';
    if (t) inThread(c.key, t, skip); else add(c.key, c.fid, lineAt(byId[c.fid], 'RIGHT', c.line) || [-1, 0], 1, skip);
  });
  S.own.forEach(o => {
    if (o.outdated) return;
    if (o.kind === 'reply') { const t = THREADS.find(x => String(x.id) === String(o.thread)); if (t) inThread(o.key, t); }
    else add(o.key, o.fid, o.kind === 'file' ? [-2, 0] : [o.h, o.hi], 2);
  });
  return out.sort((a, b) => a.pos[0] - b.pos[0] || a.pos[1] - b.pos[1] || a.pos[2] - b.pos[2] || a.pos[3] - b.pos[3]);
}
function gotoDraft(key) {
  const d = draftList().find(x => x.key === key);
  if (!d) return;
  S.stage = d.fid ? 'review' : 'brief';  // a thread on a file outside the diff is listed on the brief
  if (d.hidden) S.onlyRound = false;
  if (d.fid) { S.cur = d.fid; S.collapsed.delete(d.fid); }
  if (d.thread) S.cmc['th-' + d.thread.id] = false;
  S.navKey = key; S.flash = scrollTo = 'cm-' + key;
}
/* the next or previous draft from the one you were last on, wrapping around; dismissed ones are passed over */
function stepDraft(dir) {
  const L = draftList(), n = L.length;
  let i = L.findIndex(d => d.key === S.navKey);
  if (i < 0) i = dir > 0 ? -1 : n;
  for (let k = 1; k <= n; k++) {
    const d = L[(((i + dir * k) % n) + n) % n];
    if (!d.skip) { gotoDraft(d.key); const shown = L.filter(x => !x.skip); S.status = 'Draft comment ' + (shown.indexOf(d) + 1) + ' of ' + shown.length; return; }
  }
}
/* Prev and Next on a comment's header, stepping from that comment */
function cardNav(key) {
  const L = draftList().filter(d => !d.skip), at = L.findIndex(d => d.key === key), off = L.length > (at < 0 ? 0 : 1) ? '' : ' disabled';
  return '<span class="cmnav">' + btn('prevcm', key, 'btn sm', '&#8593;', 'prevcm-' + key, 'title="Previous draft comment (p)" aria-label="Previous draft comment"' + off) +
    '<span>' + (at < 0 ? '&ndash;' : at + 1) + '/' + L.length + '</span>' + btn('nextcm', key, 'btn sm', '&#8595;', 'nextcm-' + key, 'title="Next draft comment (n)" aria-label="Next draft comment"' + off) + '</span>';
}
/* the next draft you have not decided on, after the one you were last on in this file; wraps around */
function nextOpen(fid) {
  const L = draftList(), open = d => { const c = CM.find(x => x.key === d.key); return !!c && stateOf(c) === 'draft'; };
  let i = L.findIndex(d => d.key === S.navKey && d.fid === fid);
  if (i < 0) i = L.findIndex(d => d.pos[0] >= idxOf(fid)) - 1;
  if (i < -1) i = -1;
  for (let k = 1; k <= L.length; k++) { const d = L[(i + k) % L.length]; if (open(d)) return d.key; }
  return '';
}
function nextButton(f) {
  if (S.reviewUrl) return '';
  const k = nextOpen(f.id), here = cmOf(f.id).some(c => stateOf(c) === 'draft'), cls = 'btn' + (here ? '' : ' pri');
  return k ? btn('nextopen', f.id, cls, 'Next draft', 'nextopen-' + f.id) : btn('stage', 'send', cls, 'Choose verdict', 'nextopen-' + f.id);
}

function sidebar() {
  const files = shownFiles().map(f => {
    const ds = cmOf(f.id), left = ds.filter(c => stateOf(c) === 'draft').length, own = S.own.filter(o => o.fid === f.id).length, th = thOf(f).length;
    const facts = [left ? '<b>' + left + ' to decide</b>' : ds.length ? 'Decided' : '', own ? own + ' yours' : '', th ? plural(th, 'thread') : '', f.generated ? 'generated' : '', ROUTINE.has(f.id) ? 'safe to skim' : '', f.gone ? 'no longer in the PR' : '', ROUND && inRound(f) ? 'changed in ' + esc(ROUND.label) : ''].filter(Boolean);
    return '<li>' + btn('jump', f.id, 'sf' + (S.viewed.has(f.id) ? ' done' : '') + (f.id === S.cur ? ' sel' : ''),
      '<span class="ord"><span>' + (idxOf(f.id) + 1) + '</span></span><span class="sfb"><span class="nm">' + esc(base(f.path)) + '</span><span class="dir">' + esc(dirOf(f.path)) + '</span>' + (facts.length ? '<span class="facts">' + facts.join(', ') + '</span>' : '') + '</span>',
      'side-' + f.id, f.id === S.cur ? 'aria-current="true"' : '') + '</li>';
  }).join('');
  return '<nav class="side" aria-label="Files in review order"><h2>Review route</h2><p class="ro">' + S.viewed.size + ' of ' + FILES.length + ' viewed</p>' +
    (ROUND ? btn('onlyround', '', 'tog' + (S.onlyRound ? ' on' : ''), '<i class="bx" aria-hidden="true"></i>Only changes from ' + esc(ROUND.label), 'onlyround', 'aria-pressed="' + S.onlyRound + '"') : '') +
    '<ol>' + files + '</ol></nav>';
}

/* ---------- the PR moving under an open review ---------- */
/* your review of the PR and whether it merged or closed, as GitHub has it */
const ghNote = () => S.gh && S.gh.label ? '<div class="live" role="note"><p><b>' + esc(S.gh.label) + '.</b></p></div>' : '';
function liveBar() {
  return ghNote() + changeBar();
}
function changeBar() {
  if (!LV || !LIVE || S.reviewUrl) return '';
  if (S.stale) return '<div class="live" role="alert"><p><b>This page is out of date.</b> The walkthrough was refreshed elsewhere, so nothing here is saved until you reload.</p>' + btn('reload', '', 'btn sm pri', 'Reload', 'reload') + '</div>';
  const out = CM.filter(c => c.outdated).length + S.own.filter(o => o.outdated).length;
  const m = noticeModel();
  let h = m && m.kind === 'changed' && !m.dot ? '<div class="banner"><p><b>This PR changed while you were reviewing:</b> ' + esc(m.short) + '. Refresh keeps your decisions, edits and comments.</p><div class="acts">' +
    btn('refresh', '', 'btn inv', S.busy === 'refresh' ? 'Refreshing...' : 'Refresh the diff', 'brefresh', S.busy ? 'disabled' : '') + btn('dismissnote', '', 'txt', 'Dismiss', 'bdis') + '</div></div>' : '';
  if (LV.head !== LV.written) h += '<div class="live" role="note"><p>The summary, file notes and findings were written at <code>' + esc(LV.written) + '</code>. The PR is now at <code>' + esc(LV.head) + '</code>' +
    (LV.behind ? ', ' + LV.behind + ' commit' + (LV.behind === 1 ? '' : 's') + ' later' : '') + '. Lines changed since then are marked' + (out ? '; ' + out + ' draft' + (out === 1 ? ' is' : 's are') + ' outdated' : '') + '.</p></div>';
  return h;
}
/* The "PR moved" notice is an edge tab pinned in the page's right margin, so it never shifts the layout or covers a control. It does not go
   away on its own and never reloads the page: more changes update it in place, and only Dismiss or Refresh remove it. After a refresh the tab
   says so. It retracts by itself when nothing needs you, and stays as "N outdated" until you click it to jump to the first outdated draft. */
function noticeModel() {
  if (!LV || !LIVE || S.reviewUrl || S.stale) return null;
  const u = S.upd;
  if (S.liveErr) return {kind: 'err', short: S.liveErr};
  if (u && u.changed) {
    const bits = [u.moved ? (u.behind === null ? 'new commits (history was rewritten)' : u.behind + ' new commit' + (u.behind === 1 ? '' : 's')) : '', u.body ? 'description edited' : '', u.comments ? u.comments + ' new comment' + (u.comments === 1 ? '' : 's') : ''].filter(Boolean);
    return {kind: 'changed', short: bits.join(', '), count: (u.behind || 0) + (u.comments || 0) + (u.body ? 1 : 0), dot: S.dot};
  }
  return S.refreshed ? {kind: 'refreshed', r: S.refreshed} : null;
}
const refreshedText = r => 'Refreshed to ' + r.sha + (r.outdated ? '. ' + r.outdated + ' draft' + (r.outdated === 1 ? ' is' : 's are') + ' outdated' : '');
function noticeHtml(m) {
  if (m.kind === 'refreshed') {
    const r = m.r;
    return r.outdated ? btn('rjump', '', 'nE-tab warn', '✓ Refreshed &middot; ' + r.outdated + ' outdated', 'rjump')
      : '<div class="nE-tab ok' + (S.rStage === 'retract' ? ' out' : '') + '"><i class="dot ok"></i> Refreshed to ' + esc(r.sha) + '</div>';
  }
  /* Dismiss folds the tab into a dot that stays until a refresh; the dot counts changes and a click reopens the card. It never reloads the page. */
  if (m.kind === 'changed' && m.dot) return btn('pill', '', 'nE-dot p' + (S.pulse % 2), String(m.count > 9 ? '9+' : m.count || '\u2022'), 'pill',
    'aria-label="PR changed on GitHub, ' + m.count + ' change' + (m.count === 1 ? '' : 's') + '. Open to refresh or dismiss." title="PR changed: ' + esc(m.short) + '"');
  const card = S.pillOpen ? '<div class="nE-card">' + (m.kind === 'err' ? '<p class="perr">' + esc(m.short) + '</p>'
    : '<p><b>The PR changed on GitHub:</b> ' + esc(m.short) + '.</p><p class="ro">Refresh keeps your drafts and comments; one whose line changed is marked outdated, never deleted.</p>') +
    '<div class="acts">' + (m.kind === 'changed' ? btn('refresh', '', 'btn sm pri', S.busy === 'refresh' ? 'Refreshing...' : 'Refresh', 'refresh', S.busy ? 'disabled' : '') : '') +
    btn('dismissnote', '', 'btn sm', 'Dismiss', 'tdis') + '</div></div>' : '';
  return card + btn('pill', '', 'nE-tab', '<i class="dot"></i> ' + (m.kind === 'err' ? 'Refresh failed' : 'PR changed' + (m.count ? ' &middot; ' + m.count : '')), 'pill', 'aria-expanded="' + !!S.pillOpen + '"');
}
let toastShown = '', said = '', barShown = '';
/* the edge tab repeats the banner, so it only shows while the banner is scrolled out of view */
function tabSide() {
  const b = document.querySelector('#livebar .banner'), t = document.getElementById('livetoast');
  if (t && t.classList) t.classList.toggle('dup', !!b && b.getBoundingClientRect().bottom > 0);
}
function paintLive() {
  const el = document.getElementById('livebar'), bar = liveBar();
  if (el && bar !== barShown) {  // keep what you are reading in place when the banner comes or goes above it
    const was = el.offsetHeight || 0, fk = el.contains && el.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    barShown = bar; el.innerHTML = bar;
    if (window.scrollY > was) window.scrollBy(0, (el.offsetHeight || 0) - was);
    if (fk) { const n = el.querySelector('[data-fk="' + fk + '"]'); if (n) n.focus({preventScroll: true}); }
  }
  tabSide();
  const m = noticeModel(), t = document.getElementById('livetoast'), h = m ? noticeHtml(m) : '';
  if (t && h !== toastShown) {
    const had = t.contains && document.activeElement && t.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    toastShown = h; t.innerHTML = h; t.hidden = !h;
    if (had) { const n = t.querySelector('[data-fk="' + had + '"]'); if (n) n.focus({preventScroll: true}); }  // a repaint must not drop keyboard focus
  }
  const say = !m ? '' : m.kind === 'refreshed' ? refreshedText(m.r) : m.kind === 'err' ? m.short : (m.dot ? 'PR changed again: ' : 'PR changed on GitHub: ') + m.short + (m.dot ? '. The dot is still in the margin.' : '. Open the PR changed tab to refresh.');
  if (say !== said) { said = say; document.getElementById('status').textContent = say; }
  document.title = (m && m.kind === 'changed' ? '● ' : m && m.kind === 'refreshed' ? '✓ ' : '') + D.title + (D.ref ? ' (' + D.ref + ')' : '') + ' - walkthrough';
}
(function () {  // after a refresh: say so, then retract unless a draft went outdated
  let at = ''; try { at = sessionStorage.getItem('wt-refreshed') || ''; sessionStorage.removeItem('wt-refreshed'); } catch (e) {}
  if (!at || !LV) return;
  S.refreshed = {sha: LV.head, outdated: CM.filter(c => c.outdated).length + S.own.filter(o => o.outdated).length};
  if (!S.refreshed.outdated) setTimeout(() => { S.rStage = 'retract'; paintLive(); setTimeout(() => { S.refreshed = null; S.rStage = ''; paintLive(); }, 450); }, 6000);
})();
/* A refresh reloads the page, so carry the reading position across it: the file or panel at the top of the window and how far into it
   you were, plus what you had open. A bare pixel offset would land on different content once the description or a file toggles. */
function viewSnap() {
  const el = [...document.querySelectorAll('section.file, #sec-brief, #sec-focus, #sec-skim, #sec-review')].find(e => e.getBoundingClientRect().bottom > 40);
  return {at: el ? {id: el.id, off: Math.round(-el.getBoundingClientRect().top)} : null, stage: S.stage, cur: S.cur, collapsed: [...S.collapsed], desc: S.desc, onlyRound: S.onlyRound, thOpen: S.thOpen, cmc: S.cmc};
}
let restoreAt = null;
(function restoreView() {
  let v = null; try { v = JSON.parse(sessionStorage.getItem('wt-view') || 'null'); sessionStorage.removeItem('wt-view'); } catch (e) {}
  if (!v) return;
  if (byId[v.cur]) S.cur = v.cur;
  if (STAGES.some(x => x[0] === v.stage)) S.stage = v.stage;
  S.collapsed = new Set(v.collapsed.filter(id => byId[id])); S.desc = !!v.desc && !!D.pr_body; S.onlyRound = !!v.onlyRound && !!ROUND;
  S.thOpen = v.thOpen || {}; S.cmc = v.cmc || {}; restoreAt = v.at;
})();
async function doRefresh() {
  if (S.busy) return;
  S.busy = 'refresh'; S.liveErr = ''; render();
  try { await flushState(); await call('refresh', {}); try { sessionStorage.setItem('wt-refreshed', '1'); sessionStorage.setItem('wt-view', JSON.stringify(viewSnap())); } catch (e) {} location.reload(); return; }
  catch (e) { S.liveErr = e.message; S.pillOpen = true; }
  S.busy = ''; render();
}
async function poll() {
  if (!LV || !LIVE || S.busy || S.reviewUrl || S.stale || document.hidden) return;
  try {
    const j = await call('status', {});
    if (j.gen !== S.gen) { S.stale = true; return paintLive(); }
    if (JSON.stringify(j) !== S.updSig) { if (S.dot && j.changed) S.pulse++; S.updSig = JSON.stringify(j); S.upd = j; S.gh = j.gh || S.gh; if (!j.changed) S.dot = false; paintLive(); }
  } catch (e) {}
}

function lineCode(f, line) {
  for (const h of f.diff || []) { const x = h.rows.find(q => q[0] !== '-' && q[3] === line); if (x) return x[1].trim(); }
  return '';
}
function focusView() {
  if (!FOCUS.length) return '';
  return '<section id="sec-focus" aria-labelledby="h-focus"><h2 id="h-focus">Where to spend your time</h2><ol class="card focus">' +
    FOCUS.map((x, i) => {
      const f = byId[x.file], code = x.outdated ? '' : lineCode(f, x.line);
      return '<li class="fi"><div class="fx"><h3>' + esc(x.title) + '</h3><p>' + inline(x.why) + '</p></div><div class="fc"><span class="ref">' + esc(base(f.path)) + (x.outdated ? '' : ':' + x.line) + '</span>' +
        (x.outdated ? '<p class="ro">Outdated: that line changed.</p>' : code ? '<code class="snip">' + hl(code, langOf(f.path), {}) + '</code>' : '') + '</div>' +
        btn('jump', x.file + (x.outdated ? '' : ':' + x.line), 'btn', 'Open', 'focus-' + i, 'aria-label="Open ' + esc(base(f.path)) + (x.outdated ? '' : ' line ' + x.line) + '"') + '</li>';
    }).join('') + '</ol></section>';
}
const asked = x => S.own.find(o => o.ask === x.question);
function judgeView() {
  const sevs = SEV.map(s => [s, CM.filter(c => c.sev === s && !c.outdated).length]).filter(x => x[1]), top = BYSEV.find(c => !c.outdated), n = sevs.reduce((a, x) => a + x[1], 0);
  return '<section id="sec-focus" aria-labelledby="h-focus"><h2 id="h-focus">Needs your judgment</h2><p class="mute">' + (JUDGE.length ? 'The code can\'t answer these. What Claude could check itself is in its drafts.' : 'Nothing here. Claude found no open question about intent, rollout or risk that the code leaves to you.') + '</p>' +
    (JUDGE.length ? '<ol class="card judge">' + JUDGE.map((x, i) => {
      const f = byId[x.file], at = esc(base(f.path)) + (x.outdated ? '' : ':' + x.line), mine = asked(x);
      return '<li class="ji"><div class="jq"><h3>' + inline(x.question) + '</h3><p>' + inline(x.risk) + '</p>' + (x.outdated ? '<p class="ro">The line this was about changed since.</p>' : '') +
        '<div class="acts">' + btn('jump', x.file + (x.outdated ? '' : ':' + x.line), 'btn', 'Open <span class="mono">' + at + '</span>', 'judge-' + i, 'title="' + esc(f.path) + '"') +
        (mine ? btn('jumpown', mine.key, 'txt', 'Go to your question', 'ask-' + i) : S.reviewUrl || f.gone ? '' : btn('ask', String(i), 'txt', LOCAL ? 'Ask Claude' : 'Ask the author', 'ask-' + i)) + '</div></div>' +
        '<dl><div><dt>Claude checked</dt><dd>' + inline(x.checked) + '</dd></div><div><dt class="you">Only you can tell</dt><dd>' + inline(x.open) + '</dd></div></dl></li>';
    }).join('') + '</ol>' : '') +
    '<div class="card found"><p>' + (n ? '<b>Claude drafted ' + plural(n, 'comment') + ':</b> ' + sevs.map(([s, k]) => '<span class="sev ' + s + '">' + (['important', 'optional'].includes(s) ? k + ' ' + s : plural(k, s)) + '</span>').join(', ') : 'Claude has no comments on this change.') + '</p>' +
    (top ? btn('gocm', top.key, 'txt', 'Go to the first ' + (top.sev === 'important' ? 'important ' : '') + 'one', 'found') : '') + '</div></section>';
}
/* comments on the PR that sit on no line */
function talkView() {
  const C = D.conversation || [];
  if (!C.length) return '';
  return '<section id="sec-talk" aria-labelledby="h-talk"><h2 id="h-talk">Conversation</h2>' + C.map(c => {
    const id = 'c-' + c.id, open = S.thOpen[id], long = c.body.length > 700;
    return '<div class="th conv"><div class="thh"><span><b>' + esc(c.author) + '</b> ' + esc(c.at) + '</span><span class="chr">' + (isUrl(c.url) ? '<a href="' + esc(c.url) + '" target="_blank" rel="noopener">Open on GitHub</a>' : '') + '</span></div>' +
      '<div class="thl' + (long && !open ? ' clamp' : '') + '"><div class="thc"><span class="av" aria-hidden="true">' + esc(c.author.slice(0, 1).toUpperCase()) + '</span><div class="thb md">' + md(c.body) + '</div></div></div>' +
      (long ? btn('thopen', id, 'txt', open ? 'Show less' : 'Show the whole comment', 'tho-' + id) : '') + '</div>';
  }).join('') + '</section>';
}
function skimView() {
  if (!SKIM.length) return '';
  const n = ROUTINE.size, left = FILES.length - n;
  return '<section id="sec-skim" aria-labelledby="h-skim"><h2 id="h-skim">Safe to skim</h2><p class="mute">' + n + ' of the ' + plural(FILES.length, 'file') + (n === 1 ? ' is' : ' are') + ' routine, with no drafts or threads. That leaves ' + left + ' to read.</p><ul class="card skim">' +
    SKIM.map((g, i) => {
      const done = g.files.every(f => S.viewed.has(f.id)), open = !!S.sk[i];
      return '<li class="si' + (done ? ' seen' : '') + '"><div class="sx"><h3>' + inline(g.title) + ' <span class="mute">' + plural(g.files.length, 'file') + '</span></h3><p>' + inline(g.why) + '</p></div><div class="acts">' +
        btn('skimshow', String(i), 'txt', (open ? 'Hide' : 'Show') + ' files', 'sks-' + i, 'aria-expanded="' + open + '"') + btn('skimview', String(i), 'btn', done ? 'Viewed' : 'Mark viewed', 'skv-' + i, 'aria-pressed="' + done + '"') + '</div>' +
        (open ? '<ul class="sl">' + g.files.map(f => '<li>' + btn('jump', f.id, 'ref lnk', esc(f.path), 'skf-' + f.id) + ' ' + stat(f) + '</li>').join('') + '</ul>' : '') + '</li>';
    }).join('') + '</ul></section>';
}
function briefView() {
  const long = (D.pr_body || '').length > 900;
  return '<main class="page" id="sec-brief"><section class="hero"><h1>' + esc(D.title) + '</h1>' +
    '<p class="ro">' + esc(D.source) + ' &middot; ' + plural(FILES.length, 'file') + ', ' + plural(T.add, 'line') + ' added, ' + T.del + ' removed</p>' +
    (ROUND && ROUND.note ? '<p><b>' + esc(ROUND.label) + '</b>: ' + esc(ROUND.note) + '</p>' : '') +
    (D.pr_body ? '<h2 class="dh">PR description</h2><div class="md bdesc' + (long && !S.descAll ? ' clamp' : '') + '">' + md(D.pr_body) + '</div>' + (long ? btn('descall', '', 'txt', S.descAll ? 'Show less' : 'Show the whole description', 'descall') : '') : '') + '</section>' +
    (JUDGE ? judgeView() : focusView()) + skimView() + orphanView() + talkView() + '</main>';
}

const consequence = () => !LOCAL ? '' : S.event === 'QUESTIONS' ? 'Claude answers in the next round and changes no code.'
  : S.event === 'FIX' ? 'Claude applies your approved comments and opens the next round, reviewing only what changed.'
  : 'Claude commits, pushes and opens a ' + (S.ready ? 'ready-for-review' : 'draft') + ' PR.';

/* one draft or comment on the send page: Claude's (c) or yours (o) */
function sendRow(x, mine) {
  const st = mine ? ownState(x) : stateOf(x), body = mine ? x.body : txt(x), ref = mine ? ownRef(x) : x.ref, short = base(ref), done = !!S.reviewUrl;
  const acts = done || st === 'posted' ? (S.posted[x.key] ? postedLink(S.posted[x.key]) : '') : st === 'outdated' ? '' : mine
    ? (st === 'approved' ? btn('ownunapprove', x.key, 'txt', 'Remove', 's-oappr-' + x.key) : btn('ownapprove', x.key, 'btn pri', 'Add to review', 's-oappr-' + x.key) + btn('owndel', x.key, 'btn', 'Delete', 's-odel-' + x.key))
    : st === 'draft' ? btn('approve', x.key, 'btn pri', 'Add to review', 's-appr-' + x.key) + btn('dismiss', x.key, 'btn', 'Skip', 's-dis-' + x.key)
    : btn(st === 'approved' ? 'unapprove' : 'restore', x.key, 'txt', st === 'approved' ? 'Remove' : 'Restore', 's-appr-' + x.key);
  return '<li class="card sr-row st-' + st + '"><div class="sb"><h3>' + (mine ? 'Your ' + (x.kind === 'reply' ? 'reply' : x.kind === 'file' ? 'comment on the whole file' : 'comment') : esc(x.title)) + '</h3><p>' + (mine ? '' : sevChip(x.sev) + ' ' + replyChip(x)) +
    btn(st === 'outdated' ? 'jump' : 'gocm', st === 'outdated' ? x.fid : x.key, 'ref lnk', esc(short), 'all-' + x.key, 'title="' + esc(ref) + '"') + '</p>' +
    (st === 'dismissed' ? '' : '<div class="md">' + (body.trim() ? md(body) : '<p class="mute">Empty, so it is not sent.</p>') + '</div>') + '</div><div class="acts">' + acts + '</div></li>';
}
function sendView() {
  const n = totalPending(), done = !!S.reviewUrl, und = countOf('draft'), nr = Object.keys(S.res).filter(k => S.res[k]).length;
  const canSubmit = LIVE && !done && S.busy !== 'review' && (n || S.event === 'APPROVE' || S.review.trim());
  const pick = (cs, os) => BYSEV.filter(c => cs.includes(stateOf(c))).map(c => sendRow(c)).concat(S.own.filter(o => os.includes(ownState(o))).map(o => sendRow(o, true)));
  const buckets = [['Still to decide', pick(['draft'], ['draft'])], [LOCAL ? 'Going to Claude' : 'In your review', pick(['approved'], ['approved'])], [STN.posted, pick(['posted'], ['posted'])], ['Skipped', pick(['dismissed'], [])], ['Outdated, not sent', pick(['outdated'], ['outdated'])]];
  const verb = LOCAL ? {QUESTIONS: 'Ask Claude', FIX: 'Send fixes to Claude', APPROVE: 'Approve changes'} : {COMMENT: 'Submit review', APPROVE: 'Approve', REQUEST_CHANGES: 'Request changes'};
  const hint = LOCAL ? {QUESTIONS: 'Claude answers in the next round and changes no code', FIX: 'Claude applies your comments and opens the next round', APPROVE: 'Claude commits, pushes and opens a ' + (S.ready ? 'ready-for-review' : 'draft') + ' PR'} : {COMMENT: 'No approval either way', APPROVE: 'Ready to merge', REQUEST_CHANGES: 'Needs work first'};
  return '<main class="page send" id="sec-review"><section class="out"><div><h1>' + (done ? (LOCAL ? 'Sent to Claude' : D.post && D.post.dry ? 'Dry run complete' : 'Review posted') : n ? plural(n, 'comment') + ' ready to send' : 'No comments to send yet') + '</h1><p class="mute">' +
    (done ? '' : und ? plural(und, 'draft') + ' still undecided. Undecided drafts are not sent.' : CM.length ? 'Every draft is decided.' : 'Select line numbers in the diff to write your own.') + (nr && !done ? ' ' + plural(nr, 'thread') + ' will be resolved.' : '') + '</p></div>' +
    buckets.filter(b => b[1].length).map(b => '<div class="bk"><h2>' + b[0] + '</h2><ol>' + b[1].join('') + '</ol></div>').join('') + '</section>' +
    '<section class="card verdictp" aria-label="Verdict"><label class="rbody"><span>' + (LOCAL ? 'Note for Claude (optional)' : 'Review summary (optional)') + '</span><textarea class="draft rb" data-edit="__review" rows="5"' + (done ? ' readonly' : '') + '>' + esc(S.review) + '</textarea></label>' +
    '<div class="verdict" role="radiogroup" aria-label="Your verdict"><h2>Your verdict</h2>' + EVENTS.map(([v, l]) => btn('event', v, 'vd' + (S.event === v ? ' on' : ''), '<i class="rd" aria-hidden="true"></i><span><b>' + l + '</b><span class="mute">' + hint[v] + '</span></span>', 'ev-' + v, 'role="radio" aria-checked="' + (S.event === v) + '"' + (done ? ' disabled' : ''))).join('') +
    (LOCAL && S.event === 'APPROVE' ? btn('ready', '', 'tog' + (S.ready ? ' on' : ''), '<i class="bx" aria-hidden="true"></i>Open the PR as ready for review', 'ready', 'aria-pressed="' + S.ready + '"' + (done ? ' disabled' : '')) : '') + '</div>' +
    '<div class="sendacts">' + (LIVE ? btn('submit', '', 'btn pri big', S.busy === 'review' ? 'Sending...' : done ? 'Sent' : verb[S.event] + (n ? ' with ' + plural(n, 'comment') : ''), 'submit', canSubmit ? '' : 'disabled') : '') +
    (S.reviewUrl ? '<p class="pok">' + (/^https/.test(S.reviewUrl) ? '<a href="' + esc(S.reviewUrl) + '" target="_blank" rel="noopener">Review posted, open on GitHub</a>' : LOCAL ? 'Sent to Claude. This page has stopped; Claude takes it from here.' : 'Review posted (' + esc(S.reviewUrl) + ')') + '</p>'
      : S.reviewErr ? '<p class="perr">Failed: ' + esc(S.reviewErr) + '</p>'
      : '<p class="ro">' + (LIVE ? (D.post.dry ? 'Dry run: nothing reaches GitHub. ' : '') + (LOCAL ? 'Only the comments in your review are sent.' : 'Only the comments in your review are posted, in one review.') : 'Static page: copy the comments, or open it through serve.py to send them.') + '</p>') +
    (S.reviewWarn ? '<p class="perr">' + esc(S.reviewWarn) + '</p>' : '') +
    btn('copyall', '', 'txt', S.copied === 'all' ? 'Copied' : 'Copy review as text', 'copyall') + '</div></section></main>';
}

function note(f) {
  const deps = (f.deps || []).map(x => btn('jump', x, 'txt sm mono', esc(base(byId[x].path)), 'dep-' + f.id + '-' + x)).join('');
  return '<div class="note"><p class="lead">' + inline(f.what) + '</p><p class="why">' + inline(f.why) + '</p>' +
    ((f.added || []).length ? '<ul class="ad">' + list(f.added) + '</ul>' : '') +
    ((f.lost || []).length ? '<ul class="lo">' + list(f.lost.map(x => 'lost versus ' + BASE + ': ' + x)) + '</ul>' : '') +
    ((f.checks || []).length ? '<ul class="ck" aria-label="Checked by Claude">' + list(f.checks) + '</ul>' : '') +
    (deps ? '<p class="bl">Builds on ' + deps + '</p>' : '') + (S.reviewUrl || f !== shownFiles()[0] ? '' : '<p class="ro">Select line numbers (click, drag, or click then shift-click) to write your own comment.</p>') + '</div>';
}

/* the body shared by every draft: rendered text, or a text box while you edit it. New comments of yours open in the text box. */
function editor(key, editKey, text, locked, label) {
  if (S.ed[key] && !locked) return '<textarea class="draft" data-edit="' + editKey + '" rows="' + rowsFor(text) + '" aria-label="' + esc(label) + ', Markdown">' + esc(text) + '</textarea>';
  return '<div class="md cbody">' + (text.trim() ? md(text) : '<p class="mute">Empty, so it is not sent.</p>') + '</div>';
}
const editBtn = (key, cls) => btn('edit', key, cls || 'txt', S.ed[key] ? 'Done' : 'Edit', 'edit-' + key);
const postedLink = u => '<span class="pok">' + (/^https/.test(u) ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">Posted, open on GitHub</a>' : (LOCAL ? 'Sent to Claude' : 'Posted (' + esc(u) + ')')) + '</span>';

const chev = (key, label) => btn('cmc', key, 'chev', S.cmc[key] ? '&#9656;' : '&#9662;', 'cmc-' + key, 'aria-label="' + (S.cmc[key] ? 'Expand ' : 'Compress ') + label + '" aria-expanded="' + !S.cmc[key] + '"');
function cmBox(c) {
  const st = stateOf(c), posted = S.posted[c.key], fl = S.flash === 'cm-' + c.key ? ' flash' : '', done = !!S.reviewUrl;
  return '<div class="cm ' + c.sev + ' ' + st + fl + (S.cmc[c.key] ? ' cmc' : '') + '" id="cm-' + c.key + '" role="group" aria-label="Draft comment ' + c.n + ' on ' + esc(c.ref) + '">' +
    '<div class="ch">' + sevChip(c.sev) + replyChip(c) + '<span>Drafted by Claude</span>' + (st === 'draft' ? '' : '<span class="stc ' + st + '">' + STN[st] + '</span>') + '<span class="chr">' + cardNav(c.key) + chev(c.key, 'draft comment') + '</span></div>' +
    '<h3 class="ct">' + esc(c.title) + '</h3>' + editor(c.key, c.key, txt(c), !!posted || done, 'Draft comment ' + c.n) +
    '<div class="acts">' + (posted ? postedLink(posted) : done ? ''
      : (st === 'draft' ? btn('approve', c.key, 'btn pri', 'Add to review', 'appr-' + c.key) + btn('dismiss', c.key, 'btn', 'Skip', 'dis-' + c.key)
        : btn(st === 'approved' ? 'unapprove' : 'restore', c.key, 'btn', st === 'approved' ? 'Remove from review' : 'Restore draft', 'appr-' + c.key)) + editBtn(c.key)) + '</div></div>';
}

function ownBox(o) {
  const st = ownState(o), posted = S.posted[o.key], fl = S.flash === 'cm-' + o.key ? ' flash' : '', done = !!S.reviewUrl;
  return '<div class="cm own ' + st + fl + (S.cmc[o.key] ? ' cmc' : '') + '" id="cm-' + o.key + '" role="group" aria-label="Your comment, ' + esc(ownLabel(o)) + '">' +
    '<div class="ch"><b>You</b><span>' + esc(ownLabel(o)) + '</span><span class="stc ' + st + '">' + (st === 'draft' ? 'Not in review' : STN[st]) + '</span><span class="chr">' + cardNav(o.key) + chev(o.key, 'your comment') + '</span></div>' +
    editor(o.key, 'own:' + o.key, o.body, !!posted || done, 'Your comment') +
    '<div class="acts">' + (posted ? postedLink(posted) : done ? ''
      : editBtn(o.key, S.ed[o.key] ? 'btn pri' : 'btn') + (st === 'approved' ? btn('ownunapprove', o.key, 'txt', 'Keep out of review', 'oappr-' + o.key) : btn('ownapprove', o.key, 'txt', 'Add to review', 'oappr-' + o.key)) +
        btn('owndel', o.key, 'txt', 'Delete', 'odel-' + o.key)) + '</div></div>';
}

function thBox(t, loose) {
  const who = [...new Set(t.comments.map(c => c.author))].join(', '), open = S.thOpen[t.id], long = t.comments.reduce((n, c) => n + c.body.length, 0) > 700;
  const replies = S.own.filter(o => o.kind === 'reply' && String(o.thread) === String(t.id)), resolved = t.resolved || S.res[t.id], canRes = t.mine && t.node && !t.resolved && D.post && D.post.repo && !LOCAL && !S.reviewUrl;
  const agrees = CM.filter(c => !c.outdated && threadOf(c) === t);
  const say = !resolved ? '' : t.resolved || S.reviewUrl ? 'Resolved' : 'Will resolve on submit';
  return '<div class="th' + (S.cmc['th-' + t.id] ? ' cmc' : '') + '" id="th-' + esc(t.id) + '" role="group" aria-label="Existing thread by ' + esc(who) + '"><div class="thh"><span>' + (LOCAL ? 'Earlier round' : 'Existing thread') + ', ' + plural(t.comments.length, 'comment') + '</span>' +
    (loose ? '<span class="chip">' + (t.line == null ? 'outdated, was line ' + esc(t.original_line) : 'line ' + esc(t.line) + ', outside the diff') + '</span>' : '') + (say ? '<span class="chip res-chip">' + say + '</span>' : '') +
    '<span class="chr">' + (t.url ? '<a href="' + esc(t.url) + '" target="_blank" rel="noopener">Open on GitHub</a>' : '') + chev('th-' + t.id, 'thread') + '</span></div>' +
    '<div class="thl' + (long && !open ? ' clamp' : '') + '">' + t.comments.map(c => '<div class="thc"><span class="av" aria-hidden="true">' + esc(String(c.author || '?').slice(0, 1).toUpperCase()) + '</span><div><div class="tha"><b>' + esc(c.author) + '</b> <span class="mute">' + esc(c.at || '') + '</span></div><div class="thb md">' + md(c.body) + '</div></div></div>').join('') + '</div>' +
    (long ? btn('thopen', t.id, 'txt', open ? 'Show less' : 'Show the whole thread', 'tho-' + t.id) : '') +
    agrees.map(cmBox).join('') + replies.map(ownBox).join('') +
    (t.id != null && !S.reviewUrl && (!replies.length || canRes) ? '<div class="acts">' + (replies.length ? '' : btn('reply', t.id, 'btn', 'Reply', 'rep-' + t.id)) + (canRes ? btn('resolve', t.id, 'btn', S.res[t.id] ? 'Undo resolve' : 'Resolve', 'res-' + t.id) : '') + '</div>' : '') + '</div>';
}

/* ---------- diff with expandable context ---------- */
function hunkSpan(h) {
  const m = h.h.match(/-(\d+)(?:,\d+)? \+(\d+)/), os = m ? +m[1] : 1, ns = m ? +m[2] : 1;
  let oe = os - 1, ne = ns - 1;
  h.rows.forEach(r => { if (r[2] !== '') oe = r[2]; if (r[3] !== '') ne = r[3]; });
  return {os, ns, oe, ne};
}
const isNewOrGone = f => (f.diff || []).every(h => h.rows.every(r => r[0] === '+')) || (f.diff || []).every(h => h.rows.every(r => r[0] === '-'));
/* hidden unchanged lines before hunk 0, between hunks, and after the last hunk, in new-file numbering */
function gaps(f) {
  const H = f.diff || [], sp = H.map(hunkSpan), lines = S.ft[f.id] && S.ft[f.id].lines, out = [];
  if (!H.length) return out;  // a file the PR no longer changes has no hunks to place context around
  for (let g = 0; g <= H.length; g++) {
    const a = g === 0 ? 1 : sp[g - 1].ne + 1, b = g < H.length ? sp[g].ns - 1 : (lines ? lines.length : Infinity);
    const off = g < H.length ? sp[g].os - sp[g].ns : sp[g - 1].oe - sp[g - 1].ne;
    out.push({a, b, off});
  }
  return out;
}
function ctxRow(f, n, off) {
  const code = (S.ft[f.id].lines[n - 1] || '');
  return '<div class="dr ctx"><span class="ln" aria-hidden="true">' + (n + off) + '</span><span class="ln" aria-hidden="true">' + n + '</span><span class="sg" aria-hidden="true"></span><span class="cd">' + hl(code, langOf(f.path), {}) + '</span></div>';
}
const unchanged = (a, b) => a === b ? 'Line ' + a + ' is unchanged' : 'Lines ' + a + '-' + b + ' are unchanged';
function gapView(f, g, G) {
  if (!LIVE || isNewOrGone(f) || S.onlyRound || G.b < G.a) return '';
  const e = (S.exp[f.id] || {})[g] || {top: 0, bot: 0}, size = G.b - G.a + 1, H = (f.diff || []).length;
  let rows = '';
  if (e.top + e.bot >= size) { for (let n = G.a; n <= G.b; n++) rows += ctxRow(f, n, G.off); return rows; }
  for (let n = G.a; n < G.a + e.top; n++) rows += ctxRow(f, n, G.off);
  const left = isFinite(size) ? size - e.top - e.bot : null, id = f.id + '|' + g;
  const from = G.a + e.top, to = isFinite(G.b) ? G.b - e.bot : null, more = left == null || left > 20;
  const bar = '<div class="gap">' + (more && g < H ? btn('expand', id + '|bot', 'txt sm', '<i aria-hidden="true">&#8593;</i> Show 20 above', 'gu-' + id, 'aria-label="Show 20 unchanged lines above line ' + (to + 1) + '"') : '') +
    (more && g > 0 ? btn('expand', id + '|top', 'txt sm', '<i aria-hidden="true">&#8595;</i> Show 20 below', 'gt-' + id, 'aria-label="Show 20 unchanged lines below line ' + (from - 1) + '"') : '') +
    btn('expand', id + '|all', 'txt sm', left == null ? 'Show the rest of the file' : 'Show ' + (left > 1 ? 'all ' + left : 'the hidden line'), 'ga-' + id) + (left == null ? '' : '<span class="mute">' + unchanged(from, to) + '</span>') +
    (S.err['file-' + f.id] ? '<span class="perr">' + esc(S.err['file-' + f.id]) + '</span>' : '') + '</div>';
  let tail = '';
  if (isFinite(G.b)) for (let n = G.b - e.bot + 1; n <= G.b; n++) tail += ctxRow(f, n, G.off);
  return rows + bar + tail;
}

const outBox = c => '<div class="cm min ' + c.sev + '" id="cm-' + c.key + '" role="group" aria-label="Outdated draft ' + c.n + '"><div class="ch">' + sevChip(c.sev) + '<span>Drafted by Claude</span><span class="stc outdated">Outdated</span></div><h3 class="ct">' + esc(c.title) + '</h3>' +
  '<p class="ro">Was on line ' + c.was + '. Its text and your edits are kept.</p><div class="md">' + md(txt(c)) + '</div></div>';
const outOwn = o => '<div class="cm own min" id="cm-' + o.key + '" role="group" aria-label="Your outdated comment"><div class="ch"><b>You</b><span>' + esc(ownLabel(o)) + '</span><span class="stc outdated">Outdated</span></div>' +
  '<p class="ro">Your text is kept.</p><div class="md">' + md(o.body || '(empty)') + '</div>' + (S.reviewUrl ? '' : btn('owndel', o.key, 'btn', 'Delete', 'odel-' + o.key)) + '</div>';

/* a hunk's highlighted lines; they never change, so they are worked out once */
const HL = new WeakMap();
function hlHunk(h, L) {
  if (!HL.has(h)) { const so = {}, sn = {}; HL.set(h, h.rows.map(r => hlRow(r[1], r[0], L, so, sn))); }  // open block comment / string on the old and new side
  return HL.get(h);
}
function hlRow(code, t, L, so, sn) {
  if (t === '-') return hl(code, L, so);
  const out = hl(code, L, sn);
  if (t === ' ') { so.end = sn.end; so.cls = sn.cls; }
  return out;
}

/* Every action redraws the review stage, so a file with nobody's comments on it reuses its diff until something it shows changes. */
const DRAWN = {};
function diffView(f) {
  if (cmOf(f.id).length || thOf(f).length || S.own.some(o => o.fid === f.id)) return drawDiff(f);
  const key = JSON.stringify([S.onlyRound, S.exp[f.id], !!S.ft[f.id], S.err['file-' + f.id], S.flash.startsWith('L-' + f.id + '-') && S.flash]);
  if (!DRAWN[f.id] || DRAWN[f.id].key !== key) DRAWN[f.id] = {key, html: drawDiff(f)};
  return DRAWN[f.id].html;
}
function drawDiff(f) {
  const cms = cmOf(f.id), ths = thOf(f), placed = new Set(), G = gaps(f), H = f.diff || [];
  const own = S.own.filter(o => o.fid === f.id && !o.outdated), lost = lostOf(f.id), lostOwn = S.own.filter(o => o.fid === f.id && o.outdated);
  const at = (side, ln) => ln === '' ? [] : ths.filter(t => t.line === ln && (t.side === 'LEFT') === (side === 'LEFT'));
  const picked = (h, i) => own.some(o => o.kind === 'line' && o.h === h && i >= o.lo && i <= o.hi);
  let body = '';
  H.forEach((h, hi) => {
    if (S.onlyRound && !h.rows.some(r => r[4])) return;
    const gap = gapView(f, hi, G[hi]), hid = G[hi].b >= G[hi].a;  // without a server the hidden lines cannot be shown, only named
    body += gap || (hid && !isNewOrGone(f) ? '<div class="hh">' + unchanged(G[hi].a, G[hi].b) + '</div>' : '');
    const code = hlHunk(h, langOf(f.path));
    h.rows.forEach((r, i) => {
      const [t, , o, n, fresh] = r, here = n === '' || t === '-' ? [] : cms.filter(c => c.line === n && !threadOf(c));
      const th = (t === '-' ? at('LEFT', o) : at('RIGHT', n)).filter(x => !placed.has(x));
      th.forEach(x => placed.add(x));
      const mine = own.filter(x => x.kind === 'line' && x.h === hi && x.hi === i);
      body += '<div class="dr' + (t === '+' ? ' add' : t === '-' ? ' del' : '') + (fresh ? ' rnd' : '') + (here.length ? ' has' : '') + (th.length ? ' hasth' : '') + (picked(hi, i) ? ' mine' : '') +
        (n !== '' && S.flash === 'L-' + f.id + '-' + n ? ' flash' : '') + '" data-r="' + f.id + '|' + hi + '|' + i + '"' + (n !== '' ? ' id="L-' + f.id + '-' + n + '"' : '') + '>' +
        '<span class="ln" title="Select to comment" aria-hidden="true">' + o + '</span><span class="ln" title="Select to comment" aria-hidden="true">' + n + '</span><span class="sg" aria-hidden="true">' + (t === ' ' ? '' : t) + '</span><span class="cd">' + code[i] + '</span></div>' +
        (th.length || here.length || mine.length ? '<div class="talk">' + th.map(x => thBox(x)).join('') + here.map(cmBox).join('') + mine.map(ownBox).join('') + '</div>' : '');
    });
  });
  if (H.length && !S.onlyRound) body += gapView(f, H.length, G[H.length]);
  const loose = ths.filter(x => !placed.has(x)), files = own.filter(o => o.kind === 'file');
  return (files.length ? '<div class="fcm">' + files.map(ownBox).join('') + '</div>' : '') +
    (loose.length ? '<div class="loose"><p class="ro">' + loose.length + ' ' + (LOCAL ? 'earlier comment' : 'existing thread') + (loose.length === 1 ? '' : 's') + ' on this file not on a line shown below</p>' + loose.map(x => thBox(x, true)).join('') + '</div>' : '') +
    (lost.length + lostOwn.length ? '<div class="loose"><p class="ro">' + (lost.length + lostOwn.length) + ' outdated: the line ' + (lost.length + lostOwn.length === 1 ? 'it was' : 'they were') + ' about changed or is gone. Kept here, not posted.</p>' + lost.map(outBox).join('') + lostOwn.map(outOwn).join('') + '</div>' : '') +
    '<div class="diff" role="group" aria-label="Diff of ' + esc(f.path) + '">' + body + '</div>';
}

/* the file to open after this one: the next you have not viewed, then any you passed over */
function fileAfter(f) {
  const L = shownFiles(), i = L.indexOf(f);
  return L.slice(i + 1).concat(L.slice(0, Math.max(i, 0))).find(x => !S.viewed.has(x.id));
}
function fileView(f) {
  const col = S.collapsed.has(f.id), v = S.viewed.has(f.id), after = fileAfter(f);
  return '<section class="file" id="file-' + f.id + '" aria-label="' + esc(f.path) + '"><div class="fhd">' +
    btn('toggle', f.id, 'chev', col ? '&#9656;' : '&#9662;', 'tog-' + f.id, 'aria-label="' + (col ? 'Expand ' : 'Compress ') + esc(base(f.path)) + '" aria-expanded="' + !col + '"') + '<h2 class="path">' + esc(f.path) + ' ' + stat(f) + '</h2>' +
    (f.generated ? '<span class="chip">generated</span>' : '') + goneBadge(f) + roundBadge(f) + (S.reviewUrl ? '' : btn('ownfile', f.id, 'txt', 'Comment on file', 'of-' + f.id)) +
    btn('viewed', f.id, 'tog' + (v ? ' on' : ''), '<i class="bx" aria-hidden="true"></i>Viewed', 'viewed-' + f.id, 'aria-pressed="' + v + '"') + nextButton(f) + '</div>' + (col ? '' : note(f) + diffView(f) +
    '<div class="fend">' + (after ? btn('viewnext', f.id, 'btn', 'Mark viewed and open ' + esc(base(after.path)), 'viewnext-' + f.id) : btn('viewnext', f.id, 'btn', 'Mark viewed and choose your verdict', 'viewnext-' + f.id)) + '</div>') + '</section>';
}

function orphanView() {
  if (!ORPHANS.length) return '';
  return '<section id="sec-orphans" aria-label="Comments on files no longer changed"><h2>' + (LOCAL ? 'Earlier comments on files no longer changed' : 'Threads on files outside this diff') + '</h2>' +
    ORPHANS.map(t => '<p class="ref">' + esc(t.path) + '</p>' + thBox(t, true)).join('') + '</section>';
}

/* the review stage as [file id, html] pairs, so paint() can replace only the files that changed */
let painted = null;
function reviewFiles() {
  listed = draftList();
  try { return shownFiles().map(f => [f.id, fileView(f)]); } finally { listed = null; }
}
function view() {
  painted = S.stage === 'review' ? new Map(reviewFiles()) : null;
  return '<div id="head">' + header() + '</div><div id="livebar" aria-live="polite">' + (barShown = liveBar()) + '</div>' +
    (S.stage === 'brief' ? briefView() : S.stage === 'send' ? sendView() : '<main class="work">' + sidebar() + '<div class="files">' + [...painted.values()].join('') + '</div></main>');
}

/* ---------- actions ---------- */
function copyText(s) {
  const fb = () => { const ta = document.createElement('textarea'); ta.value = s; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove(); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(s).catch(fb); else fb();
}
const reviewText = () => S.review + '\n\n' + pending().map(c => '#' + c.n + ' [' + SEVN[c.sev] + '] ' + c.ref + (c.reply_to == null ? '' : ' (reply)') + ' - ' + c.title + '\n\n' + txt(c)).concat(
  ownPending().map(o => '[You] ' + ownRef(o) + ' - ' + ownLabel(o) + '\n\n' + o.body)).join('\n\n');
const ownByKey = k => S.own.find(o => o.key === k);
function addOwn(o) { o.key = 'u' + (++S.nid); o.body = ''; o.dec = 'approved'; S.own.push(o); S.focusKey = 'own:' + o.key; S.ed[o.key] = true; return o; }
async function loadFile(fid) {
  const j = await call('file', {path: byId[fid].path});
  S.ft[fid] = {lines: j.lines};
}
function expand(fid, g, dir) {
  const byGap = S.exp[fid] = S.exp[fid] || {}, e = byGap[g] = byGap[g] || {top: 0, bot: 0};
  if (dir === 'all') e.top = 1e9; else e[dir] += 20;
}

let scrollTo = null, focusNext = '';
/* where the current file starts; the first one keeps the page header in view */
const fileTop = () => { const f = shownFiles()[0]; return f && f.id !== S.cur ? 'file-' + S.cur : 'top'; };
function fixCur() { if (S.onlyRound && !inRound(byId[S.cur])) S.cur = (FILES.find(inRound) || START).id; }
/* marking a file viewed compresses it, unmarking expands it; you can still toggle it either way */
function setViewed(id, on) { S.viewed[on ? 'add' : 'delete'](id); S.collapsed[on ? 'add' : 'delete'](id); }
/* compressing a file from its stuck header would leave you somewhere further down, so go back to where the file starts */
function keepFile(id) {
  const el = S.stage === 'review' && S.collapsed.has(id) && document.getElementById('file-' + id);
  if (el && el.getBoundingClientRect && el.getBoundingClientRect().top < 0) { S.cur = id; scrollTo = 'file-' + id; }
}
function act(a, id) {
  if (a === 'jump') {
    const [fid, line, cm] = id.split(':');
    S.stage = 'review'; S.cur = fid; S.onlyRound = S.onlyRound && inRound(byId[fid]);
    if (line) S.collapsed.delete(fid);
    if (line) { const c = cm && CM.find(x => x.fid === fid && x.line === +line); S.flash = c ? 'cm-' + c.key : 'L-' + fid + '-' + line; scrollTo = S.flash; }
    else scrollTo = 'file-' + fid;
    S.status = 'Showing ' + base(byId[fid].path) + (line ? ' line ' + line : '');
  }
  else if (a === 'jumpown' || a === 'gocm') gotoDraft(id);
  else if (a === 'nextcm' || a === 'prevcm') { if (id) S.navKey = id; stepDraft(a === 'nextcm' ? 1 : -1); if (id) focusNext = a + '-' + S.navKey; }
  else if (a === 'nextopen') { const k = nextOpen(id || S.cur); if (k) gotoDraft(k); else { S.stage = 'send'; scrollTo = 'top'; } }
  else if (a === 'stage') { S.stage = id; scrollTo = id === 'review' ? fileTop() : 'top'; S.status = STAGES.find(x => x[0] === id)[1]; }
  else if (a === 'edit') { S.ed[id] = !S.ed[id]; if (S.ed[id]) S.focusKey = ownByKey(id) ? 'own:' + id : id; }
  else if (a === 'ask') {  // opens your own comment on that line with the question filled in, to edit or delete like any other
    const x = JUDGE[+id], f = byId[x.file]; let at = null;
    if (!x.outdated) (f.diff || []).forEach((h, hi) => { const i = h.rows.findIndex(r => r[0] !== '-' && r[3] === x.line); if (i >= 0) at = [hi, i]; });
    const o = addOwn(at ? {kind: 'line', fid: f.id, h: at[0], lo: at[1], hi: at[1], start: {side: 'RIGHT', line: x.line}, end: {side: 'RIGHT', line: x.line}} : {kind: 'file', fid: f.id});
    o.ask = x.question; o.body = x.question; gotoDraft(o.key); S.status = 'Question added to your review. Edit it here.';
  }
  else if (a === 'skimshow') { S.sk[id] = !S.sk[id]; }
  else if (a === 'skimview') {
    const g = SKIM[+id], done = g.files.every(f => S.viewed.has(f.id));
    g.files.forEach(f => setViewed(f.id, !done));
    S.status = plural(g.files.length, 'file') + (done ? ' not viewed, ' : ' viewed, ') + S.viewed.size + ' of ' + FILES.length;
  }
  else if (a === 'descall') { S.descAll = !S.descAll; }
  else if (a === 'toggle') { S.collapsed.has(id) ? S.collapsed.delete(id) : S.collapsed.add(id); keepFile(id); }
  else if (a === 'viewed') { setViewed(id, !S.viewed.has(id)); keepFile(id); S.status = base(byId[id].path) + (S.viewed.has(id) ? ' viewed, ' : ' not viewed, ') + S.viewed.size + ' of ' + FILES.length; }
  else if (a === 'viewnext') {
    setViewed(id, true);
    const n = fileAfter(byId[id]);
    if (n) { S.cur = n.id; scrollTo = 'file-' + n.id; S.status = 'Showing ' + base(n.path); } else { S.stage = 'send'; scrollTo = 'top'; }
  }
  else if (a === 'approve') { S.dec[id] = 'approved'; S.ed[id] = false; S.navKey = id; S.status = 'Added to review'; }
  else if (a === 'unapprove' || a === 'restore') { delete S.dec[id]; S.status = a === 'restore' ? 'Restored as draft' : 'Back to draft'; }
  else if (a === 'dismiss') { S.dec[id] = 'dismissed'; S.ed[id] = false; S.navKey = id; S.status = 'Skipped'; }
  else if (a === 'ownrange') {
    const [fid, h, x, y] = id.split('|'), hi = +h, lo = Math.min(+x, +y), up = Math.max(+x, +y), rows = byId[fid].diff[hi].rows;
    const o = addOwn({kind: 'line', fid, h: hi, lo, hi: up, start: sideOf(rows[lo]), end: sideOf(rows[up])});
    S.status = 'New comment on ' + base(byId[fid].path) + ', ' + ownLabel(o).toLowerCase();
  }
  else if (a === 'ownfile') { S.collapsed.delete(id); addOwn({kind: 'file', fid: id}); S.status = 'New comment on the whole file'; }
  else if (a === 'reply') { const t = THREADS.find(x => String(x.id) === String(id)), f = t && FILES.find(x => x.path === t.path); if (t) { addOwn({kind: 'reply', thread: t.id, fid: f ? f.id : '', path: t.path}); S.status = 'New reply'; } }
  else if (a === 'ownapprove' || a === 'ownunapprove') { const o = ownByKey(id); if (o) o.dec = a === 'ownapprove' ? 'approved' : 'draft'; }
  else if (a === 'owndel') { const o = ownByKey(id); if (o && (!o.body.trim() || confirm('Delete this comment?'))) { S.own = S.own.filter(x => x !== o); S.status = 'Comment deleted'; } }
  else if (a === 'resolve') { S.res[id] = !S.res[id]; S.status = S.res[id] ? 'Thread will be resolved when you submit' : 'Resolve undone'; }
  else if (a === 'cmc') { S.cmc[id] = !S.cmc[id]; }
  else if (a === 'thopen') { S.thOpen[id] = !S.thOpen[id]; }
  else if (a === 'desc') { S.desc = !S.desc; }
  else if (a === 'onlyround') { S.onlyRound = !S.onlyRound; fixCur(); scrollTo = fileTop(); }
  else if (a === 'ready') { S.ready = !S.ready; }
  else if (a === 'refresh') { doRefresh(); return; }
  else if (a === 'reload') { location.reload(); return; }
  else if (a === 'pill') { if (S.dot) { S.dot = false; S.pillOpen = true; } else S.pillOpen = !S.pillOpen; }
  else if (a === 'dismissnote') { if (S.upd && S.upd.changed && !S.liveErr) S.dot = true; S.liveErr = ''; S.pillOpen = false; }
  else if (a === 'rjump') {
    S.refreshed = null; const c = CM.find(x => x.outdated), o = S.own.find(x => x.outdated), fid = c ? c.fid : o && o.fid;
    if (fid) { S.cur = fid; S.collapsed.delete(fid); S.stage = 'review'; scrollTo = 'cm-' + (c ? c.key : o.key); } else { S.stage = 'send'; scrollTo = 'top'; }
  }
  else if (a === 'expand') {
    const [fid, g, dir] = id.split('|');
    if (!S.ft[fid]) { S.busy = 'file'; loadFile(fid).then(() => { delete S.err['file-' + fid]; expand(fid, +g, dir); }).catch(e => { S.err['file-' + fid] = e.message; }).then(() => { S.busy = ''; render(); }); return; }
    expand(fid, +g, dir);
  }
  else if (a === 'event') { S.event = id; }
  else if (a === 'copyall') { copyText(reviewText()); S.copied = 'all'; S.status = 'Review copied'; }
  else if (a === 'submit') { submitReview(); return; }
  render();
}

async function call(path, body) {
  const r = await fetch(path, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Token': D.post.token}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
function payload() {
  const p = pending(), op = ownPending();
  const lineOwn = op.filter(o => o.kind === 'line').map(o => ({source: 'you', key: o.key, path: byId[o.fid].path, line: o.end.line, side: o.end.side,
    ...(o.start.line !== o.end.line || o.start.side !== o.end.side ? {start_line: o.start.line, start_side: o.start.side} : {}), body: o.body}));
  return {event: S.event, ready: S.ready, gen: S.gen, body: S.review,
    comments: p.filter(c => c.reply_to == null).map(c => ({source: 'claude', key: c.key, title: c.title, path: byId[c.fid].path, line: c.line, side: 'RIGHT', body: txt(c)})).concat(lineOwn),
    files: op.filter(o => o.kind === 'file').map(o => ({path: byId[o.fid].path, body: o.body})),
    replies: p.filter(c => c.reply_to != null).map(c => ({source: 'claude', thread: c.reply_to, body: txt(c)})).concat(op.filter(o => o.kind === 'reply').map(o => ({thread: o.thread, body: o.body}))),
    resolves: Object.keys(S.res).filter(k => S.res[k]),
    keys: p.map(c => c.key).concat(op.map(o => o.key))};
}
const dryNote = () => D.post.dry ? '\n(dry run: nothing is sent to GitHub)' : '';
async function submitReview() {
  const body = payload(), n = body.keys.length, nr = body.resolves.length, und = countOf('draft'), ev = EVENTS.find(e => e[0] === S.event)[1];
  if (S.busy || S.reviewUrl) return;
  const msg = LOCAL ? 'Send "' + ev + '" to Claude with ' + n + ' comment' + (n === 1 ? '' : 's') + '?\n' + consequence()
    : 'Submit a "' + ev + '" review to ' + where + ' with ' + n + ' comment' + (n === 1 ? '' : 's') + (nr ? ' and ' + nr + ' resolved thread' + (nr === 1 ? '' : 's') : '') + '?' + dryNote() + '\n\nIt notifies the PR author and cannot be undone from here.';
  if (!confirm(msg + (und ? '\n' + und + ' undecided Claude draft' + (und === 1 ? ' is' : 's are') + ' not included.' : ''))) return;
  S.busy = 'review'; S.reviewErr = ''; S.reviewWarn = ''; render();
  try {
    const j = await call('review', body);
    S.reviewUrl = j.url || 'ok'; body.keys.forEach(k => S.posted[k] = S.reviewUrl); S.status = LOCAL ? 'Sent to Claude' : 'Review posted';
    if (j.errors && j.errors.length) S.reviewWarn = 'Posted the review, but: ' + j.errors.join('; ');
  } catch (e) { S.reviewErr = e.message; }
  S.busy = ''; render();
}

/* ---------- selecting line numbers to comment: click, drag, or click then shift-click (one hunk) ---------- */
let drag = null, anchor = null;
const rowOf = el => el && el.closest ? el.closest('.dr[data-r]') : null;
function mark() {
  document.querySelectorAll('.dr.pick').forEach(e => e.classList.remove('pick'));
  if (!drag) return;
  for (let i = Math.min(drag.i0, drag.i1); i <= Math.max(drag.i0, drag.i1); i++) {
    const e = document.querySelector('.dr[data-r="' + drag.fid + '|' + drag.h + '|' + i + '"]'); if (e) e.classList.add('pick');
  }
}
document.addEventListener('mousedown', e => {
  if (S.reviewUrl || !e.target.closest || !e.target.closest('.dr[data-r] .ln')) return;
  const [fid, h, i] = rowOf(e.target).dataset.r.split('|');
  e.preventDefault();
  if (e.shiftKey && anchor && anchor.fid === fid && anchor.h === h) { act('ownrange', [fid, h, anchor.i, i].join('|')); anchor = null; return; }
  drag = {fid, h, i0: +i, i1: +i}; mark();
});
document.addEventListener('mouseover', e => {
  if (!drag) return;
  const r = rowOf(e.target); if (!r) return;
  const [fid, h, i] = r.dataset.r.split('|');
  if (fid === drag.fid && h === drag.h) { drag.i1 = +i; mark(); }
});
document.addEventListener('mouseup', () => {
  if (!drag) return;
  const d = drag; drag = null; anchor = {fid: d.fid, h: d.h, i: d.i0};
  act('ownrange', [d.fid, d.h, d.i0, d.i1].join('|'));
});

document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || (e.target.closest && e.target.closest('textarea, input, select'))) return;
  if (e.key === 'n' || e.key === 'p') { e.preventDefault(); act(e.key === 'n' ? 'nextcm' : 'prevcm'); }
});

/* ---------- render ---------- */
const root = document.getElementById('root');
/* the stage and file live in the address, so reload and the browser's back button work */
const place = () => '#' + S.stage + (S.stage === 'review' ? '/' + S.cur : '');
function savePlace() {
  if (typeof location === 'undefined' || location.hash === place()) return;
  history[location.hash ? 'pushState' : 'replaceState'](null, '', place());
}
function fromPlace() {
  const [st, id] = decodeURIComponent(location.hash.slice(1)).split('/');
  if (STAGES.some(x => x[0] === st)) S.stage = st;
  if (byId[id]) S.cur = id;
}
if (typeof location !== 'undefined') { fromPlace(); if (S.stage === 'review' && !restoreAt) scrollTo = fileTop(); window.addEventListener('popstate', () => { fromPlace(); scrollTo = S.stage === 'review' ? fileTop() : 'top'; render(); }); }
/* Scrolling runs on from one file into the next: the file under the top of the window is the current one, in the route and the address.
   A jump picks its own file, which can sit lower down, so `pinned` holds that choice until you scroll. */
let pinned = null, spying = false;
function spy() {
  spying = false;
  if (S.stage !== 'review' || (pinned !== null && Math.abs(window.scrollY - pinned) < 2)) return;
  pinned = null;
  let id = '';
  for (const el of root.querySelectorAll('section.file')) { if (id && el.getBoundingClientRect().top > 80) break; id = el.id.slice(5); }
  if (!id || id === S.cur) return;
  S.cur = id;
  root.querySelectorAll('.sf').forEach(el => { const on = el.dataset.id === id; el.classList.toggle('sel', on); if (on) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current'); });
  showInRoute();
  try { history.replaceState(null, '', place()); } catch (e) {}  // scrolling is not a step for the back button
}
/* keep the current file visible in the route, without moving the page */
function showInRoute() {
  const side = root.querySelector('.side'), el = side && side.querySelector('.sf.sel'); if (!el) return;
  const a = side.getBoundingClientRect(), b = el.getBoundingClientRect();
  if (b.top < a.top + 8) side.scrollTop -= a.top + 8 - b.top; else if (b.bottom > a.bottom - 8) side.scrollTop += b.bottom - a.bottom + 8;
}
/* Draw the page. Within the review stage only the parts that changed are replaced; returns how far that moved the current file. */
function paint() {
  const was = painted, side = root.querySelector('.side'), at = side ? side.scrollTop : 0, files = root.querySelector('.files');
  const next = was && files && S.stage === 'review' ? reviewFiles() : null;
  let moved = 0;
  if (!next || next.length !== was.size || next.some(([id]) => !was.has(id))) root.innerHTML = view();
  else {
    document.getElementById('head').innerHTML = header();
    side.outerHTML = sidebar();
    const top = () => document.getElementById('file-' + S.cur).getBoundingClientRect().top, y = top();
    next.forEach(([id, h]) => { if (was.get(id) !== h) document.getElementById('file-' + id).outerHTML = h; });
    painted = new Map(next); moved = top() - y;
  }
  const now = root.querySelector('.side'); if (now) { now.scrollTop = at; showInRoute(); }
  if (painted && S.flash) painted.set(S.cur, '');  // drawn again next time, without the flash
  return moved;
}
function render() {
  const ae = document.activeElement, fk = focusNext || (ae && ae.dataset ? ae.dataset.fk : null), y = window.scrollY;
  focusNext = '';
  fixCur();
  const moved = paint();
  const fresh = S.focusKey; S.focusKey = '';
  const jumped = !!scrollTo;
  if (!scrollTo) window.scrollTo(0, y + moved);
  savePlace();  // before a jump scrolls, so Back returns to where you were
  if (fresh) { const t = root.querySelector('[data-edit="' + fresh + '"]'); if (t) { t.focus({preventScroll: true}); if (t.scrollIntoView) t.scrollIntoView({block: 'nearest'}); } }
  else if (fk) { const n = root.querySelector('[data-fk="' + fk + '"]'); if (n) n.focus({preventScroll: true}); }
  if (scrollTo === 'top') { window.scrollTo(0, 0); scrollTo = null; }
  if (scrollTo) { const el = document.getElementById(scrollTo); if (el) el.scrollIntoView({block: /^(file|sec|L)-/.test(scrollTo) ? 'start' : 'center'}); scrollTo = null; }
  if (jumped) pinned = window.scrollY;
  if (S.flash) setTimeout(() => { S.flash = ''; }, 0);
  document.getElementById('status').textContent = S.status; S.status = '';
  persist();
  paintLive();
}
document.addEventListener('input', e => {
  const k = e.target.dataset && e.target.dataset.edit; if (!k) return;
  if (k === '__review') S.review = e.target.value;
  else if (k.startsWith('own:')) { const o = ownByKey(k.slice(4)); if (o) o.body = e.target.value; }
  else S.edits[k] = e.target.value;
  const tab = document.querySelector('[data-fk="stage-send"]'); if (tab) tab.textContent = sendLabel();  // an empty comment is not sent, so typing changes the count
  persist();
});
document.addEventListener('click', e => { const el = e.target.closest('[data-act]'); if (el && !el.disabled) act(el.dataset.act, el.dataset.id); });
window.addEventListener('scroll', () => { tabSide(); if (!spying) { spying = true; requestAnimationFrame(spy); } }, {passive: true});
document.title = D.title + (D.ref ? ' (' + D.ref + ')' : '') + ' - walkthrough';
render();
if (restoreAt) {  // back to the same place in the same file, once layout and fonts have settled
  const back = () => { const el = document.getElementById(restoreAt.id); if (el) window.scrollTo(0, el.getBoundingClientRect().top + scrollY + restoreAt.off); };
  back(); if (document.fonts && document.fonts.ready) document.fonts.ready.then(back);
}
if (LV && LIVE) { setInterval(poll, 45000); document.addEventListener('visibilitychange', poll); setTimeout(poll, 2000); }
