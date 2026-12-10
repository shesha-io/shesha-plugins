#!/usr/bin/env node
// Read-only: compares one Shesha 0.46 form across live backend, local .shaconfig packages, the branch and main.
// Usage: node form-diff.js <Module>/<form-name> [--other <backend-url>] [--base origin/main] [--fetch] [--repo <path>] [--json] [--compare <old.shaconfig>,<new.shaconfig>]
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const flag = k => args.includes(k);

const { HOOK_FLAGS, hook } = require('./lib/hook');
if (HOOK_FLAGS.some(flag)) { hook(flag); process.exit(0); }
const { ago, short, pairText, zipEntries, formFromPackage, diffForms, summary, dur, host, hint } = require('./lib/core');
const repo = require('./lib/repo'), legacy = require('./lib/legacy'), server = require('./lib/server'), busy = require('./lib/busy'), rev = require('./lib/rev');
const { git, detectModule, localPackages, newestOnRef, embedded, branchPackages, BRANCH_RAW, clashesFor } = repo;
const { sql, legacyDb } = legacy, { live, api, servers, NODES, lastChange } = server, { status, recent } = busy, { revDiff } = rev;
const { writeHtml } = require('./lib/html');
const VALUED = ['--repo', '--base', '--other', '--compare', '--recent', '--since', '--rev', '--out', '--pr'];
// Forms: "<Module>/<name>" or a bare name (module from SHESHA_MODULE, else the newest committed package); commas or spaces between several.
const TARGETS = args.filter((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1])).flatMap(a => a.split(',')).map(a => a.trim()).filter(Boolean)
  .map(a => a.includes('/') ? a.split('/') : [null, a]); // bare names get their module once the repo is known
