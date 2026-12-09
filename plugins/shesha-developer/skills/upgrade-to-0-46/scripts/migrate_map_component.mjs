#!/usr/bin/env node
/**
 * Rewrites Enterprise `map` components (Leaflet, removed in @shesha-io/enterprise 8) as
 * `mapBoundary` components (Mapbox GL), which absorbed every `map` feature.
 *
 * Usage:
 *   node migrate_map_component.mjs <path>... [--access-token <token>] [--write] [--out <dir>]
 *                                  [--all-versions] [--json]
 *
 *   <path>          form JSON files, .shaconfig packages, or directories containing either
 *   --access-token  Mapbox public token written to every migrated component that has none.
 *                   Without it the component is migrated but flagged NEEDS_TOKEN and will not render.
 *   --write         rewrite form JSON files in place. Packages are never edited (ship a new one).
 *   --out <dir>     write each migrated form to <dir>/<Module>/form/<name>.json, ready to package
 *                   or import. Works for both JSON files and .shaconfig entries.
 *   --all-versions  report every package copy of a form, not only the newest (packages sort by name,
 *                   which carries the export timestamp).
 *   --json          machine-readable report.
 *
 * Accepted JSON shapes: a package entry ({ Markup: string|object, ... }), a form DTO
 * ({ markup: string|object, ... }), or bare markup ({ components: [...] }). The shape, and whether
 * Markup was a string, is preserved on output.
 *
 * Also reports `mapBoundary` components with no access token (and fills them when --access-token is
 * given), so a rerun is the verification step.
 *
 * Exit codes: 0 nothing left to do; 1 a safety assertion failed (nothing written for that form);
 * 2 components still need attention (report mode, or NEEDS_TOKEN).
 *
 * Node standard library only.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const BREAKPOINTS = ['desktop', 'tablet', 'mobile'];

// ── args ─────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opts = { paths: [], write: false, json: false, out: null, token: null };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--write') opts.write = true;
  else if (a === '--json') opts.json = true;
  else if (a === '--out') opts.out = argv[++i];
  else if (a === '--access-token') opts.token = argv[++i];
  else if (a === '--all-versions') opts.allVersions = true;
  else if (a.startsWith('--')) fail(`unknown option ${a}`);
  else opts.paths.push(a);
}
if (!opts.paths.length) fail('usage: node migrate_map_component.mjs <path>... [--access-token <t>] [--write] [--out <dir>] [--json]');

function fail(msg) { console.error(msg); process.exit(1); }

// ── transform ────────────────────────────────────────────────────────────────────────────────
const isComponent = (o) => o && typeof o === 'object' && !Array.isArray(o) && typeof o.id === 'string' && typeof o.type === 'string';
// The Leaflet map read a unitless width as % and a unitless height as vh, defaulting to 100% x
// 100vh at zoom 6. mapBoundary's own defaults (500px, zoom 15) would visibly change the page.
const MAP_DEFAULTS = { width: '100%', height: '100vh', zoom: 6 };
const withUnit = (v, unit) => {
  const s = String(v).trim();
  return /^\d+(\.\d+)?$/.test(s) ? `${s}${unit}` : s;
};
const hasValue = (v) => v != null && String(v).trim() !== '';
// Derived, not random: the copies of one component must stay identical, and reruns reproducible.
const contentIdFor = (componentId) => crypto.createHash('sha256').update(`${componentId}:content`).digest('base64url').slice(0, 21);

/** Returns { component, notes } — a new mapBoundary built from one map component. */
function toMapBoundary(src) {
  const c = structuredClone(src);
  const notes = [];
  c.type = 'mapBoundary';
  // mapBoundary upgrades settings through its own migrator chain (dimensions, zoom 15 default,
  // streets-v12 style, ...). A version carried over from `map` would skip those steps.
  delete c.version;

  if (c.zoomLevel == null) {
    const z = Number(c.defaultZoom);
    if (hasValue(c.defaultZoom) && Number.isFinite(z)) c.zoomLevel = z;
    else {
      if (hasValue(c.defaultZoom)) notes.push(`defaultZoom "${c.defaultZoom}" is not a number; using the map default ${MAP_DEFAULTS.zoom}`);
      c.zoomLevel = MAP_DEFAULTS.zoom;
    }
  }
  delete c.defaultZoom;

  if (c.mapType === 'single') c.mapType = 'singlePoint';
  else if (c.mapType == null) notes.push('mapType unset; set singlePoint or layers to match what the map showed');
  else if (!['singlePoint', 'layers'].includes(c.mapType)) notes.push(`unknown mapType "${c.mapType}" kept`);

  if ('color' in c) {
    if (c.iconColor === undefined) c.iconColor = c.color;
    delete c.color;
  }
  if (c.customIcon === false && c.icon) {
    notes.push(`icon "${c.icon}" dropped: customIcon was off, so map never showed it`);
    delete c.icon;
  }
  delete c.customIcon;

  const dims = {
    width: hasValue(c.width) ? withUnit(c.width, '%') : MAP_DEFAULTS.width,
    height: hasValue(c.height) ? withUnit(c.height, 'vh') : MAP_DEFAULTS.height,
  };
  for (const bp of BREAKPOINTS) {
    const block = c[bp] && typeof c[bp] === 'object' ? c[bp] : {};
    // Explicit per-breakpoint values win over the legacy top-level ones.
    c[bp] = { ...block, dimensions: { ...dims, ...(block.dimensions || {}) } };
  }
  delete c.height;
  delete c.width;

  if (Array.isArray(c.layers)) {
    c.layers = c.layers.map((l) => {
      const layer = { ...l };
      if ('visible' in layer) {
        if (layer.isHidden === undefined) layer.isHidden = layer.visible === false;
        delete layer.visible;
      }
      if (typeof layer.iconSize === 'number') layer.iconSize = String(layer.iconSize);
      // Drag-and-drop bookkeeping from the old layers editor.
      delete layer.chosen;
      delete layer.selected;
      return layer;
    });
  }

  if (!c.accessToken) {
    if (opts.token) c.accessToken = opts.token;
    else notes.push('NEEDS_TOKEN: mapBoundary requires a Mapbox access token and renders nothing without one');
  }
  if (!c.content || typeof c.content !== 'object') c.content = { id: contentIdFor(c.id), components: [] };
  if (c.hideLabel === undefined) c.hideLabel = true;

  return { component: c, notes };
}

