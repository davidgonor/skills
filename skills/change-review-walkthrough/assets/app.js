/* Data shape is documented in the skill's SKILL.md. render.py attaches each file's full diff as f.diff
   (rows are [sign, code, old line, new line, changed-this-round flag]). Nothing leaves this page unless
   it is served by serve.py and you confirm the submit. */
const D = JSON.parse(document.getElementById('data').textContent);
const GROUPS = D.groups, FILES = D.files, BASE = D.base || 'base', LIVE = !!D.post, FOCUS = D.focus || [];
const LOCAL = D.mode === 'local';
const byId = Object.fromEntries(FILES.map(f => [f.id, f]));
const idxOf = id => FILES.findIndex(f => f.id === id);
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
  dockerfile: {...HASH, ci: 0, kw: W('FROM RUN CMD LABEL EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS')}
};
const EXTS = {js: 'js mjs cjs jsx ts tsx mts cts vue svelte', go: 'go', py: 'py pyi', rb: 'rb rake gemspec', sh: 'sh bash zsh ksh', java: 'java scala groovy gradle', kt: 'kt kts', swift: 'swift', cs: 'cs', rs: 'rs',
  c: 'c h cc cpp cxx hpp hh m mm dart', php: 'php', sql: 'sql', css: 'css scss less', html: 'html htm xml svg xhtml plist', json: 'json jsonc json5 geojson', yaml: 'yml yaml', toml: 'toml ini cfg conf', lua: 'lua'};
const EXT_LANG = {}; Object.keys(EXTS).forEach(k => EXTS[k].split(' ').forEach(e => { EXT_LANG[e] = k; }));
const NAME_LANG = {dockerfile: 'dockerfile', 'jenkinsfile': 'java', 'gemfile': 'rb', 'rakefile': 'rb'};
const langCache = {};
function langOf(path) {
  if (path in langCache) return langCache[path];
  const name = path.split('/').pop().toLowerCase(), dot = name.lastIndexOf('.');
  const k = NAME_LANG[name] || (dot >= 0 ? EXT_LANG[name.slice(dot + 1)] : null);
  if (k === 'js' && /\.(vue|svelte)$/.test(name)) return langCache[path] = LANGS.html;
  return langCache[path] = k ? LANGS[k] : null;
}
const NUM = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)[a-zA-Z%]*/;
function hl(code, L, st) {
  if (!L || code.length > 2000) return esc(code);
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
      while (j < code.length && code[j] !== ch) j += code[j] === '\\' ? 2 : 1;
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
    if (L.dollar && ch === '$') { const m = /^\$(?:\w+|\{[^}]*\})/.exec(code.slice(i)); if (m) { put('t', m[0]); i += m[0].length; continue; } }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(code[i + 1] || ''))) {
      const m = NUM.exec(code.slice(i + (ch === '.' ? 1 : 0)));
      if (m) { const len = m[0].length + (ch === '.' ? 1 : 0); put('n', code.slice(i, i + len)); i += len; continue; }
    }
    const idRe = L.dash ? /^-{0,2}[A-Za-z_][\w-]*/ : /^[A-Za-z_$#][\w$]*/;
    const m = idRe.exec(code.slice(i));
    if (m && !(ch === '#' && !(L.kw && L.kw.has('#include')))) {
      const w = m[0], k = L.ci ? w.toLowerCase() : w, after = code.slice(i + w.length);
      let cls = '';
      if (L.kw && L.kw.has(k)) cls = 'k';
      else if (L.ty && L.ty.has(w)) cls = 't';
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
const ORPHANS = THREADS.filter(t => !FILES.some(f => f.path === t.path));
const ROUND = D.round && D.round.label ? D.round : null;
const LV = D.live || null;
const inRound = f => (f.diff || []).some(h => h.rows.some(r => r[4]));
const EVENTS = LOCAL ? [['QUESTIONS', 'Questions'], ['FIX', 'Fix these'], ['APPROVE', 'Looks good']] : [['COMMENT', 'Comment'], ['APPROVE', 'Approve'], ['REQUEST_CHANGES', 'Request changes']];

const S = {cur: START.id, viewed: new Set(), collapsed: new Set(FILES.filter(f => f.generated).map(f => f.id)), edits: {}, dec: {}, event: LOCAL ? 'FIX' : 'COMMENT', ready: false,
  own: [], nid: 0, posted: {}, err: {}, busy: '', copied: '', flash: '', status: '', review: (D.review && D.review.body) || '', reviewUrl: '', reviewErr: '', reviewWarn: '',
  pv: {}, navKey: '', thOpen: {}, cmc: {}, res: {}, desc: !!D.pr_body, onlyRound: false, exp: {}, ft: {}, focusKey: '', gen: LV ? LV.gen : 0, upd: null, updSig: '', dot: false, pulse: 0, note: '', stale: false, liveErr: ''};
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
const STN = {draft: 'Draft', approved: 'Approved', dismissed: 'Dismissed', outdated: 'Outdated', posted: LOCAL ? 'Sent' : 'Posted'};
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
const sevBadges = id => SEV.filter(s => cmOf(id).some(c => c.sev === s)).map(s => sevChip(s, cmOf(id).filter(c => c.sev === s).length + ' ' + SEVN[s])).join(' ');
const ownBadge = id => { const n = S.own.filter(o => o.fid === id).length; return n ? '<span class="chip you-chip">' + n + ' yours</span>' : ''; };
const goneBadge = f => f.gone ? '<span class="chip rnd-chip">no longer in the PR</span>' : '';
const roundBadge = f => ROUND && inRound(f) ? '<span class="chip rnd-chip">changed in ' + esc(ROUND.label) + '</span>' : '';
const btn = (a, id, cls, inner, key, attrs) => '<button type="button" class="' + cls + '" data-act="' + a + '" data-id="' + esc(id || '') + '" data-fk="' + esc(key || a + '-' + (id || '')) + '" ' + (attrs || '') + '>' + inner + '</button>';
/* textarea height that fits the draft without scrolling (about 95 mono chars per line at the comment width) */
const rowsFor = s => s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 95)), 1);
const list = a => a.map(x => '<li>' + esc(x) + '</li>').join('');
const where = LOCAL ? 'Claude' : (D.post ? D.post.repo + '#' + D.post.number : '');

