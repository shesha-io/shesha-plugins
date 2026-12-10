// Shesha 0.43 and older: read the local server straight from its DB through sqlcmd.
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const { ago } = require('./core');
let REPO, LOCAL_DB; const init = c => ({ REPO, LOCAL_DB } = c);
let sqlDown = false; // after one failed connection, skip the DB for the rest of the run
function sql(query) { // returns rows of '|'-joined text, or null when the DB is not reachable
  if (sqlDown) return null;
  try {
    const host = path.join(REPO, 'backend/src');
    const cfg = fs.readdirSync(host).map(d => path.join(host, d, 'appsettings.json')).find(f => fs.existsSync(f) && /Web\.Host/.test(f));
    const cs = JSON.parse(fs.readFileSync(cfg, 'utf8').replace(/^﻿/, '')).ConnectionStrings.Default;
    const kv = Object.fromEntries(cs.split(';').filter(Boolean).map(p => { const i = p.indexOf('='); return [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1)]; }));
    const r = spawnSync('sqlcmd', ['-S', kv.server, '-d', kv['initial catalog'] || kv.database, '-U', kv['user id'], '-y', '0', '-b', '-l', '3', '-Q', 'SET NOCOUNT ON; ' + query],
      { encoding: 'utf8', env: { ...process.env, SQLCMDPASSWORD: kv.password } });
    if (r.status !== 0) { if (/Login timeout|network-related|Login failed|TCP Provider/i.test(r.stdout + r.stderr)) sqlDown = true; return null; }
    return r.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  } catch { sqlDown = true; return null; }
}
// Shesha 0.43 and older: no tree-node API, so the local server is read from its DB (one row per version).
let _legacy;
const legacyDb = () => _legacy ??= LOCAL_DB && sql("SELECT CASE WHEN OBJECT_ID('frwk.configuration_items') IS NULL AND OBJECT_ID('dbo.Frwk_ConfigurationItems') IS NOT NULL THEN 'legacy' ELSE 'new' END")?.[0] === 'legacy';
const VSTATUS = { 1: 'Draft', 2: 'Ready', 3: 'Live', 4: 'Cancelled', 5: 'Retired' };
function legacyRows(where, top = 500) { // newest versions first: name|type|module|v|time|status|user|imported
  return (sql(`SELECT TOP ${top} CONCAT(ci.Name, '|', ci.ItemType, '|', m.Name, '|', ci.VersionNo, '|', CONVERT(varchar(23), COALESCE(ci.LastModificationTime, ci.CreationTime), 126), '|', ci.VersionStatusLkp, '|', u.UserName, '|', ci.CreatedByImportId) FROM Frwk_ConfigurationItems ci LEFT JOIN Frwk_Modules m ON m.Id = ci.ModuleId LEFT JOIN AbpUsers u ON u.Id = COALESCE(ci.LastModifierUserId, ci.CreatorUserId) WHERE ci.IsDeleted = 0 AND ${where} ORDER BY COALESCE(ci.LastModificationTime, ci.CreationTime) DESC`) || [])
    .map(l => { const [name, type, module, v, t, s, u, imp] = l.split('|'); return { name, type, module, v, t, s: +s, u, imp: !!imp }; });
}
const q = s => `'${String(s).replace(/'/g, "''")}'`;
function legacyStatus(module, name) {
  const rows = legacyRows(`ci.ItemType = 'form' AND ci.Name = ${q(name)} AND m.Name = ${q(module)}`, 20);
  const dr = rows.find(r => r.s === 1 || r.s === 2), lv = rows.find(r => r.s === 3);
  if (dr) return { text: `${VSTATUS[dr.s]} v${dr.v} open, last change ${ago(dr.t)} by ${dr.u || '?'} (unpublished edits)`, state: 'busy' };
  if (lv) return { text: `Live v${lv.v}, ${ago(lv.t)}, ${lv.imp ? 'package import' : `saved by ${lv.u || '?'}`}`, state: lv.imp ? 'free' : 'saved' };
  return { text: 'form not found in the local DB', state: 'error' };
}
function legacyMarkup(module, name, v) { // read in chunks: sqlcmd cuts long values, and big forms pass 1 MB
  const w = `FROM Frwk_FormConfigurations f JOIN Frwk_ConfigurationItems ci ON ci.Id = f.Id JOIN Frwk_Modules m ON m.Id = ci.ModuleId WHERE ci.IsDeleted = 0 AND ci.ItemType = 'form' AND ci.Name = ${q(name)} AND m.Name = ${q(module)} AND ci.VersionNo = ${+v}`;
  const meta = sql(`SELECT CONCAT(LEN(f.Markup), '|', f.ModelType) ${w}`)?.[0]; if (!meta) return null;
  const [len, modelType] = meta.split('|'); let markup = '';
  for (let i = 0; i < +len; i += 100000) markup += (sql(`SELECT CONCAT('<', REPLACE(REPLACE(SUBSTRING(f.Markup, ${i + 1}, 100000), CHAR(13), ''), CHAR(10), ''), '>') ${w}`) || []).join('').slice(1, -1);
  return { markup, modelType: modelType || null };
}
module.exports = { init, sql, legacyDb, VSTATUS, legacyRows, q, legacyStatus, legacyMarkup };