/**
 * Walks any JSON value, replacing map components in place. Older forms hold the same component
 * under both `components` and `content.components` / `columns[i].components`, so every copy is
 * migrated and findings are grouped by component id.
 */
function migrateMarkup(markup) {
  const byId = new Map();
  const walk = (node) => {
    if (Array.isArray(node)) {
      node.forEach((child, i) => {
        const isMap = isComponent(child) && child.type === 'map';
        // A mapBoundary without a token renders nothing: report it, and fill it when a token is given.
        const isTokenless = isComponent(child) && child.type === 'mapBoundary' && !child.accessToken;
        if (isMap || isTokenless) {
          let component = child;
          let notes;
          if (isMap) ({ component, notes } = toMapBoundary(child));
          else if (opts.token) { component = { ...child, accessToken: opts.token }; notes = ['accessToken filled']; }
          else notes = ['NEEDS_TOKEN: mapBoundary has no Mapbox access token and renders nothing'];
          node[i] = component;
          const seen = byId.get(child.id);
          if (seen) seen.copies++;
          else byId.set(child.id, { id: child.id, from: child.type, propertyName: child.propertyName, mapType: component.mapType, layers: component.layers?.length ?? 0, copies: 1, notes });
          walk(component);
        } else walk(child);
      });
    } else if (node && typeof node === 'object') {
      for (const v of Object.values(node)) walk(v);
    }
  };
  walk(markup);
  return [...byId.values()];
}

/** Ids and component count must be unchanged, and no `map` may remain. */
function assertSafe(before, after) {
  const collect = (n, acc = []) => {
    if (Array.isArray(n)) n.forEach((x) => collect(x, acc));
    else if (n && typeof n === 'object') {
      if (isComponent(n)) acc.push(n);
      Object.values(n).forEach((x) => collect(x, acc));
    }
    return acc;
  };
  const b = collect(before);
  const a = collect(after);
  const problems = [];
  // Each migrated map gains one non-component child (content); components themselves are 1:1.
  const ids = (list) => list.map((x) => x.id).sort().join('|');
  if (ids(b) !== ids(a)) problems.push(`component ids changed (${b.length} -> ${a.length})`);
  if (a.some((x) => x.type === 'map')) problems.push('a map component is still present');
  return problems;
}

// ── form documents ───────────────────────────────────────────────────────────────────────────
/** Splits a parsed JSON document into { markup, rebuild(markup) } preserving its shape. */
function openForm(doc) {
  for (const key of ['Markup', 'markup']) {
    if (doc && typeof doc === 'object' && key in doc) {
      const wasString = typeof doc[key] === 'string';
      const markup = wasString ? JSON.parse(doc[key]) : doc[key];
      return { markup, rebuild: (m) => ({ ...doc, [key]: wasString ? JSON.stringify(m) : m }) };
    }
  }
  return { markup: doc, rebuild: (m) => m };
}