/* ---------- views ---------- */
function header() {
  const d = S.viewed.size, t = FILES.length;
  return '<header class="head"><div><h1>' + esc(D.title) + (/^https?:\/\//.test(D.url || '') ? ' <a class="prlink" href="' + esc(D.url) + '" target="_blank" rel="noopener">' + esc(D.ref || D.url) + '</a>' : '') + '</h1>' +
    (LIVE ? '<p class="hub"><a href="../../">&#8592; All walkthroughs</a></p>' : '') +
    '<p class="src">' + esc(D.source) + ' ' + t + ' files, +' + T.add + ' -' + T.del + '.' + (ROUND ? ' <b>' + esc(ROUND.label) + '</b>' + (ROUND.note ? ': ' + esc(ROUND.note) : '') : '') + '</p>' +
    (D.pr_body ? btn('desc', '', 'lnk desct', (S.desc ? '&#9662; Hide' : '&#9656; Show') + ' PR description', 'desc', 'aria-expanded="' + S.desc + '"') : '') + '</div>' +
    '<div class="prog"><div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="' + t + '" aria-valuenow="' + d + '" aria-label="Files viewed"><span style="width:' + (d / t * 100) + '%"></span></div><span>' + d + ' of ' + t + ' viewed</span></div></header>' +
    (D.pr_body && S.desc ? '<section class="panel desc md" aria-label="PR description">' + md(D.pr_body) + '</section>' : '');
}

/* every draft comment, yours and Claude's, in the order the page shows them: [file, hunk, row, place within the row] */
function draftList() {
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
function walkButton() {
  const L = draftList().filter(d => !d.skip);
  return L.length ? '<div>' + btn('gocm', L[0].key, 'btn sm', 'Walk through ' + L.length + ' draft' + (L.length === 1 ? '' : 's') + ' &#8595;', 'walk') + '</div>' : '';
}

function sidebar() {
  const p = totalPending();
  const secs = (FOCUS.length ? '<li>' + btn('sec', 'sec-focus', 'nv', '<span class="nvt">Where to spend your time</span><span class="nvm">' + FOCUS.length + ' areas</span>', 'nav-focus') + '</li>' : '') +
    '<li>' + btn('sec', 'sec-review', 'nv', '<span class="nvt">' + (LOCAL ? 'Your review for Claude' : 'Pending review') + '</span><span class="nvm">' + p + ' to send, ' + countOf('draft') + ' undecided</span>', 'nav-review') + '</li>' +
    '<li>' + btn('sec', 'sec-map', 'nv', '<span class="nvt">Dependency map</span><span class="nvm">' + FILES.length + ' files, ' + GROUPS.length + ' groups</span>', 'nav-map') + '</li>';
  const shown = FILES.filter(f => !S.onlyRound || inRound(f));
  const files = shown.map(f =>
    '<li>' + btn('jump', f.id, 'sf' + (S.viewed.has(f.id) ? ' done' : '') + (f.id === S.cur ? ' sel' : ''),
      '<span class="ord"><span>' + (idxOf(f.id) + 1) + '</span></span><span class="nm">' + esc(base(f.path)) + '</span><span class="dir">' + esc(dirOf(f.path)) + '</span>' +
      '<span class="row2">' + stat(f) + (f === START ? '<span class="start">start here</span>' : '') + (f.generated ? '<span class="chip">generated</span>' : '') + goneBadge(f) + roundBadge(f) + sevBadges(f.id) + ownBadge(f.id) +
      (thOf(f).length ? '<span class="chip th-chip">' + thOf(f).length + ' existing</span>' : '') + '</span>', 'side-' + f.id) + '</li>').join('');
  return '<nav class="panel side" aria-label="Jump to"><h2>Jump to</h2><ol class="nvsec">' + secs + '</ol>' +
    (ROUND ? btn('onlyround', '', 'viewed rndf' + (S.onlyRound ? ' on' : ''), (S.onlyRound ? '&#9745;' : '&#9744;') + ' Only changes from ' + esc(ROUND.label), 'onlyround', 'aria-pressed="' + S.onlyRound + '"') : '') +
    '<h3 class="nvh">Files in review order</h3><ol>' + files + '</ol></nav>';
}

/* ---------- the PR moving under an open review ---------- */
function liveBar() {
  if (!LV || !LIVE || S.reviewUrl) return '';
  if (S.stale) return '<div class="panel live" role="alert"><p><b>This page is out of date.</b> The walkthrough was refreshed elsewhere, so nothing here is saved until you reload.</p>' + btn('reload', '', 'btn sm pri', 'Reload', 'reload') + '</div>';
  const out = CM.filter(c => c.outdated).length + S.own.filter(o => o.outdated).length;
  let h = '';
  if (LV.head !== LV.written) h += '<div class="panel live" role="note"><p>The summary, file notes and findings were written at <code>' + esc(LV.written) + '</code>. The PR is now at <code>' + esc(LV.head) + '</code>' +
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
let toastShown = '', said = '';
function paintLive() {
  const el = document.getElementById('livebar'); if (el) el.innerHTML = liveBar();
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
  const el = [...document.querySelectorAll('section.file, #sec-focus, #sec-review, #sec-map')].find(e => e.getBoundingClientRect().bottom > 40);
  return {at: el ? {id: el.id, off: Math.round(-el.getBoundingClientRect().top)} : null, cur: S.cur, collapsed: [...S.collapsed], desc: S.desc, onlyRound: S.onlyRound, thOpen: S.thOpen, cmc: S.cmc};
}
let restoreAt = null;
(function restoreView() {
  let v = null; try { v = JSON.parse(sessionStorage.getItem('wt-view') || 'null'); sessionStorage.removeItem('wt-view'); } catch (e) {}
  if (!v) return;
  if (byId[v.cur]) S.cur = v.cur;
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
    if (JSON.stringify(j) !== S.updSig) { if (S.dot && j.changed) S.pulse++; S.updSig = JSON.stringify(j); S.upd = j; if (!j.changed) S.dot = false; paintLive(); }
  } catch (e) {}
}

function focusView() {
  if (!FOCUS.length) return '';
  return '<section class="panel focus" id="sec-focus" aria-label="Where to spend your time"><h2>Where to spend your time</h2><p class="mute">The changes most worth your attention, most important first. Click a reference to jump to the line.</p><ol>' +
    FOCUS.map((x, i) => {
      const f = byId[x.file], rel = CM.filter(c => c.fid === x.file && !c.outdated && (x.lines || [x.line]).includes(c.line));
      return '<li><span class="rk">' + (i + 1) + '</span><div><p class="ft">' + esc(x.title) + '</p><p class="why">' + esc(x.why) + '</p></div><div class="go">' +
        (x.outdated ? '<code class="ref">' + esc(base(f.path)) + '</code><span class="rel">outdated: that line changed</span>' : btn('jump', x.file + ':' + x.line, 'lnk', '<code class="ref">' + esc(base(f.path)) + ':' + x.line + '</code>', 'focus-' + i)) +
        (rel.length ? '<span class="rel">drafts ' + rel.map(c => '#' + c.n).join(', ') + '</span>' : '') + '</div></li>';
    }).join('') + '</ol></section>';
}

const consequence = () => !LOCAL ? '' : S.event === 'QUESTIONS' ? 'Claude answers in the next round and changes no code.'
  : S.event === 'FIX' ? 'Claude applies your approved comments and opens the next round, reviewing only what changed.'
  : 'Claude commits, pushes and opens a ' + (S.ready ? 'ready-for-review' : 'draft') + ' PR.';

function reviewBar() {
  const p = pending(), op = ownPending(), n = p.length + op.length, counts = SEV.map(s => [s, CM.filter(c => c.sev === s).length]).filter(x => x[1]);
  const done = !!S.reviewUrl;
  const canSubmit = LIVE && !done && S.busy !== 'review' && (n || S.event === 'APPROVE' || S.review.trim());
  const ownRows = S.own.map(o => '<li class="st-' + ownState(o) + '"><span class="chip you-chip">You</span>' +
    btn('jumpown', o.key, 'lnk', '<code class="ref">' + esc(base(ownPath(o))) + (o.kind === 'line' ? ':' + o.end.line : '') + '</code> ' + esc(ownLabel(o)) + ': ' + esc((o.body || '(empty)').split('\n')[0].slice(0, 80)), 'allo-' + o.key) +
    '<span class="stc ' + ownState(o) + '">' + STN[ownState(o)] + '</span></li>').join('');
  return '<section class="panel rbar" id="sec-review" aria-label="' + (LOCAL ? 'Your review for Claude' : 'Pending review') + '"><h2>' + (LOCAL ? 'Your review for Claude' : 'Pending review') + '</h2>' + walkButton() +
    '<div class="rsum"><b>' + CM.length + ' Claude drafts</b>' + counts.map(x => sevChip(x[0], x[1] + ' ' + SEVN[x[0]])).join(' ') + (CM.some(c => c.outdated) ? '<span class="chip rnd-chip">' + CM.filter(c => c.outdated).length + ' outdated</span>' : '') + (S.own.length ? '<span class="chip you-chip">' + S.own.length + ' yours</span>' : '') +
    (THREADS.length ? '<span class="chip th-chip">' + THREADS.length + ' existing threads</span>' : '') +
    '<span class="mute">' + n + ' to send; Claude drafts: ' + ['approved', 'draft', 'dismissed'].map(s => countOf(s) + ' ' + (s === 'draft' ? 'undecided' : s)).join(', ') + '.</span></div>' +
    '<p class="ro">Select line numbers (click, drag, or click then shift-click) to add your own comment. Use Comment on file in a file header for the whole file.</p>' +
    '<ol class="alld">' + BYSEV.map(c => '<li class="st-' + stateOf(c) + '">' + sevChip(c.sev) +
      btn(c.outdated ? 'jump' : 'gocm', c.outdated ? c.fid : c.key, 'lnk', (c.reply_to == null ? '' : 'Reply ') + '#' + c.n + ' <code class="ref">' + esc(base(byId[c.fid].path)) + ':' + c.line + '</code> ' + esc(c.title), 'all-' + c.key) +
      '<span class="stc ' + stateOf(c) + '">' + STN[stateOf(c)] + '</span></li>').join('') + ownRows + '</ol>' +
    '<label class="rbody"><span>' + (LOCAL ? 'Note for Claude (optional)' : 'Review summary, posted as the review body (optional)') + '</span><textarea class="draft rb" data-edit="__review" rows="3"' + (done ? ' readonly' : '') + '>' + esc(S.review) + '</textarea></label>' +
    '<div class="verdict" role="radiogroup" aria-label="Review verdict">' + EVENTS.map(([v, l]) => btn('event', v, 'vd' + (S.event === v ? ' on' : ''), l, 'ev-' + v, 'role="radio" aria-checked="' + (S.event === v) + '"' + (done ? ' disabled' : ''))).join('') +
    (LOCAL && S.event === 'APPROVE' ? btn('ready', '', 'viewed rdy' + (S.ready ? ' on' : ''), (S.ready ? '&#9745;' : '&#9744;') + ' Open the PR as ready for review', 'ready', 'aria-pressed="' + S.ready + '"' + (done ? ' disabled' : '')) : '') + '</div>' +
    (LOCAL ? '<p class="ro">' + consequence() + '</p>' : '') +
    '<div class="acts">' + (LIVE ? btn('submit', '', 'btn pri', S.busy === 'review' ? 'Sending...' : (LOCAL ? 'Send to Claude' : 'Submit review') + ' with ' + n + ' comment' + (n === 1 ? '' : 's'), 'submit', canSubmit ? '' : 'disabled') : '') +
    btn('copyall', '', 'btn sm' + (S.copied === 'all' ? ' done' : ''), S.copied === 'all' ? 'Copied' : 'Copy approved as text', 'copyall') +
    (S.reviewUrl ? '<span class="pok">' + (/^https/.test(S.reviewUrl) ? '<a href="' + esc(S.reviewUrl) + '" target="_blank" rel="noopener">Review posted, open on GitHub</a>' : LOCAL ? 'Sent to Claude. This page has stopped; Claude takes it from here.' : 'Review posted (' + esc(S.reviewUrl) + ')') + '</span>'
      : S.reviewErr ? '<span class="perr">Failed: ' + esc(S.reviewErr) + '</span>'
      : '<span class="ro">' + (LIVE ? (D.post.dry ? 'Dry run: nothing reaches GitHub. ' : '') + (LOCAL ? 'Only approved comments are sent.' : 'Only approved comments are posted, in one review.') : 'Static page: copy the drafts, or open it through serve.py to send them.') + '</span>') +
    (S.reviewWarn ? '<span class="perr">' + esc(S.reviewWarn) + '</span>' : '') + '</div></section>';
}

function mapView() {
  return '<section class="panel" id="sec-map" aria-label="Dependency map"><h2>Dependency map</h2><div class="map"><svg class="edges" aria-hidden="true"></svg><div class="cols" style="--n:' + GROUPS.length + '">' +
    GROUPS.map(g => '<div class="col"><h3>' + esc(g.name) + '</h3>' + FILES.filter(x => x.group === g.id).map(x =>
      btn('mapsel', x.id, 'node' + (x.id === S.cur ? ' sel' : '') + (S.viewed.has(x.id) ? ' done' : ''),
        '<span class="row"><span class="nm">' + esc(base(x.path)) + '</span><span class="ord"><span>' + (idxOf(x.id) + 1) + '</span></span></span><span class="row">' + stat(x) + '</span>', 'node-' + x.id, 'data-node="' + x.id + '"')).join('') + '</div>').join('') +
    '</div><p class="hint">Click a file to highlight what it builds on and what builds on it. Arrows point from a file to the files that build on it. Numbers give the review order; a check marks a viewed file.</p></div></section>';
}

function note(f) {
  const deps = f.deps.length ? f.deps.map(x => btn('jump', x, '', esc(base(byId[x].path)), 'dep-' + f.id + '-' + x)).join('') : '<span class="mute">nothing in this change</span>';
  return '<div class="note"><p class="lead">' + esc(f.what) + '</p><p class="why">' + esc(f.why) + '</p>' +
    '<div class="bl"><b>Builds on</b>' + deps + '</div>' +
    ((f.added || []).length ? '<ul class="ad">' + list(f.added) + '</ul>' : '') +
    ((f.lost || []).length ? '<ul class="lo">' + list(f.lost.map(x => 'lost versus ' + BASE + ': ' + x)) + '</ul>' : '') +
    ((f.checks || []).length ? '<ul class="ck">' + list(f.checks) + '</ul>' : '') + '</div>';
}

/* the editable body shared by every draft: Write / Preview tabs, copy in the corner */
function editor(key, editKey, text, locked, label) {
  const prev = S.pv[key];
  return '<div class="tabs">' + btn('pv', key + ':0', 'tab' + (prev ? '' : ' on'), 'Write', 'pvw-' + key) + btn('pv', key + ':1', 'tab' + (prev ? ' on' : ''), 'Preview', 'pvp-' + key) + '</div>' +
    '<div class="taw">' + (prev ? '<div class="draft prevw md">' + (text.trim() ? md(text) : '<p class="mute">Nothing to preview</p>') + '</div>'
      : '<textarea class="draft" data-edit="' + editKey + '" rows="' + rowsFor(text) + '" aria-label="' + esc(label) + ', editable"' + (locked ? ' readonly' : '') + '>' + esc(text) + '</textarea>') +
    '</div>';
}
const postedLink = u => '<span class="pok">' + (/^https/.test(u) ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">Posted, open on GitHub</a>' : (LOCAL ? 'Sent to Claude' : 'Posted (' + esc(u) + ')')) + '</span>';

const chev = (key, label) => btn('cmc', key, 'chev', S.cmc[key] ? '&#9656;' : '&#9662;', 'cmc-' + key, 'aria-label="' + (S.cmc[key] ? 'Expand ' : 'Compress ') + label + '" aria-expanded="' + !S.cmc[key] + '"');
function cmBox(c) {
  const st = stateOf(c), posted = S.posted[c.key], fl = S.flash === 'cm-' + c.key ? ' flash' : '';
  const head = '<b>#' + c.n + '</b>' + sevChip(c.sev) + replyChip(c) + '<span class="ct">' + esc(c.title) + '</span><span class="stc ' + st + '">' + STN[st] + '</span>';
  if (st === 'dismissed')
    return '<div class="cm min ' + c.sev + fl + '" id="cm-' + c.key + '" role="group" aria-label="Dismissed draft ' + c.n + ' on ' + esc(c.ref) + '"><div class="ch">' + head + btn('restore', c.key, 'btn sm', 'Restore', 'restore-' + c.key) + cardNav(c.key) + '</div></div>';
  return '<div class="cm ' + c.sev + ' ' + st + fl + (S.cmc[c.key] ? ' cmc' : '') + '" id="cm-' + c.key + '" role="group" aria-label="Draft comment ' + c.n + ' on ' + esc(c.ref) + '">' +
    '<div class="ch">' + chev(c.key, 'draft comment') + head + cardNav(c.key) + '</div>' + editor(c.key, c.key, txt(c), !!posted, 'Draft comment ' + c.n) +
    '<div class="acts">' + (st === 'posted' ? postedLink(posted)
      : (st === 'approved' ? btn('unapprove', c.key, 'btn sm', 'Unapprove', 'appr-' + c.key) : btn('approve', c.key, 'btn sm pri', 'Approve', 'appr-' + c.key)) +
        btn('dismiss', c.key, 'btn sm', 'Dismiss', 'dis-' + c.key) +
        '<span class="ro">' + (st === 'approved' ? 'Will be sent with the review. You can still edit it.' : 'Not sent unless you approve it.') + '</span>') + '</div></div>';
}

function ownBox(o) {
  const st = ownState(o), posted = S.posted[o.key], fl = S.flash === 'cm-' + o.key ? ' flash' : '';
  return '<div class="cm own ' + st + fl + (S.cmc[o.key] ? ' cmc' : '') + '" id="cm-' + o.key + '" role="group" aria-label="Your comment, ' + esc(ownLabel(o)) + '">' +
    '<div class="ch">' + chev(o.key, 'your comment') + '<span class="chip you-chip">You</span><span class="ct">' + esc(ownLabel(o)) + '</span><span class="stc ' + st + '">' + STN[st] + '</span>' + cardNav(o.key) + '</div>' +
    editor(o.key, 'own:' + o.key, o.body, !!posted, 'Your comment') +
    '<div class="acts">' + (st === 'posted' ? postedLink(posted)
      : (st === 'approved' ? btn('ownunapprove', o.key, 'btn sm', 'Unapprove', 'oappr-' + o.key) : btn('ownapprove', o.key, 'btn sm pri', 'Approve', 'oappr-' + o.key)) +
        btn('owndel', o.key, 'btn sm', 'Delete', 'odel-' + o.key) +
        '<span class="ro">' + (st === 'approved' ? 'Will be sent with the review.' : 'Not sent unless you approve it.') + '</span>') + '</div></div>';
}

function thBox(t, loose) {
  const who = [...new Set(t.comments.map(c => c.author))].join(', '), open = S.thOpen[t.id], long = t.comments.reduce((n, c) => n + c.body.length, 0) > 700;
  const replies = S.own.filter(o => o.kind === 'reply' && String(o.thread) === String(t.id)), resolved = t.resolved || S.res[t.id], canRes = t.mine && t.node && !t.resolved && D.post && D.post.repo && !LOCAL && !S.reviewUrl;
  const agrees = CM.filter(c => !c.outdated && threadOf(c) === t);
  return '<div class="th' + (S.cmc['th-' + t.id] ? ' cmc' : '') + '" id="th-' + esc(t.id) + '" role="group" aria-label="Existing thread by ' + esc(who) + '"><div class="thh">' + chev('th-' + t.id, 'thread') + '<span class="thk">' + (LOCAL ? 'Earlier round' : 'Existing thread') + '</span><span>' + t.comments.length + ' comment' + (t.comments.length === 1 ? '' : 's') + ' by ' + esc(who) + '</span>' +
    (loose ? '<span class="chip">' + (t.line == null ? 'outdated, was line ' + esc(t.original_line) : 'line ' + esc(t.line) + ', outside the diff') + '</span>' : '') +
    (t.url ? '<a href="' + esc(t.url) + '" target="_blank" rel="noopener">open on GitHub</a>' : '') + (resolved ? '<span class="chip res-chip">' + (S.reviewUrl && S.res[t.id] ? 'Resolved' : t.resolved ? 'Resolved' : 'Will resolve on submit') + '</span>' : '') + '</div>' +
    '<div class="thl' + (long && !open ? ' clamp' : '') + '">' + t.comments.map(c => '<div class="thc"><div class="tha"><b>' + esc(c.author) + '</b> <span class="mute">' + esc(c.at || '') + '</span></div><div class="thb md">' + md(c.body) + '</div></div>').join('') + '</div>' +
    (long ? btn('thopen', t.id, 'lnk thmore', open ? 'Show less' : 'Show the whole thread', 'tho-' + t.id) : '') +
    agrees.map(cmBox).join('') + replies.map(ownBox).join('') +
    (t.id != null && !S.reviewUrl && (!replies.length || canRes) ? '<div class="acts">' + (replies.length ? '' : btn('reply', t.id, 'btn sm', 'Reply', 'rep-' + t.id)) + (canRes ? btn('resolve', t.id, 'btn sm', S.res[t.id] ? 'Undo resolve' : 'Resolve', 'res-' + t.id) : '') + '</div>' : '') + '</div>';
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
function gapView(f, g, G) {
  if (!LIVE || isNewOrGone(f) || S.onlyRound || G.b < G.a) return '';
  const e = (S.exp[f.id] || {})[g] || {top: 0, bot: 0}, size = G.b - G.a + 1, H = (f.diff || []).length;
  let rows = '';
  if (e.top + e.bot >= size) { for (let n = G.a; n <= G.b; n++) rows += ctxRow(f, n, G.off); return rows; }
  for (let n = G.a; n < G.a + e.top; n++) rows += ctxRow(f, n, G.off);
  const left = isFinite(size) ? size - e.top - e.bot : null, id = f.id + '|' + g;
  const bar = '<div class="gap">' + (g > 0 ? btn('expand', id + '|top', 'gb', '&#8595; 20 lines', 'gt-' + id) : '') + (g < H ? btn('expand', id + '|bot', 'gb', '&#8593; 20 lines', 'gu-' + id) : '') +
    btn('expand', id + '|all', 'gb', left == null ? 'Rest of the file' : 'All ' + left + ' hidden lines', 'ga-' + id) + (S.err['file-' + f.id] ? '<span class="perr">' + esc(S.err['file-' + f.id]) + '</span>' : '') + '</div>';
  let tail = '';
  if (isFinite(G.b)) for (let n = G.b - e.bot + 1; n <= G.b; n++) tail += ctxRow(f, n, G.off);
  return rows + bar + tail;
}

const outBox = c => '<div class="cm min ' + c.sev + '" id="cm-' + c.key + '" role="group" aria-label="Outdated draft ' + c.n + '"><div class="ch"><b>#' + c.n + '</b>' + sevChip(c.sev) + '<span class="ct">' + esc(c.title) + '</span><span class="stc outdated">Outdated</span></div>' +
  '<p class="ro">Was on line ' + c.was + '. Its text and your edits are kept.</p><div class="md">' + md(txt(c)) + '</div></div>';
const outOwn = o => '<div class="cm own min" id="cm-' + o.key + '" role="group" aria-label="Your outdated comment"><div class="ch"><span class="chip you-chip">You</span><span class="ct">' + esc(ownLabel(o)) + '</span><span class="stc outdated">Outdated</span></div>' +
  '<p class="ro">Your text is kept.</p><div class="md">' + md(o.body || '(empty)') + '</div>' + (S.reviewUrl ? '' : btn('owndel', o.key, 'btn sm', 'Delete', 'odel-' + o.key)) + '</div>';

function hlRow(code, t, L, so, sn) {
  if (t === '-') return hl(code, L, so);
  const out = hl(code, L, sn);
  if (t === ' ') { so.end = sn.end; so.cls = sn.cls; }
  return out;
}

function diffView(f) {
  const cms = cmOf(f.id), ths = thOf(f), placed = new Set(), G = gaps(f), H = f.diff || [];
  const own = S.own.filter(o => o.fid === f.id && !o.outdated), lost = lostOf(f.id), lostOwn = S.own.filter(o => o.fid === f.id && o.outdated);
  const at = (side, ln) => ln === '' ? [] : ths.filter(t => t.line === ln && (t.side === 'LEFT') === (side === 'LEFT'));
  const picked = (h, i) => own.some(o => o.kind === 'line' && o.h === h && i >= o.lo && i <= o.hi);
  let body = '';
  H.forEach((h, hi) => {
    if (S.onlyRound && !h.rows.some(r => r[4])) return;
    body += gapView(f, hi, G[hi]) + '<div class="hh">' + esc(h.h) + '</div>';
    const L = langOf(f.path), so = {}, sn = {};  // open block comment / string on the old and new side
    h.rows.forEach((r, i) => {
      const [t, code, o, n, fresh] = r, here = n === '' || t === '-' ? [] : cms.filter(c => c.line === n && !threadOf(c));
      const th = (t === '-' ? at('LEFT', o) : at('RIGHT', n)).filter(x => !placed.has(x));
      th.forEach(x => placed.add(x));
      const mine = own.filter(x => x.kind === 'line' && x.h === hi && x.hi === i);
      body += '<div class="dr' + (t === '+' ? ' add' : t === '-' ? ' del' : '') + (fresh ? ' rnd' : '') + (here.length ? ' has' : '') + (th.length ? ' hasth' : '') + (picked(hi, i) ? ' mine' : '') +
        (n !== '' && S.flash === 'L-' + f.id + '-' + n ? ' flash' : '') + '" data-r="' + f.id + '|' + hi + '|' + i + '"' + (n !== '' ? ' id="L-' + f.id + '-' + n + '"' : '') + '>' +
        '<span class="ln" title="Select to comment" aria-hidden="true">' + o + '</span><span class="ln" title="Select to comment" aria-hidden="true">' + n + '</span><span class="sg" aria-hidden="true">' + (t === ' ' ? '' : t) + '</span><span class="cd">' + hlRow(code, t, L, so, sn) + '</span></div>' +
        th.map(x => thBox(x)).join('') + here.map(cmBox).join('') + mine.map(ownBox).join('');
    });
  });
  if (H.length && !S.onlyRound) body += gapView(f, H.length, G[H.length]);
  const loose = ths.filter(x => !placed.has(x)), files = own.filter(o => o.kind === 'file');
  return (files.length ? '<div class="fcm">' + files.map(ownBox).join('') + '</div>' : '') +
    (loose.length ? '<div class="loose"><p class="ro">' + loose.length + ' ' + (LOCAL ? 'earlier comment' : 'existing thread') + (loose.length === 1 ? '' : 's') + ' on this file not on a line shown below</p>' + loose.map(x => thBox(x, true)).join('') + '</div>' : '') +
    (lost.length + lostOwn.length ? '<div class="loose"><p class="ro">' + (lost.length + lostOwn.length) + ' outdated: the line ' + (lost.length + lostOwn.length === 1 ? 'it was' : 'they were') + ' about changed or is gone. Kept here, not posted.</p>' + lost.map(outBox).join('') + lostOwn.map(outOwn).join('') + '</div>' : '') +
    '<div class="diff" role="group" aria-label="Diff of ' + esc(f.path) + '"><div class="dgi">' + body + '</div></div>';
}

function fileView(f) {
  if (S.onlyRound && !inRound(f)) return '';
  const col = S.collapsed.has(f.id), v = S.viewed.has(f.id);
  return '<section class="file" id="file-' + f.id + '" aria-label="' + esc(f.path) + '"><div class="fhd">' +
    btn('toggle', f.id, 'chev', col ? '&#9656;' : '&#9662;', 'tog-' + f.id, 'aria-expanded="' + !col + '" aria-label="' + (col ? 'Expand ' : 'Collapse ') + esc(f.path) + '"') +
    '<span class="ord"><span>' + (idxOf(f.id) + 1) + '</span></span><span class="path">' + esc(f.path) + '</span>' + stat(f) +
    (f.generated ? '<span class="chip">generated</span>' : '') + goneBadge(f) + roundBadge(f) + sevBadges(f.id) + ownBadge(f.id) + (thOf(f).length ? '<span class="chip th-chip">' + thOf(f).length + ' existing thread' + (thOf(f).length === 1 ? '' : 's') + '</span>' : '') +
    (S.reviewUrl ? '' : btn('ownfile', f.id, 'btn sm', 'Comment on file', 'of-' + f.id)) +
    btn('viewed', f.id, 'viewed' + (v ? ' on' : ''), (v ? '&#9745;' : '&#9744;') + ' Viewed', 'viewed-' + f.id, 'aria-pressed="' + v + '"') + '</div>' +
    (col ? (f.generated && !v ? '<p class="gen">Generated file, collapsed. Expand to read it.</p>' : '') : note(f) + diffView(f)) + '</section>';
}

function orphanView() {
  if (!ORPHANS.length) return '';
  return '<section class="panel" id="sec-orphans" aria-label="Comments on files no longer changed"><h2>' + (LOCAL ? 'Earlier comments on files no longer changed' : 'Threads on files outside this diff') + '</h2>' +
    ORPHANS.map(t => '<p class="ro"><code class="ref">' + esc(t.path) + '</code></p>' + thBox(t, true)).join('') + '</section>';
}

function view() {
  return '<div class="wrap">' + header() + '<div class="layout">' + sidebar() + '<div class="stack"><div id="livebar" aria-live="polite">' + liveBar() + '</div>' + focusView() + reviewBar() + orphanView() + mapView() + FILES.map(fileView).join('') + '</div></div></div>';
}

/* ---------- actions ---------- */
function copyText(s) {
  const fb = () => { const ta = document.createElement('textarea'); ta.value = s; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove(); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(s).catch(fb); else fb();
}
const reviewText = () => S.review + '\n\n' + pending().map(c => '#' + c.n + ' [' + SEVN[c.sev] + '] ' + c.ref + (c.reply_to == null ? '' : ' (reply)') + ' - ' + c.title + '\n\n' + txt(c)).concat(
  ownPending().map(o => '[You] ' + ownRef(o) + ' - ' + ownLabel(o) + '\n\n' + o.body)).join('\n\n');
const ownByKey = k => S.own.find(o => o.key === k);
function addOwn(o) { o.key = 'u' + (++S.nid); o.body = ''; o.dec = 'approved'; S.own.push(o); S.focusKey = 'own:' + o.key; S.pv[o.key] = false; return o; }
async function loadFile(fid) {
  const j = await call('file', {path: byId[fid].path});
  S.ft[fid] = {lines: j.lines};
}
function expand(fid, g, dir) {
  const byGap = S.exp[fid] = S.exp[fid] || {}, e = byGap[g] = byGap[g] || {top: 0, bot: 0};
  if (dir === 'all') e.top = 1e9; else e[dir] += 20;
}

let scrollTo = null, focusNext = '';
function act(a, id) {
  if (a === 'jump') {
    const [fid, line, cm] = id.split(':');
    S.cur = fid; S.collapsed.delete(fid); S.onlyRound = S.onlyRound && inRound(byId[fid]);
    if (line) { const c = cm && CM.find(x => x.fid === fid && x.line === +line); S.flash = c ? 'cm-' + c.key : 'L-' + fid + '-' + line; scrollTo = S.flash; }
    else scrollTo = 'file-' + fid;
    S.status = 'Showing ' + base(byId[fid].path) + (line ? ' line ' + line : '');
  }
  else if (a === 'jumpown' || a === 'gocm') gotoDraft(id);
  else if (a === 'nextcm' || a === 'prevcm') { if (id) S.navKey = id; stepDraft(a === 'nextcm' ? 1 : -1); if (id) focusNext = a + '-' + S.navKey; }
  else if (a === 'mapsel') { S.cur = id; S.status = base(byId[id].path) + ' selected; its dependencies are highlighted'; }
  else if (a === 'sec') { scrollTo = id; S.status = 'Showing ' + id.slice(4); }
  else if (a === 'toggle') { S.collapsed.has(id) ? S.collapsed.delete(id) : S.collapsed.add(id); }
  else if (a === 'viewed') {
    if (S.viewed.has(id)) { S.viewed.delete(id); S.collapsed.delete(id); }
    else { S.viewed.add(id); S.collapsed.add(id); S.status = base(byId[id].path) + ' viewed, ' + S.viewed.size + ' of ' + FILES.length; scrollTo = 'file-' + id; }
  }
  else if (a === 'approve') { S.dec[id] = 'approved'; S.status = 'Approved'; }
  else if (a === 'unapprove' || a === 'restore') { delete S.dec[id]; S.status = a === 'restore' ? 'Restored as draft' : 'Back to draft'; }
  else if (a === 'dismiss') { S.dec[id] = 'dismissed'; S.status = 'Dismissed'; }
  else if (a === 'ownrange') {
    const [fid, h, x, y] = id.split('|'), hi = +h, lo = Math.min(+x, +y), up = Math.max(+x, +y), rows = byId[fid].diff[hi].rows;
    const o = addOwn({kind: 'line', fid, h: hi, lo, hi: up, start: sideOf(rows[lo]), end: sideOf(rows[up])});
    S.status = 'New comment on ' + base(byId[fid].path) + ', ' + ownLabel(o).toLowerCase();
  }
  else if (a === 'ownfile') { S.collapsed.delete(id); addOwn({kind: 'file', fid: id}); S.status = 'New comment on the whole file'; }
  else if (a === 'reply') { const t = THREADS.find(x => String(x.id) === String(id)), f = t && FILES.find(x => x.path === t.path); if (t) { addOwn({kind: 'reply', thread: t.id, fid: f ? f.id : '', path: t.path}); S.status = 'New reply'; } }
  else if (a === 'ownapprove' || a === 'ownunapprove') { const o = ownByKey(id); if (o) o.dec = a === 'ownapprove' ? 'approved' : 'draft'; }
  else if (a === 'owndel') { const o = ownByKey(id); if (o && (!o.body.trim() || confirm('Delete this comment?'))) { S.own = S.own.filter(x => x !== o); S.status = 'Comment deleted'; } }
  else if (a === 'pv') { const [k, on] = id.split(':'); S.pv[k] = on === '1'; }
  else if (a === 'resolve') { S.res[id] = !S.res[id]; S.status = S.res[id] ? 'Thread will be resolved when you submit' : 'Resolve undone'; }
  else if (a === 'cmc') { S.cmc[id] = !S.cmc[id]; }
  else if (a === 'thopen') { S.thOpen[id] = !S.thOpen[id]; }
  else if (a === 'desc') { S.desc = !S.desc; }
  else if (a === 'onlyround') { S.onlyRound = !S.onlyRound; }
  else if (a === 'ready') { S.ready = !S.ready; }
  else if (a === 'refresh') { doRefresh(); return; }
  else if (a === 'reload') { location.reload(); return; }
  else if (a === 'pill') { if (S.dot) { S.dot = false; S.pillOpen = true; } else S.pillOpen = !S.pillOpen; }
  else if (a === 'dismissnote') { if (S.upd && S.upd.changed && !S.liveErr) S.dot = true; S.liveErr = ''; S.pillOpen = false; }
  else if (a === 'rjump') {
    S.refreshed = null; const c = CM.find(x => x.outdated), o = S.own.find(x => x.outdated), fid = c ? c.fid : o && o.fid;
    if (fid) { S.cur = fid; S.collapsed.delete(fid); scrollTo = 'cm-' + (c ? c.key : o.key); } else scrollTo = 'sec-review';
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

/* ---------- map edges ---------- */
function drawEdges() {
  const map = document.querySelector('#sec-map .map'); if (!map) return;
  const svg = map.querySelector('.edges'), mr = map.getBoundingClientRect();
  svg.setAttribute('viewBox', '0 0 ' + mr.width + ' ' + mr.height);
  let h = '<defs>' + ['ah:var(--line2)', 'ahon:var(--accent)'].map(s => { const [i, c] = s.split(':'); return '<marker id="' + i + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="' + c + '"/></marker>'; }).join('') + '</defs>';
  FILES.forEach(f => f.deps.forEach(d => {
    const a = map.querySelector('[data-node="' + d + '"]'), b = map.querySelector('[data-node="' + f.id + '"]'); if (!a || !b) return;
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect(); let p;
    if (Math.abs(ra.left - rb.left) < 10) { const x = ra.left - mr.left + ra.width / 2; p = 'M' + x + ' ' + (ra.bottom - mr.top) + 'L' + x + ' ' + (rb.top - mr.top); }
    else { const x1 = ra.right - mr.left, y1 = ra.top - mr.top + ra.height / 2, x2 = rb.left - mr.left, y2 = rb.top - mr.top + rb.height / 2, c = (x2 - x1) / 2; p = 'M' + x1 + ' ' + y1 + 'C' + (x1 + c) + ' ' + y1 + ' ' + (x2 - c) + ' ' + y2 + ' ' + x2 + ' ' + y2; }
    const on = f.id === S.cur || d === S.cur;
    h += '<path d="' + p + '" class="' + (on ? 'on' : '') + '" marker-end="url(#ah' + (on ? 'on' : '') + ')"/>';
  }));
  svg.innerHTML = h;
}

/* ---------- render ---------- */
const root = document.getElementById('root');
function render() {
  const ae = document.activeElement, fk = focusNext || (ae && ae.dataset ? ae.dataset.fk : null), y = window.scrollY;
  focusNext = '';
  root.innerHTML = view();
  const fresh = S.focusKey; S.focusKey = '';
  if (!scrollTo) window.scrollTo(0, y);
  if (fresh) { const t = root.querySelector('[data-edit="' + fresh + '"]'); if (t) { t.focus({preventScroll: true}); if (t.scrollIntoView) t.scrollIntoView({block: 'nearest'}); } }
  else if (fk) { const n = root.querySelector('[data-fk="' + fk + '"]'); if (n) n.focus({preventScroll: true}); }
  if (scrollTo) { const el = document.getElementById(scrollTo); if (el) el.scrollIntoView({block: /^(file|sec)-/.test(scrollTo) ? 'start' : 'center'}); scrollTo = null; }
  if (S.flash) setTimeout(() => { S.flash = ''; }, 0);
  document.getElementById('status').textContent = S.status; S.status = '';
  persist();
  drawEdges();
  paintLive();
}
document.addEventListener('input', e => {
  const k = e.target.dataset && e.target.dataset.edit; if (!k) return;
  if (k === '__review') S.review = e.target.value;
  else if (k.startsWith('own:')) { const o = ownByKey(k.slice(4)); if (o) o.body = e.target.value; }
  else S.edits[k] = e.target.value;
  persist();
});
document.addEventListener('click', e => { const el = e.target.closest('[data-act]'); if (el && !el.disabled) act(el.dataset.act, el.dataset.id); });
window.addEventListener('resize', drawEdges);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawEdges);
document.title = D.title + (D.ref ? ' (' + D.ref + ')' : '') + ' - walkthrough';
render();
if (restoreAt) {  // back to the same place in the same file, once layout and fonts have settled
  const back = () => { const el = document.getElementById(restoreAt.id); if (el) window.scrollTo(0, el.getBoundingClientRect().top + scrollY + restoreAt.off); };
  back(); if (document.fonts && document.fonts.ready) document.fonts.ready.then(back);
}
if (LV && LIVE) { setInterval(poll, 45000); document.addEventListener('visibilitychange', poll); setTimeout(poll, 2000); }
