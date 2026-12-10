// Pure helpers: time/text formatting, zip reading, the form model and the component-level diff.
const zlib = require('zlib');
const host = u => { const h = u.replace(/^https?:\/\//, '').split(/[.:/]/)[0]; return /^(localhost|127)/.test(h) ? 'local' : (h.match(/(dev|qa|uat|staging|prod)$/) || [h])[0]; };
// ---------- helpers ----------
function ago(d) {
  if (!d) return '?';
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 90) return `${Math.round(s)}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
const stable = v => Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stable(v[k])).join(',')}}` : JSON.stringify(v);
const txt = v => v === undefined ? '(none)' : (typeof v === 'string' ? v : JSON.stringify(v)).replace(/\s*\n\s*/g, ' ⏎ ');
const short = (v, from = 0) => { const s = txt(v); return (from ? '...' : '') + (s.length - from > 70 ? s.slice(from, from + 67) + '...' : s.slice(from)); };
// Show both values from just before their first difference, so long scripts show what changed.
const pairText = (a, b) => { const x = txt(a), y = txt(b); let i = 0; while (i < x.length && x[i] === y[i]) i++; const f = i > 40 ? i - 20 : 0; return `${short(a, f)} -> ${short(b, f)}`; };

// Minimal zip reader (stored + deflate), enough for .shaconfig packages.
function zipEntries(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip');
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out = [];
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28),
      xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), lo = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl);
    out.push({ name, read: () => { const d = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28); const raw = buf.subarray(d, d + size); return (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8').replace(/^﻿/, ''); } });
    p += 46 + nl + xl + cl;
  }
  return out;
}
const entryReFor = (MODULE, NAME) => new RegExp(`(^|[\\\\/])${MODULE.replace(/\./g, '\\.')}[\\\\/]form[\\\\/]${NAME.replace(/\./g, '\\.')}\\.json$`, 'i');
function formFromPackage(buf, MODULE, NAME) {
  const entryRe = entryReFor(MODULE, NAME);
  let e, j; try { e = zipEntries(buf).find(x => entryRe.test(x.name)); if (e) j = JSON.parse(e.read()); } catch { return null; } // a broken package is skipped, not fatal
  if (!e) return null;
  return { id: j.Id, markup: j.Markup, modelType: j.ModelType, access: j.Access, permissions: j.Permissions };
}

// ---------- form model + diff ----------
const hasComp = v => Array.isArray(v) ? v.some(x => x && typeof x === 'object' && (x.type && x.id || hasComp(x))) :
  v && typeof v === 'object' ? Object.values(v).some(hasComp) : false;
function flatten(markup) {
  const m = typeof markup === 'string' ? JSON.parse(markup) : markup; const comps = new Map();
  const walk = (v, parent) => {
    if (Array.isArray(v)) return v.forEach(x => walk(x, parent));
    if (!v || typeof v !== 'object') return;
    if (v.id && v.type) {
      const props = {}, kids = [];
      for (const [k, x] of Object.entries(v)) if (hasComp(x)) kids.push(x); else if (!(k === 'components' && Array.isArray(x)) && k !== 'parentId') props[k] = x; // child lists show up as add/remove/move
      comps.set(v.id, { id: v.id, type: v.type, name: [v.propertyName, v.componentName, v.label].find(x => typeof x === 'string' && x) || '' /* old forms keep label as an object */, parent, props });
      kids.forEach(x => walk(x, v.id));
    } else Object.values(v).forEach(x => walk(x, parent));
  };
  walk(m.components, null);
  return { comps, settings: m.formSettings || {} };
}
// Walk into nested objects/arrays so a change names its exact setting (desktop.hidden, permanentFilter.and[1]), not just the top key.
function leafDiff(a, b, p, out = []) {
  const obj = x => x && typeof x === 'object';
  if (stable(a) === stable(b)) return out;
  if (!obj(a) || !obj(b) || Array.isArray(a) !== Array.isArray(b)) { out.push({ k: p, from: a, to: b }); return out; }
  const keys = Array.isArray(a) ? [...Array(Math.max(a.length, b.length)).keys()] : [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const k of keys) leafDiff(a[k], b[k], Array.isArray(a) ? `${p}[${k}]` : `${p}.${k}`, out);
  return out;
}
const HINT = { permanentFilter: 'query builder', filters: 'query builder', hidden: 'hide', editMode: 'edit mode' }; // designer names for common keys
const hint = k => { const h = HINT[String(k).match(/(\w+)(?:\[\d+\])*$/)?.[1]] || HINT[String(k).split(/[.[]/)[0]]; return h ? `${k} (${h})` : k; };
const pick = f => ({ modelType: f.modelType ?? null, access: f.access ?? null, permissions: f.permissions ?? null });
function diffForms(a, b) { // a = older/reference, b = newer/compared
  const A = flatten(a.markup), B = flatten(b.markup), d = { added: [], removed: [], changed: [], settings: [], meta: [] };
  const nm = id => { const c = B.comps.get(id) || A.comps.get(id); return c ? c.name || id : 'root'; }; // parents by name
  for (const [id, c] of B.comps) if (!A.comps.has(id)) d.added.push({ ...c, parent: nm(c.parent) });
  for (const [id, c] of A.comps) if (!B.comps.has(id)) d.removed.push(c);
  for (const [id, c] of B.comps) {
    const o = A.comps.get(id); if (!o) continue;
    const keys = new Set([...Object.keys(o.props), ...Object.keys(c.props)]), ch = [];
    for (const k of keys) leafDiff(o.props[k], c.props[k], k, ch);
    if (o.parent !== c.parent) ch.push({ k: '(moved)', from: nm(o.parent), to: nm(c.parent) });
    if (ch.length) d.changed.push({ c: { ...c, parentName: nm(c.parent) }, o, ch });
  }
  for (const k of new Set([...Object.keys(A.settings), ...Object.keys(B.settings)]))
    leafDiff(A.settings[k], B.settings[k], k, d.settings);
  for (const k of ['modelType', 'access', 'permissions'])
    if (stable(a[k] ?? null) !== stable(b[k] ?? null)) d.meta.push({ k, from: a[k], to: b[k] });
  Object.assign(d, { settingsA: A.settings, settingsB: B.settings, metaA: pick(a), metaB: pick(b) }); // full context for the HTML view
  d.same = !d.added.length && !d.removed.length && !d.changed.length && !d.settings.length && !d.meta.length;
  return d;
}
const summary = d => d.same ? 'identical' : [d.added.length && `+${d.added.length}`, d.removed.length && `-${d.removed.length}`,
  d.changed.length && `~${d.changed.length}`, (d.settings.length || d.meta.length) && 'settings'].filter(Boolean).join(' ') + ' components';
const dur = (v, d) => { const m = /^(\d+)\s*([mhd])$/.exec(v || d); return +m[1] * { m: 60e3, h: 36e5, d: 864e5 }[m[2]]; };
function changedKeys(a, b) { // component ids / settings / meta that differ between two versions of a form
  const d = diffForms(a, b), k = new Map();
  for (const c of d.added) k.set(c.id, c.name || c.type);
  for (const c of d.removed) k.set(c.id, c.name || c.type);
  for (const { c } of d.changed) k.set(c.id, c.name || c.type);
  for (const s of d.settings) k.set('settings:' + s.k, 'form setting ' + s.k);
  for (const m of d.meta) k.set('meta:' + m.k, m.k);
  return k;
}
const names3 = m => { const v = [...m.values()]; return v.slice(0, 3).join(', ') + (v.length > 3 ? ` and ${v.length - 3} more` : ''); };
const esc = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const human = t => String(t || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
// Form entries in a package, as Module/name.
const formsIn = buf => { try { return zipEntries(buf).map(e => /^([^/\\]+)[/\\]form[/\\]([^/\\]+)\.json$/i.exec(e.name)).filter(Boolean).map(m => `${m[1]}/${m[2]}`); } catch { return []; } };
module.exports = { formsIn, ago, stable, txt, short, pairText, zipEntries, entryReFor, formFromPackage, flatten, leafDiff, hint, diffForms, summary, dur, host, changedKeys, names3, esc, human };
