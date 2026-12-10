// --html: a GitHub "Files changed" style page, one box per changed component.
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const { ago, esc, human, hint } = require('./core');
let R, BASE;
function writeHtml(r, base, { name, out: file, open }) {
  R = r; BASE = base;
  const slug = (name || R.kind || 'report').replace(/[^\w.-]/g, '_');
  const out = path.resolve(file || path.join(require('os').tmpdir(), `form-diff-${slug}.html`));
  fs.writeFileSync(out, page());
  console.log(`HTML report: ${out}`);
  if (open) {
    const [cmd, a] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', out]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [out]];
    spawnSync(cmd, a, { stdio: 'ignore' });
  }
}
// YAML-like dump: one setting per line and scripts as real lines, so the diff reads like code.
function dumpY(v, ind = '') {
  const out = [], sc = x => typeof x === 'string' ? (x === '' ? '""' : x) : JSON.stringify(x ?? null);
  for (const k of Object.keys(v || {}).sort()) {
    const x = v[k];
    if (typeof x === 'string' && /\n/.test(x)) { out.push(`${ind}${k}: |`); x.replace(/\r/g, '').split('\n').forEach(l => out.push(`${ind}  ${l}`)); }
    else if (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length) { out.push(`${ind}${k}:`, ...dumpY(x, ind + '  ')); }
    else if (Array.isArray(x) && x.some(e => e && typeof e === 'object')) {
      out.push(`${ind}${k}:`);
      x.forEach(e => { const sub = e && typeof e === 'object' ? dumpY(e, ind + '    ') : [`${ind}    ${sc(e)}`]; out.push(`${ind}  - ${(sub[0] || '').trimStart()}`, ...sub.slice(1)); });
    } else out.push(`${ind}${k}: ${Array.isArray(x) || (x && typeof x === 'object') ? JSON.stringify(x) : sc(x)}`);
  }
  return out;
}
function lineDiff(a, b) { // LCS line diff; ops carry old/new line numbers
  if (a.length * b.length > 6e6) return [...a.map((s, i) => ({ t: '-', a: i + 1, s })), ...b.map((s, i) => ({ t: '+', b: i + 1, s }))];
  const n = a.length, m = b.length, L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = []; let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ t: ' ', a: ++i, b: ++j, s: a[i - 1] }); }
    else if (L[i + 1][j] >= L[i][j + 1]) ops.push({ t: '-', a: ++i, s: a[i - 1] });
    else ops.push({ t: '+', b: ++j, s: b[j - 1] });
  }
  while (i < n) ops.push({ t: '-', a: ++i, s: a[i - 1] });
  while (j < m) ops.push({ t: '+', b: ++j, s: b[j - 1] });
  return ops;
}
function hunks(ops, ctx = 3) { // keep changed lines plus 3 lines of context, like GitHub
  const keep = ops.map(() => false);
  ops.forEach((o, i) => { if (o.t !== ' ') for (let k = Math.max(0, i - ctx); k <= Math.min(ops.length - 1, i + ctx); k++) keep[k] = true; });
  const out = []; let cur = null;
  ops.forEach((o, i) => { if (keep[i]) { if (!cur) out.push(cur = { first: o, ops: [] }); cur.ops.push(o); } else cur = null; });
  return out;
}
function pathAt(lines, i) { // enclosing keys of line i, from the indentation of the dump
  const out = [], indent = s => /^\s*/.exec(s || '')[0].length; let ind = Infinity;
  for (let j = i, min = indent(lines[i]); j >= 0; j--) { // inside a script? start from the setting that owns it
    if (indent(lines[j]) >= min && j !== i) continue;
    min = indent(lines[j]); if (/: \|$/.test(lines[j] || '') && j !== i) { i = j; break; }
    if (!min) break;
  }
  for (let j = i; j >= 0 && ind > 0; j--) {
    const m = /^(\s*)(?:- )?([^\s:]+):(?: |$)/.exec(lines[j] || ''); if (!m || m[1].length >= ind) continue;
    ind = m[1].length; if (m[2] !== '(inside)') out.unshift(m[2]);
  }
  return out.join(' › ');
}
function fileRows(ops, A = [], B = []) {
  const hs = hunks(ops); let uni = '', spl = '';
  for (const h of hs) {
    const a0 = h.ops.find(o => o.a)?.a || 0, b0 = h.ops.find(o => o.b)?.b || 0;
    const c = h.ops.find(o => o.t !== ' ') || h.ops[0], where = !A.length || !B.length ? '' : c.b ? pathAt(B, c.b - 1) : pathAt(A, c.a - 1); // whole box added/removed: no single setting
    const head = `@@ -${a0},${h.ops.filter(o => o.t !== '+').length} +${b0},${h.ops.filter(o => o.t !== '-').length} @@` + (where ? ` <b>${esc(where)}</b>` : '');
    uni += `<tr class="hunk"><td class="num"></td><td class="num"></td><td class="code">${head}</td></tr>`;
    spl += `<tr class="hunk"><td class="num"></td><td class="code" colspan="3">${head}</td></tr>`;
    for (const o of h.ops) {
      const cls = o.t === '+' ? 'add' : o.t === '-' ? 'del' : '';
      uni += `<tr class="${cls}"><td class="num">${o.a || ''}</td><td class="num">${o.b || ''}</td><td class="code"><span class="sign">${o.t}</span>${esc(o.s)}</td></tr>`;
    }
    for (let i = 0; i < h.ops.length;) { // split view: pair a run of deletions with the following additions
      if (h.ops[i].t === ' ') { const o = h.ops[i++]; spl += `<tr><td class="num">${o.a}</td><td class="code">${esc(o.s)}</td><td class="num">${o.b}</td><td class="code">${esc(o.s)}</td></tr>`; continue; }
      const del = [], add = [];
      while (i < h.ops.length && h.ops[i].t === '-') del.push(h.ops[i++]);
      while (i < h.ops.length && h.ops[i].t === '+') add.push(h.ops[i++]);
      for (let k = 0; k < Math.max(del.length, add.length); k++) {
        const d = del[k], a = add[k];
        spl += `<tr><td class="num ${d ? 'del' : 'empty'}">${d ? d.a : ''}</td><td class="code ${d ? 'del' : 'empty'}">${d ? esc(d.s) : ''}</td>` +
          `<td class="num ${a ? 'add' : 'empty'}">${a ? a.b : ''}</td><td class="code ${a ? 'add' : 'empty'}">${a ? esc(a.s) : ''}</td></tr>`;
      }
    }
  }
  return { uni, spl };
}
const friendly = t => String(t).replace(/\bLive\b/g, 'Running app').replace('Local package', 'Your package file').replace(BASE, `Merged (${BASE})`);
function filesOf(d) { // one "file" per changed component, plus form settings and model/access
  const files = [], inside = p => `(inside): ${p || 'form root'}`;
  d.added.forEach(c => files.push({ status: 'added', type: c.type, name: c.name, id: c.id, a: [], b: [inside(c.parent), ...dumpY(c.props)] }));
  d.removed.forEach(c => files.push({ status: 'removed', type: c.type, name: c.name, id: c.id, a: dumpY(c.props), b: [] }));
  d.changed.forEach(({ c, o, ch }) => {
    const mv = ch.find(x => x.k === '(moved)');
    files.push({ status: mv && ch.length === 1 ? 'moved' : 'changed', type: c.type, name: c.name, id: c.id, paths: ch.filter(x => x.k !== '(moved)').map(x => hint(x.k)),
      a: [inside(mv ? mv.from : c.parentName), ...dumpY(o.props)], b: [inside(mv ? mv.to : c.parentName), ...dumpY(c.props)] });
  });
  if (d.settings.length) files.push({ status: 'changed', type: 'formSettings', name: 'Form settings', id: 'formSettings', paths: d.settings.map(x => hint(x.k)), a: dumpY(d.settingsA), b: dumpY(d.settingsB) });
  if (d.meta.length) files.push({ status: 'changed', type: 'formMeta', name: 'Model, access and permissions', id: 'meta', warn: 'UpdateMarkup clears these if they are left out', a: dumpY(d.metaA), b: dumpY(d.metaB) });
  return files.map(f => { const ops = lineDiff(f.a, f.b); return { ...f, ops, A: f.a, B: f.b, plus: ops.filter(o => o.t === '+').length, minus: ops.filter(o => o.t === '-').length }; });
}
const stat = (p, m) => { const t = p + m || 1, g = Math.round(5 * p / t), r = Math.min(5 - g, Math.round(5 * m / t)); return `<span class="stat"><b class="p">+${p}</b> <b class="m">−${m}</b> ${'<i class="g"></i>'.repeat(g)}${'<i class="r"></i>'.repeat(r)}${'<i></i>'.repeat(5 - g - r)}</span>`; };
const PILL = { added: ['Added', 'pg'], removed: ['Removed', 'pr'], changed: ['Changed', 'py'], moved: ['Moved', 'pb'] };
function page() {
  const tone = { ok: 'g', good: 'g', warn: 'y', bad: 'r', muted: 'n', busy: 'r', saved: 'y', free: 'g', error: 'n' };
  let body = '', nav = '', fileNo = 0;
  if (R.places.length) body += `<h2>Where this form lives</h2><div class="cards">${R.places.map(p => `<div class="card"><div class="lbl"><i class="dot ${tone[p.tone]}"></i>${esc(p.label)}</div><div class="where">${esc(p.where)}</div><div class="txt">${esc(p.text)}</div></div>`).join('')}</div>`;
  if (R.recs.length) body += `<div class="merge ${R.recs.some(r => r.tone === 'bad') ? 'r' : R.recs.every(r => r.tone === 'good') ? 'g' : 'y'}"><h2>What to do next</h2><ul>${R.recs.map(r => `<li><span class="ic ${tone[r.tone]}">${r.tone === 'good' ? '✓' : r.tone === 'bad' ? '!' : '•'}</span>${esc(r.text)}</li>`).join('')}</ul></div>`;
  if (R.busy.length) {
    body += `<table class="grid"><thead><tr><th>Form</th><th>Verdict</th><th>Servers</th><th>Unmerged branch work</th></tr></thead><tbody>${R.busy.map(b => {
      const v = b.rows.some(r => r.state === 'busy') ? ['Someone is editing it', 'r'] : b.branches.length ? ['Work in progress on a branch', 'y'] : b.rows.every(r => r.state === 'error') ? ['Not checked', 'n'] : ['Free to work on', 'g'];
      return `<tr><td><b>${esc(b.name)}</b><div class="muted">${esc(b.module)}</div></td><td><span class="pill p${v[1]}">${v[0]}</span></td>` +
        `<td>${b.rows.map(r => `<div><i class="dot ${tone[r.state]}"></i><b>${esc(r.server)}</b> ${esc(r.text)}</div>`).join('')}</td>` +
        `<td>${b.branches.length ? b.branches.map(x => { const m = /^(\S+) \((.*)\)$/.exec(x) || [, x, '']; return `<div class="br"><b>${esc(m[1])}</b><div class="muted">${esc(m[2])}</div></div>`; }).join('') : '<span class="muted">None</span>'}` +
        `${(b.clashes || []).map(c => `<div class="clash"><span class="ic r">!</span>${esc(c)}</div>`).join('')}</td></tr>`;
    }).join('')}</tbody></table><p class="muted">Only saves leave a trace. Someone with a form open who has not saved yet will not show here.</p>`;
  }
  for (const s of R.recent) body += `<h2>${esc(s.server)}</h2>${s.error ? `<p class="muted">${esc(s.error)}</p>` : !s.items.length ? '<p class="muted">Nothing changed in this window.</p>' :
    `<table class="grid"><thead><tr><th>When</th><th>Item</th><th>Type</th><th>What happened</th></tr></thead><tbody>${s.items.map(x => `<tr><td class="nowrap">${esc(x.when.replace('T', ' ').slice(0, 16))}<div class="muted">${esc(ago(x.when))}</div></td><td><b>${esc(x.name)}</b></td><td>${esc(human(x.type))}</td><td><i class="dot ${tone[x.state]}"></i>${esc(x.how)}</td></tr>`).join('')}</tbody></table>`}`;
  if (R.history.length) body += `<details class="hist"><summary>Save history on the running app (${R.history.length})</summary><ol>${R.history.map(h => `<li><b>v${esc(h.v)}</b> <span class="muted">${esc(String(h.t).replace('T', ' ').slice(0, 16))} · ${esc(ago(h.t))}</span> ${h.imp ? '<span class="pill pn">import</span>' : '<span class="pill pb">designer</span>'} ${esc(h.what)}</li>`).join('')}</ol></details>`;
  for (const { title, d } of R.diffs) {
    const [A, B] = friendly(title).split(/\s*->\s*/);
    const files = d.same ? [] : filesOf(d), P = files.reduce((s, f) => s + f.plus, 0), M = files.reduce((s, f) => s + f.minus, 0);
    body += `<section class="cmp"><div class="cmphead"><h2>${esc(A)} <span class="arrow">→</span> ${esc(B)}</h2>` +
      (d.same ? `<span class="pill pg">No differences</span></div><p class="muted">Both have exactly the same components and settings.</p></section>` :
        `<span class="muted">${files.length} changed ${files.length === 1 ? 'component' : 'components'} · </span>${stat(P, M)}</div><p class="muted">Red lines are only in <b>${esc(A)}</b>; green lines are only in <b>${esc(B)}</b>.</p>`);
    if (d.same) continue;
    nav += `<div class="navh">${esc(A)} → ${esc(B)}</div>`;
    for (const f of files) {
      const idn = `f${++fileNo}`, rows = fileRows(f.ops, f.A, f.B), [pl, pc] = PILL[f.status];
      nav += `<a href="#${idn}"><span class="pill ${pc} sm">${pl[0]}</span>${esc(f.name || f.id)}<span class="muted"> ${f.type.startsWith('form') ? '' : esc(human(f.type))}</span></a>`;
      body += `<div class="file" id="${idn}"><div class="fh" onclick="this.parentNode.classList.toggle('closed')"><span class="chev">▾</span>` +
        `<span class="pill ${pc}">${pl}</span><b>${esc(f.name || f.id)}</b><span class="muted">${f.type.startsWith('form') ? '' : `${esc(human(f.type))} · ${esc(f.id)}`}</span>${f.warn ? `<span class="pill pr">${esc(f.warn)}</span>` : ''}<span class="sp"></span>${stat(f.plus, f.minus)}</div>` +
        (f.paths?.length ? `<div class="paths">Changed: ${f.paths.map(p => `<code>${esc(p)}</code>`).join(', ')}</div>` : '') + `<div class="fb"><table class="d uni">${rows.uni}</table><table class="d spl"><colgroup><col class="cn"><col><col class="cn"><col></colgroup>${rows.spl}</table></div></div>`;
    }
    body += '</section>';
  }
  const legend = R.diffs.length ? `<details class="help"><summary>New here? How to read this page</summary><ul>
    <li><b>Running app</b>: the form your backend serves right now (what users see).</li>
    <li><b>Your package file</b>: the newest <code>.shaconfig</code> export in your working copy that contains this form.</li>
    <li><b>Merged (${esc(BASE)})</b>: the newest package for this form that is already merged.</li>
    <li>Each box is one component of the form, written out one setting per line. <span class="add">Green</span> lines were added, <span class="del">red</span> lines were removed; a changed setting shows as one red and one green line.</li>
    <li><b>(inside)</b> is the component's parent, so a moved component shows that line changing.</li>
    <li>Click a box header to fold it. Use <b>Split</b> to see old and new side by side.</li></ul></details>` : '';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(R.title || 'Form diff')}</title><meta name="claude:search" content="A GitHub-style review page for Shesha form configuration changes. Each changed form component is a box with red and green lines, showing which settings changed, plus warnings about clashes with other open branches."><style>${CSS}</style></head>
