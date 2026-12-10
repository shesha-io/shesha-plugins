// Git side: local and branch packages, the .csproj check, open PR numbers and clashes between branches.
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const { ago, zipEntries, formFromPackage, changedKeys, names3 } = require('./core');
let REPO, BASE; const init = c => ({ REPO, BASE } = c);
const git = (...a) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
const gitBuf = (...a) => execFileSync('git', ['-C', REPO, ...a], { maxBuffer: 1 << 28 });
const isPkg = f => /(^|\/)ConfigMigrations\/[^/]+\.shaconfig$/i.test(f); // skips App_Data/Upload copies
function detectModule() {
  const newest = execFileSync('git', ['-C', REPO, 'ls-files', '--', '*.shaconfig'], { encoding: 'utf8' }).split('\n').filter(isPkg)
    .sort((a, b) => path.basename(b).localeCompare(path.basename(a)))[0];
  try { return zipEntries(fs.readFileSync(path.join(REPO, newest)))[0].name.split(/[\\/]/)[0]; } catch { return null; } // entries use \ or /
}
function localPackages() { // working tree, tracked + untracked, newest first
  const files = git('ls-files', '-co', '--exclude-standard', '--', '*.shaconfig').split('\n').filter(isPkg);
  const tracked = new Set(git('ls-files', '--', '*.shaconfig').split('\n'));
  const dirty = new Set(git('status', '--porcelain', '--', '*.shaconfig').split('\n').filter(Boolean).map(l => l.slice(3)));
  return files.sort((a, b) => path.basename(b).localeCompare(path.basename(a))).map(f => ({ file: f, tracked: tracked.has(f), dirty: dirty.has(f) }));
}
function newestOnRef(ref, MODULE, NAME) {
  let list; try { list = git('ls-tree', '-r', ref, '--', ...new Set(localPackages().map(p => path.dirname(p.file)))).split('\n').filter(Boolean); } catch { return null; }
  list = list.map(l => { const [meta, file] = l.split('\t'); return { sha: meta.split(' ')[2], file }; }).filter(x => x.file.endsWith('.shaconfig'))
    .sort((a, b) => path.basename(b.file).localeCompare(path.basename(a.file)));
  for (const x of list) {
    const form = formFromPackage(gitBuf('cat-file', 'blob', x.sha), MODULE, NAME);
    if (form) { const [when, who] = git('log', '-1', '--format=%cI%x09%an', ref, '--', x.file).split('\t'); return { ...x, form, when, who: you(who) }; }
  }
  return null;
}
function embedded(ref, pkgFile) { // is the package registered in its .csproj as EmbeddedResource?
  const dir = path.posix.dirname(path.posix.dirname(pkgFile)), base = path.posix.basename(pkgFile);
  const proj = (ref ? git('ls-tree', '--name-only', ref, dir + '/') : git('ls-files', '-co', '--', dir + '/')).split('\n').find(f => f.endsWith('.csproj'));
  if (!proj) return null;
  const txt = ref ? git('show', `${ref}:${proj}`) : fs.readFileSync(path.join(REPO, proj), 'utf8');
  // Include may name the file or use a wildcard such as ConfigMigrations\*.shaconfig.
  const rel = path.posix.relative(path.posix.dirname(proj), pkgFile).toLowerCase();
  const globRe = g => new RegExp('^' + g.toLowerCase().replace(/\\/g, '/').split('/').map(seg => seg === '**' ? '.*'
    : seg.replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('/') + '$');
  return [...txt.matchAll(/EmbeddedResource\s+Include="([^"]+)"/g)].some(m => m[1].split(';').some(g => globRe(g.trim()).test(rel)));
}
function branchPackages(names, sinceMs) { // unmerged packages on recently active remote branches that contain any of the forms
  const hits = {}, since = new Date(Date.now() - sinceMs).toISOString();
  const refs = git('for-each-ref', '--format=%(refname:short)\t%(committerdate:iso-strict)\t%(authorname)', 'refs/remotes/origin').split('\n')
    .map(l => l.split('\t')).filter(([r, d]) => r !== BASE && r !== 'origin/HEAD' && r !== 'origin' && d >= since);
  for (const [ref, when, author] of refs) { const who = you(author);
    let files; try { files = git('diff', '--name-only', '--diff-filter=AM', `${BASE}...${ref}`, '--', '*.shaconfig').split('\n').filter(isPkg); } catch { continue; }
    for (const f of files) {
      let entries; try { entries = zipEntries(gitBuf('show', `${ref}:${f}`)).map(e => e.name); } catch { continue; }
      for (const n of names) if (entries.some(e => new RegExp(`[\\\\/]form[\\\\/]${n.replace(/\./g, '\\.')}\\.json$`, 'i').test(e)))
        (hits[n] ||= []).push({ ref, file: f, when, who });
    }
  }
  const text = {}; Object.assign(BRANCH_RAW, hits); // raw hits feed clashesFor
  for (const [n, list] of Object.entries(hits)) text[n] = list.map(h => { const pr = prOf(h.ref); return `${h.ref.replace(/^origin\//, '')} (${pr ? `PR ${pr}, ` : ''}${path.basename(h.file)}, last commit ${ago(h.when)} by ${h.who})`; });
  return text;
}
const BRANCH_RAW = {}; // filled by branchPackages, read by clashesFor
// ---------- clashes: another open branch ships the same form, built from different content ----------
// Two PRs ship the same form built from different content: whoever merges second silently undoes the other's changes.
function newestFormOn(ref, module, name, files) { // newest package on ref (or the working tree when ref is null) containing the form
  const list = (files || (ref ? git('ls-tree', '-r', '--name-only', ref).split('\n') : localPackages().map(p => p.file))).filter(isPkg)
    .sort((a, b) => path.basename(b).localeCompare(path.basename(a)));
  for (const f of list) { let buf; try { buf = ref ? gitBuf('show', `${ref}:${f}`) : fs.readFileSync(path.join(REPO, f)); } catch { continue; } const form = formFromPackage(buf, module, name); if (form) return { file: f, form }; }
  return null;
}
let _prs;
function prOf(ref) { // open PR number for an origin branch, from the refs/pull/<n>/merge refs (no DevOps API, no comments)
  if (!_prs) {
    _prs = [];
    try {
      const rows = execFileSync('git', ['-C', REPO, 'ls-remote', 'origin', 'refs/pull/*/merge'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).split('\n').filter(Boolean).map(l => { const [sha, r] = l.split('\t'); return { sha, pr: r.split('/')[2] }; });
      const missing = rows.filter(x => { try { git('cat-file', '-e', x.sha); return false; } catch { return true; } });
      if (missing.length) try { execFileSync('git', ['-C', REPO, 'fetch', '--quiet', '--no-write-fetch-head', 'origin', ...missing.map(x => `refs/pull/${x.pr}/merge`)], { stdio: 'ignore', timeout: 30000 }); } catch { }
      for (const x of rows) try { _prs.push({ pr: x.pr, tip: execFileSync('git', ['-C', REPO, 'rev-parse', `${x.sha}^2`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }); } catch { }
    } catch { }
  }
  let tip; try { tip = git('rev-parse', ref); } catch { return null; }
  const hit = _prs.find(p => p.tip === tip) || _prs.find(p => { try { git('merge-base', '--is-ancestor', p.tip, ref); return true; } catch { return false; } });
  return hit?.pr || null;
}
let ME; const you = n => (ME ??= git('config', 'user.name').trim()) && n === ME ? 'you' : n; // your own commits read as "you"
function clashesFor(module, name, theirs, mineRef = null, mineFiles) { // theirs: [{ ref, file, who }]; mine = working tree, or a PR tip; returns plain-text warnings
  const mine = newestFormOn(mineRef, module, name, mineFiles), base = newestFormOn(BASE, module, name);
  if (!mine || (base && base.file === mine.file)) return []; // nothing of ours that is unmerged
  const empty = { markup: { components: [] } }, baseForm = base?.form || empty;
  const ours = changedKeys(baseForm, mine.form), out = [];
  const seen = new Set();
  for (const t of theirs) {
    if (seen.has(t.ref)) continue; seen.add(t.ref);
    let files; try { files = git('diff', '--name-only', '--diff-filter=AM', `${BASE}...${t.ref}`, '--', '*.shaconfig').split('\n').filter(isPkg); } catch { continue; }
    const th = newestFormOn(t.ref, module, name, files); if (!th) continue;
    const theirsK = changedKeys(baseForm, th.form), between = changedKeys(th.form, mine.form);
    const ourOnly = new Map([...ours].filter(([k]) => between.has(k))), theirOnly = new Map([...theirsK].filter(([k]) => between.has(k)));
    const pr = prOf(t.ref), who = `${pr ? `PR ${pr}` : 'branch'} ${t.ref.replace(/^origin\//, '')} (${t.who})`;
    if (!between.size) continue; // same content as ours
    const both = new Map([...ourOnly].filter(([k]) => theirOnly.has(k))), only = m => new Map([...m].filter(([k]) => !both.has(k)));
    if (ourOnly.size && theirOnly.size) out.push(`CLASH with ${who}: both packages change ${name} from different content. ${[both.size && `Both change ${names3(both)} differently.`, only(theirOnly).size && `Theirs has changes yours lacks (${names3(only(theirOnly))}).`, only(ourOnly).size && `Yours has changes theirs lacks (${names3(only(ourOnly))}).`].filter(Boolean).join(' ')} Whoever merges second undoes the other's changes. Put both changes in one package before either merges.`);
    else if (theirOnly.size) out.push(`CLASH with ${who}: your package for ${name} lacks their changes (${names3(theirOnly)}). If yours merges after theirs, it undoes them. Rebuild your package on top of theirs, or add your change to their package.`);
    else if (ourOnly.size) out.push(`CLASH with ${who}: their package for ${name} lacks your changes (${names3(ourOnly)}). If theirs merges after yours, it undoes yours. ${t.who === 'you' ? 'This is your own other branch.' : `Tell ${t.who}.`}`);
  }
  return out;
}
module.exports = { init, git, gitBuf, isPkg, detectModule, localPackages, newestOnRef, embedded, branchPackages, BRANCH_RAW, newestFormOn, prOf, you, clashesFor };