if (!TARGETS.length && !args.includes('--recent') && !args.includes('--pr')) { console.error('usage: node form-diff.js <form> [<form> ...] [--other <backend-url>] [--status] [--since 14d] [--base origin/main] [--fetch]\n       node form-diff.js --recent 4h [--other <backend-url>]\n       node form-diff.js --pr <number|PR url> [--html]'); process.exit(2); }
let [MODULE, NAME] = TARGETS[0] || [];
const BASE = opt('--base', 'origin/main');
const BACKEND = (process.env.SHESHA_BACKEND_URL || 'http://localhost:21021').replace(/\/$/, '');
const OTHER = opt('--other')?.replace(/\/$/, ''); // second backend, to compare live to live
// Save times and import history come from the local DB, so only when the main backend is local.
const LOCAL_DB = /\/\/(localhost|127\.0\.0\.1)[:/]/.test(BACKEND + '/');
let REPO; try { REPO = execFileSync('git', ['-C', opt('--repo', process.cwd()), 'rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
catch { console.error('Run this inside the project repo, or pass --repo <path>.'); process.exit(2); }
// Default module: SHESHA_MODULE, else the module of the newest committed migration package.
repo.init({ REPO, BASE });
const DEFAULT_MODULE = process.env.SHESHA_MODULE || (TARGETS.some(t => !t[0]) ? detectModule() : null);
if (TARGETS.some(t => !t[0]) && !DEFAULT_MODULE) { console.error('Could not work out the module: pass <Module>/<form> or set SHESHA_MODULE.'); process.exit(2); }
TARGETS.forEach(t => { t[0] ||= DEFAULT_MODULE; }); [MODULE, NAME] = TARGETS[0] || [];


// Everything shown is also collected here, so --html renders the same facts as the text report.
const R = { kind: '', title: '', sub: '', places: [], history: [], diffs: [], recs: [], busy: [], recent: [] };

legacy.init({ REPO, LOCAL_DB }); server.init({ BACKEND, OTHER });
busy.init({ R, TARGETS, opt, flag, REPO, BACKEND }); rev.init({ R, MODULE, NAME, BACKEND, printDiff });

function printDiff(title, d) {
  R.diffs.push({ title, d });
  if (d.same) return console.log(`  ${title}: identical`);
  console.log(`  ${title}:`);
  d.added.forEach(c => console.log(`    + ${c.type} ${c.name} (${c.id}) under ${c.parent || 'root'}`));
  d.removed.forEach(c => console.log(`    - ${c.type} ${c.name} (${c.id})`));
  d.changed.forEach(({ c, ch }) => { console.log(`    ~ ${c.type} ${c.name} (${c.id})`); ch.forEach(x => console.log(`        ${hint(x.k)}: ${pairText(x.from, x.to)}`)); });
  d.settings.forEach(x => console.log(`    ~ formSettings.${hint(x.k)}: ${pairText(x.from, x.to)}`));
  d.meta.forEach(x => console.log(`    ! ${x.k}: ${short(x.from)} -> ${short(x.to)}  (UpdateMarkup nulls this if omitted)`));
}

// ---------- main ----------
(async () => {
  await run();
  if (flag('--html')) writeHtml(R, BASE, { name: NAME, out: opt('--out'), open: !flag('--no-open') });
})();
async function run() {
  const pair = opt('--compare'); // --compare <older.shaconfig>,<newer.shaconfig>: diff the form between two package files
  if (pair) {
    const files = pair.split(',').map(f => path.resolve(f)), miss = files.find(f => !fs.existsSync(f));
    if (miss) { console.error(`File not found: ${miss}`); process.exit(1); }
    for (const f of files) { try { zipEntries(fs.readFileSync(f)); } catch { console.error(`${path.basename(f)} is not a valid .shaconfig package (not a zip file).`); process.exit(1); } }
    const [a, b] = files.map(f => formFromPackage(fs.readFileSync(f), MODULE, NAME));
    if (!a || !b) { console.error(`${MODULE}/${NAME} is not in ${files.filter((f, i) => ![a, b][i]).map(f => path.basename(f)).join(' or ')}.`); process.exit(1); }
    R.kind = 'compare'; R.title = `${NAME}: two package files compared`;
    return printDiff(files.map(f => path.basename(f)).join(' -> '), diffForms(a, b));
  }
  if (flag('--recent')) return recent();
  if (opt('--pr')) return require('./lib/pr').prDiff(opt('--pr'), { R, printDiff, opt });
  if (opt('--rev')) return revDiff(opt('--rev'));
  if (TARGETS.length > 1 || flag('--status')) return status();
  if (flag('--fetch')) { const r = BASE.split('/'); git('fetch', r[0], r.slice(1).join('/')); }
  const L = await live(BACKEND, process.env.SHESHA_USER || 'admin', process.env.SHESHA_PASSWORD || '123qwe', MODULE, NAME);
  const O = OTHER && await live(OTHER, process.env.SHESHA_OTHER_USER || 'admin', process.env.SHESHA_OTHER_PASSWORD || '123qwe', MODULE, NAME);
  const pkgs = localPackages(), branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  const withForm = [];
  for (const p of pkgs) { const form = formFromPackage(fs.readFileSync(path.join(REPO, p.file)), MODULE, NAME); if (form) withForm.push({ ...p, form }); }
  const local = withForm[0];
  const main = newestOnRef(BASE, MODULE, NAME);
  const fetchHead = path.join(REPO, '.git', 'FETCH_HEAD'), fetchedAt = fs.existsSync(fetchHead) ? fs.statSync(fetchHead).mtime : null;

  // Live timeline from the DB (0.46 keeps a revision per save/import).
  const id = L.id || local?.form.id || main?.form.id; let liveSave, revs = [], imported = new Set();
  if (!L.error && !LOCAL_DB) { // remote: last save comes from the tree node API
    try {
      const get = await api(servers()[0]);
      const [n] = await get(NODES, { filter: { and: [{ '==': [{ var: 'name' }, NAME] }, { '==': [{ var: 'discriminator' }, 'form'] }] } }) || [];
      if (n) { const how = (await lastChange(get, n, BACKEND)).replace(/^.*? ago\s+/, ''); liveSave = { t: n.lastModificationTime, how }; }
    } catch { }
  }
  // Shesha 0.43 and older keep each version as its own row (1 Draft, 2 Ready, 3 Live, 4 Cancelled, 5 Retired).
  const LEGACY = legacyDb();
  const STATUS = { 1: 'Draft', 2: 'Ready', 3: 'Live', 4: 'Cancelled', 5: 'Retired' }; let drafts = [];
  if (LEGACY) {
    revs = (sql(`SELECT TOP 8 CONCAT(ci.VersionNo, '|', CONVERT(varchar(23), COALESCE(ci.LastModificationTime, ci.CreationTime), 126), '|', ci.VersionStatusLkp, '|', u.UserName, '|', ci.CreatedByImportId) FROM Frwk_ConfigurationItems ci JOIN Frwk_Modules m ON m.Id = ci.ModuleId LEFT JOIN AbpUsers u ON u.Id = COALESCE(ci.LastModifierUserId, ci.CreatorUserId) WHERE ci.ItemType = 'form' AND ci.IsDeleted = 0 AND ci.Name = '${NAME.replace(/'/g, "''")}' AND m.Name = '${MODULE.replace(/'/g, "''")}' ORDER BY ci.VersionNo DESC`) || [])
      .map(l => { const [v, t, s, u, imp] = l.split('|'); return { v, t, s: +s, u, imp: !!imp, label: `${STATUS[s] || 'status ' + s}, ${imp ? 'from a package import' : `saved by ${u || '?'}`}` }; });
    const lv = revs.find(r => r.s === 3); if (lv) liveSave = { t: lv.t, how: `(Live v${lv.v}) ${lv.imp ? 'from a package import' : `by ${lv.u || '?'}`}` };
    drafts = revs.filter(r => r.s === 1 || r.s === 2);
  }
  if (id && LOCAL_DB && !LEGACY) {
    const s = sql(`SELECT CONCAT(CONVERT(varchar(23), ci.last_modification_time, 126), '|', u.UserName) FROM frwk.configuration_items ci LEFT JOIN AbpUsers u ON u.Id = ci.last_modifier_user_id WHERE ci.id = '${id}'`);
    if (s?.[0]) { const [t, u] = s[0].split('|'); liveSave = { t, u }; }
    revs = (sql(`SELECT TOP 6 CONCAT(r.version_no, '|', CONVERT(varchar(23), COALESCE(r.last_modification_time, r.creation_time), 126), '|', r.creation_method_lkp, '|', u.UserName, '|', sf.file_name) FROM frwk.configuration_item_revisions r LEFT JOIN AbpUsers u ON u.Id = COALESCE(r.last_modifier_user_id, r.creator_user_id) LEFT JOIN frwk.import_results ir ON ir.id = r.created_by_import_id LEFT JOIN frwk.stored_files sf ON sf.id = ir.imported_file_id WHERE r.configuration_item_id = '${id}' ORDER BY r.version_no DESC`) || [])
      .map(l => { const [v, t, m, u, f] = l.split('|'); return { v, t, imp: !!f, u, pkg: f ? f.split('.').slice(-2).join('.') : '' }; });
    (sql(`SELECT sf.file_name FROM frwk.import_results ir JOIN frwk.stored_files sf ON sf.id = ir.imported_file_id WHERE ir.frwk_discriminator = 'SheshaConfigPackageImportResult'`) || [])
      .forEach(f => imported.add(f.split('.').slice(-2).join('.')));
  }

  R.kind = 'form'; R.title = `${NAME}`; R.sub = `${MODULE} · your branch: ${branch} · compared with ${BASE}${fetchedAt ? ` (fetched ${ago(fetchedAt)})` : ''}`;
  R.places.push({ label: 'Running app', where: BACKEND, text: L.error ? L.error : liveSave ? `Last change ${ago(liveSave.t)} ${liveSave.how || (revs[0]?.imp ? `by import of ${revs[0].pkg}` : `by ${liveSave.u || '?'}`)}` : 'Found (save time unknown)', tone: L.error ? 'bad' : 'ok' });
  if (O) R.places.push({ label: 'Other server', where: OTHER, text: O.error || 'Found', tone: O.error ? 'bad' : 'ok' });
  R.places.push(local ? { label: 'Your package file', where: path.basename(local.file), text: `${!local.tracked ? 'Not committed yet' : local.dirty ? 'Changed, not committed' : 'Committed ' + ago(git('log', '-1', '--format=%cI', '--', local.file))}${embedded(null, local.file) === false ? ' · missing from .csproj' : ''}`, tone: !local.tracked || local.dirty ? 'warn' : 'ok' } : { label: 'Your package file', where: '—', text: 'No package contains this form', tone: 'muted' });
  R.places.push(main ? { label: `Merged (${BASE})`, where: path.basename(main.file), text: `Committed ${ago(main.when)} by ${main.who}`, tone: 'ok' } : { label: `Merged (${BASE})`, where: '—', text: 'No package contains this form', tone: 'muted' });
  R.history = revs.map(r => ({ v: r.v, t: r.t, what: r.label || (r.imp ? `Imported from ${r.pkg}` : `Saved in designer by ${r.u || '?'}`), imp: r.imp }));
  console.log(`\n${MODULE}/${NAME}${id ? `  (${id})` : ''}   branch ${branch}, compared with ${BASE}${fetchedAt ? ` (fetched ${ago(fetchedAt)})` : ''}\n`);
  console.log(`  Live  = ${BACKEND}`);
  if (O) console.log(O.error ? `  Other   ${OTHER}: ${O.error}` : `  Other = ${OTHER} (save time not available for a remote backend)`);
  console.log(L.error ? `  Live    ${L.error}` : `  Live    last change ${liveSave ? `${ago(liveSave.t)} ${liveSave.how || (revs[0]?.imp ? `by import of ${revs[0].pkg}` : `by ${liveSave.u || '?'}`)} (${liveSave.t.replace('T', ' ').slice(0, 16)})` : (LOCAL_DB ? '(save time unknown: DB not reachable)' : '(save time not available for a remote backend)')}`);
  if (local) {
    const st = !local.tracked ? 'untracked' : local.dirty ? 'modified, not committed' : `committed ${ago(git('log', '-1', '--format=%cI', '--', local.file))}`;
    console.log(`  Local   ${path.basename(local.file)}, file written ${ago(fs.statSync(path.join(REPO, local.file)).mtime)}, ${st}${embedded(null, local.file) === false ? ', NOT in .csproj' : ''}`);
  } else console.log('  Local   no package contains this form');
  console.log(main ? `  ${BASE.padEnd(7)} ${path.basename(main.file)}, committed ${ago(main.when)} by ${main.who}` : `  ${BASE}  no package contains this form`);
  if (revs.length) { console.log('\n  Live history (newest first):'); revs.forEach(r => console.log(`    v${r.v}  ${r.t.replace('T', ' ').slice(0, 16)}  ${ago(r.t).padEnd(12)} ${r.label || (r.imp ? `imported from ${r.pkg}` : `saved by ${r.u || '?'}`)}`)); }

  // Diffs
  console.log('\nDifferences');
  if (L.error && !local && !main && drafts.length) { // 0.43: exists only as unpublished versions in the DB
    const t = `${MODULE}/${NAME} exists only as an unpublished ${STATUS[drafts[0].s]} (v${drafts[0].v}, last change ${ago(drafts[0].t)} by ${drafts[0].u || '?'}): it was never published or packaged. Someone has unpublished edits on this form. Ask them before you change it.`;
    R.recs.push({ tone: 'bad', text: t }); console.log(`\n  ${t}\n`); return;
  }
  if (L.error && !local && !main) { R.recs.push({ tone: 'bad', text: `${MODULE}/${NAME} was not found on the running app, in any package or on ${BASE}. Check the name and module.` }); console.log(`
  ${MODULE}/${NAME} was not found on live, in any local package or on ${BASE}. Check the name and module.
`); process.exitCode = 1; return; }
  const dLiveLocal = !L.error && local && diffForms(local.form, L);
  const dMainLive = !L.error && main && diffForms(main.form, L);
  const dMainLocal = local && main && diffForms(main.form, local.form);
  const dOther = O && !O.error && !L.error && diffForms(O, L);
  if (dOther) printDiff(`Other (${host(OTHER)}) -> Live (${host(BACKEND)})`, dOther);
  if (O && !O.error && main) printDiff(`${BASE} -> Other (${host(OTHER)})`, diffForms(main.form, O));
  if (dMainLive) printDiff(`${BASE} -> Live`, dMainLive);
  if (dLiveLocal) printDiff('Local package -> Live', dLiveLocal);
  if (dMainLocal && local.file !== main.file) printDiff(`${BASE} -> Local package`, dMainLocal);

  // Pending imports: packages with this form that this DB has not imported yet; the next backend start applies them.
  const pending = imported.size ? withForm.filter(p => !imported.has(path.basename(p.file)) && embedded(null, p.file)) : [];

  // Recommendations
  const rec = [];
  if (L.error) rec.push(`Live not checked: ${L.error}.`);
  if (dLiveLocal && !dLiveLocal.same) {
    const newer = liveSave && new Date(liveSave.t) > fs.statSync(path.join(REPO, local.file)).mtime;
    rec.push(newer ? `Live has edits (${summary(dLiveLocal)}) made after ${path.basename(local.file)} was written. Export a new package before committing or restarting.`
      : `Live differs from ${path.basename(local.file)} (${summary(dLiveLocal)}). The package is newer than the last live save, so it holds different content: re-export it if live is the version you want, otherwise it replaces live on the next restart.`);
  }
  if (!L.error && !local && main && !dMainLive.same) rec.push(`Live has changes (${summary(dMainLive)}) that no package carries. Export a package before any restart.`);
  if (local && (!local.tracked || local.dirty) && dLiveLocal?.same) rec.push(`${path.basename(local.file)} matches live but is not committed. Commit it on ${branch} and raise a PR.`);
  if (local && embedded(null, local.file) === false) rec.push(`${path.basename(local.file)} is not an EmbeddedResource in the .csproj, so it will never import. Add the None Remove + EmbeddedResource pair.`);
  if (local && local.tracked && !local.dirty && main && local.file !== main.file && path.basename(main.file) < path.basename(local.file))
    rec.push(`${path.basename(local.file)} is committed on ${branch} but not on ${BASE}. It is not merged yet.`);
  if (main && local && path.basename(main.file) > path.basename(local.file))
    rec.push(`${BASE} has a newer package (${path.basename(main.file)}, ${ago(main.when)} by ${main.who}) than your local one. Merge ${BASE} first, or your package will undo it.`);
  for (const p of pending) {
    const d = !L.error && diffForms(L, p.form);
    if (d && !d.same) rec.push(`RESTART RISK: ${path.basename(p.file)} has not been imported into this DB and differs from live (${summary(d)}). The next backend start overwrites live with it.`);
  }
  for (const dr of drafts) rec.push(`${STATUS[dr.s]} v${dr.v} is open (last change ${ago(dr.t)} by ${dr.u || '?'}): someone has unpublished edits on this form. Ask them before you change it.`);
  if (!flag('--no-clash')) branchPackages([NAME], dur(opt('--since'), '14d')); for (const c of BRANCH_RAW[NAME] ? clashesFor(MODULE, NAME, BRANCH_RAW[NAME]) : []) rec.push(c);
  if (dOther && !dOther.same) rec.push(`${host(OTHER)} and ${host(BACKEND)} differ (${summary(dOther)}). Check which one matches ${BASE} above.`);
  if (O?.error) rec.push(`Other not checked: ${O.error}.`);
  if (!rec.length) rec.push('Live, local and ' + BASE + ' agree. Nothing to do.');
  console.log('\nRecommendations'); rec.forEach(r => console.log('  - ' + r)); console.log();
  R.recs = rec.map(t => ({ text: t, tone: /RESTART RISK|CLASH|not checked|never import|unpublished edits/.test(t) ? 'bad' : /Nothing to do/.test(t) ? 'good' : 'warn' }));
  if (flag('--json')) console.log(JSON.stringify({ live: L.error || 'ok', liveSave, revs, local: local?.file, main: main?.file, pending: pending.map(p => p.file), rec }, null, 2));
}