<body class="uni-on"><header><div class="wrap"><div class="kicker">Shesha form diff · generated ${esc(new Date().toLocaleString())}</div><h1>${esc(R.title || 'Form diff')}</h1><div class="muted">${esc(R.sub)}</div></div></header>
<div class="wrap">${legend}${R.diffs.some(x => !x.d.same) ? `<div class="toolbar"><div class="seg"><button id="bu" class="on" onclick="mode('uni')">Unified</button><button id="bs" onclick="mode('spl')">Split</button></div><button onclick="document.querySelectorAll('.file').forEach(f=>f.classList.add('closed'))">Collapse all</button><button onclick="document.querySelectorAll('.file').forEach(f=>f.classList.remove('closed'))">Expand all</button></div>` : ''}
<div class="layout">${nav ? `<nav>${nav}</nav>` : ''}<main>${body}</main></div></div>
<script>function mode(m){document.body.className=m+'-on';bu.classList.toggle('on',m==='uni');bs.classList.toggle('on',m==='spl');}</script></body></html>`;
}
const CSS = `
:root{--fg:#1f2328;--mut:#656d76;--bd:#d0d7de;--bg2:#f6f8fa;--addb:#e6ffec;--addn:#ccffd8;--delb:#ffebe9;--deln:#ffd7d5;--hunk:#ddf4ff;--g:#1a7f37;--r:#cf222e;--y:#9a6700;--b:#0969da}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;color:var(--fg);background:#fff}
.wrap{max-width:1280px;margin:0 auto;padding:0 24px}header{background:var(--bg2);border-bottom:1px solid var(--bd);padding:20px 0;margin-bottom:16px}
h1{font-size:24px;margin:2px 0 4px;font-weight:600}h2{font-size:16px;margin:20px 0 10px;font-weight:600}.kicker{font-size:12px;color:var(--mut)}.muted{color:var(--mut)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}.card{border:1px solid var(--bd);border-radius:6px;padding:12px}
.card .lbl{font-weight:600}.card .where{font:12px ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--mut);word-break:break-all;margin:4px 0}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle;background:#8c959f}.dot.g{background:var(--g)}.dot.r{background:var(--r)}.dot.y{background:#d4a72c}
.merge{border:1px solid var(--bd);border-left:4px solid #d4a72c;border-radius:6px;padding:4px 16px 8px;margin:16px 0}.merge.g{border-left-color:var(--g)}.merge.r{border-left-color:var(--r)}
.merge ul{list-style:none;padding:0;margin:0}.merge li{padding:6px 0;display:flex;gap:10px}.ic{flex:none;width:20px;height:20px;border-radius:50%;color:#fff;font-size:12px;font-weight:700;display:grid;place-items:center;background:#d4a72c}.ic.g{background:var(--g)}.ic.r{background:var(--r)}
.pill{display:inline-block;font-size:12px;font-weight:500;line-height:18px;padding:0 7px;border-radius:2em;border:1px solid transparent;margin-right:8px;white-space:nowrap}
.pg{color:var(--g);background:#dafbe1;border-color:#4ac26b66}.pr{color:var(--r);background:#ffebe9;border-color:#ff818266}.py{color:var(--y);background:#fff8c5;border-color:#d4a72c66}.pb{color:var(--b);background:#ddf4ff;border-color:#54aeff66}.pn{color:var(--mut);background:var(--bg2);border-color:var(--bd)}.pill.sm{padding:0 5px;margin-right:6px}
.toolbar{display:flex;gap:8px;align-items:center;margin:12px 0;position:sticky;top:0;background:#fff;padding:8px 0;z-index:3;border-bottom:1px solid var(--bd)}
button{font:inherit;font-size:12px;padding:3px 12px;border:1px solid var(--bd);border-radius:6px;background:var(--bg2);cursor:pointer}.seg{display:flex}.seg button{border-radius:0}.seg button:first-child{border-radius:6px 0 0 6px}.seg button:last-child{border-radius:0 6px 6px 0;margin-left:-1px}button.on{background:#fff;font-weight:600}
.layout{display:flex;gap:16px;align-items:flex-start}nav{width:260px;flex:none;position:sticky;top:56px;max-height:calc(100vh - 70px);overflow:auto;font-size:13px;border:1px solid var(--bd);border-radius:6px;padding:6px 0}
nav a{display:block;padding:3px 12px;color:var(--fg);text-decoration:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}nav a:hover{background:var(--bg2)}.navh{font-weight:600;font-size:12px;color:var(--mut);padding:8px 12px 2px}
main{flex:1;min-width:0}.cmphead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--bd);margin-top:20px}.cmphead h2{margin:8px 0}.arrow{color:var(--mut)}
.file{border:1px solid var(--bd);border-radius:6px;margin:12px 0;overflow:hidden}.fh{display:flex;align-items:center;gap:8px;background:var(--bg2);padding:8px 12px;border-bottom:1px solid var(--bd);cursor:pointer}
.fh b{font:600 13px ui-monospace,SFMono-Regular,Consolas,monospace}.sp{flex:1}.chev{color:var(--mut);transition:transform .15s}.closed .chev{transform:rotate(-90deg)}.closed .fb{display:none}.closed .fh{border-bottom:0}
.stat{font-size:12px;white-space:nowrap}.stat .p{color:var(--g)}.stat .m{color:var(--r)}.stat i{display:inline-block;width:8px;height:8px;margin-left:1px;background:#d0d7de}.stat i.g{background:var(--g)}.stat i.r{background:var(--r)}
.fb{overflow-x:auto}table.d{width:100%;border-collapse:collapse;font:12px/20px ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",monospace;table-layout:fixed}
.d td{padding:0 10px;vertical-align:top}.d .num{width:50px;text-align:right;color:var(--mut);user-select:none;padding:0 8px}.d .code{white-space:pre-wrap;word-break:break-all}.d col.cn{width:50px}
.d tr.add td,.d td.add{background:var(--addb)}.d tr.add td.num,.d td.num.add{background:var(--addn)}.d tr.del td,.d td.del{background:var(--delb)}.d tr.del td.num,.d td.num.del{background:var(--deln)}.d td.empty{background:var(--bg2)}
.d tr.hunk td{background:var(--hunk);color:var(--mut)}.sign{display:inline-block;width:14px;margin-left:-4px;user-select:none}
.uni-on .spl,.spl-on .uni{display:none}
table.grid{width:100%;border-collapse:collapse;border:1px solid var(--bd);border-radius:6px;overflow:hidden}.grid th{background:var(--bg2);text-align:left;font-size:12px;padding:8px 12px;border-bottom:1px solid var(--bd)}
.grid td{padding:10px 12px;border-top:1px solid var(--bd);vertical-align:top}.grid td div{margin:2px 0}.br{margin-bottom:6px!important}.paths{padding:6px 12px;border-bottom:1px solid var(--bd);font-size:13px;background:#fff8c5}.paths code{font-size:12px}.file.closed .paths{display:none}
.clash{margin-top:8px!important;padding:8px 10px;border-radius:6px;background:var(--rbg,#ffebe9);font-size:13px;line-height:1.45}.br b{font:600 12px ui-monospace,SFMono-Regular,Consolas,monospace}.br .muted{font-size:12px}.nowrap{white-space:nowrap}
details.help,details.hist{border:1px solid var(--bd);border-radius:6px;padding:8px 14px;margin:12px 0;background:#fff}details summary{cursor:pointer;font-weight:600}
.help .add{background:var(--addn);padding:0 4px}.help .del{background:var(--deln);padding:0 4px}.hist ol{list-style:none;padding:0}.hist li{padding:3px 0}
code{font:12px ui-monospace,SFMono-Regular,Consolas,monospace;background:var(--bg2);padding:1px 4px;border-radius:4px}
@media (max-width:900px){nav{display:none}}`;


module.exports = { writeHtml };