function formName(doc, fallback) {
  const module = doc?.ModuleName ?? doc?.moduleName ?? doc?.module ?? 'UnknownModule';
  const name = doc?.Name ?? doc?.name ?? path.basename(fallback, '.json');
  return { module, name };
}

// ── minimal read-only ZIP reader (stored + deflate) ──────────────────────────────────────────
function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt central directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    entries.push({
      name,
      read() {
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        const raw = buf.subarray(start, start + size);
        if (method === 0) return raw;
        if (method === 8) return zlib.inflateRawSync(raw);
        throw new Error(`unsupported zip method ${method} for ${name}`);
      },
    });
  }
  return entries;
}

// ── driver ───────────────────────────────────────────────────────────────────────────────────
const report = [];
let status = 0;

function writeOut(doc, label) {
  const { module, name } = formName(doc, label);
  const target = path.join(opts.out, module, 'form', `${name}.json`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(doc, null, 2)); // UTF-8, no BOM
  return target;
}

function processDoc(text, label, { inPlace }) {
  let doc;
  try { doc = JSON.parse(text.replace(/^﻿/, '')); } catch { return; }
  const { markup, rebuild } = openForm(doc);
  const before = structuredClone(markup);
  const findings = migrateMarkup(markup);
  if (!findings.length) return;

  const entry = { source: label, form: formName(doc, label), findings, written: [] };
  const problems = assertSafe(before, markup);
  if (problems.length) {
    entry.error = problems;
    status = 1;
    report.push(entry);
    return;
  }
  const migrated = rebuild(markup);
  if (inPlace && opts.write) {
    fs.writeFileSync(label, JSON.stringify(migrated, null, 2));
    entry.written.push(label);
  }
  if (opts.out) entry.written.push(writeOut(migrated, label));
  const needsToken = findings.some((f) => f.notes.some((n) => n.startsWith('NEEDS_TOKEN')));
  if (!entry.written.length || needsToken) status = Math.max(status, 2);
  report.push(entry);
}

// Package form entries keyed by `<entry path>`; the newest package wins unless --all-versions.
const packaged = new Map();

function collect(p) {
  const stat = fs.statSync(p);
  if (stat.isDirectory()) {
    for (const child of fs.readdirSync(p)) {
      if (child === 'node_modules' || child === 'bin' || child === 'obj' || child.startsWith('.')) continue;
      collect(path.join(p, child));
    }
  } else if (p.endsWith('.shaconfig')) {
    let entries;
    try { entries = readZip(p); } catch (e) { report.push({ source: p, error: [e.message] }); status = 1; return; }
    for (const e of entries) {
      if (!/\/form\/[^/]+\.json$/i.test(e.name)) continue;
      const key = e.name.toLowerCase();
      const item = { pkg: p, entry: e };
      if (opts.allVersions) packaged.set(`${p}!${key}`, item);
      else {
        const prev = packaged.get(key);
        if (!prev || path.basename(p) > path.basename(prev.pkg)) packaged.set(key, item);
      }
    }
  } else if (p.endsWith('.json')) {
    processDoc(fs.readFileSync(p, 'utf8'), p, { inPlace: true });
  }
}

for (const p of opts.paths) collect(p);
for (const { pkg, entry } of packaged.values()) {
  processDoc(entry.read().toString('utf8'), `${pkg}!${entry.name}`, { inPlace: false });
}

if (opts.json) {
  console.log(JSON.stringify({ status, forms: report }, null, 2));
} else if (!report.length) {
  console.log('No map components, and no mapBoundary without a token.');
} else {
  for (const r of report) {
    console.log(`\n${r.form ? `${r.form.module}/${r.form.name}` : ''}  (${r.source})`);
    if (r.error) { console.log(`  ERROR: ${r.error.join('; ')} — nothing written`); continue; }
    for (const f of r.findings) {
      const copies = f.copies > 1 ? ` (${f.copies} copies in markup)` : '';
      const what = f.from === 'map' ? 'map -> mapBoundary' : 'mapBoundary       ';
      console.log(`  ${what}  id=${f.id} property=${f.propertyName ?? '-'} mapType=${f.mapType ?? '-'} layers=${f.layers}${copies}`);
      for (const n of f.notes) console.log(`    ! ${n}`);
    }
    for (const w of r.written) console.log(`  wrote ${w}`);
  }
  const total = report.reduce((s, r) => s + (r.findings?.length ?? 0), 0);
  console.log(`\n${total} component(s) in ${report.length} form(s).${opts.write || opts.out ? '' : ' Report only: pass --out or --write to emit migrated forms.'}`);
}
process.exit(status);
