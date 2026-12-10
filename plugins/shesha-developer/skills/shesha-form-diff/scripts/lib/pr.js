// --pr <number|url>: what an open PR's .shaconfig packages change in each form, against its target branch.
// Read-only: finds the PR through git (refs/pull/<n>/merge), never the DevOps API, and never comments on it.
const path = require('path');
const { diffForms, formsIn, dur } = require('./core');
const { git, gitBuf, isPkg, newestFormOn, embedded, branchPackages, BRANCH_RAW, prOf, clashesFor } = require('./repo');

async function prDiff(spec, { R, printDiff, opt }) {
  const n = (/\/pull(?:request)?s?\/(\d+)/i.exec(spec) || /^(\d+)$/.exec(spec) || [])[1];
  if (!n) { console.error(`Not a PR number or link: ${spec}`); process.exitCode = 2; return; }
  const ref = `refs/pull/${n}/merge`;
  let sha; try { sha = git('ls-remote', 'origin', ref).split('\t')[0]; } catch { }
  if (!sha) { console.error(`PR ${n} is not open, or origin is not this repo.`); process.exitCode = 1; return; }
  try { git('cat-file', '-e', sha); } catch { git('fetch', '--quiet', '--no-write-fetch-head', 'origin', ref); }
  const target = git('rev-parse', `${sha}^1`), source = git('rev-parse', `${sha}^2`); // merge ref = target + PR tip
  const files = git('diff', '--name-only', '--diff-filter=AM', `${target}...${source}`, '--', '*.shaconfig').split('\n').filter(isPkg);
  const forms = [...new Set(files.flatMap(f => formsIn(gitBuf('show', `${source}:${f}`))))];
  R.kind = 'pr'; R.title = `PR ${n}: form changes`;
  R.sub = files.length ? `${forms.length} form${forms.length === 1 ? '' : 's'} in ${files.map(f => path.basename(f)).join(', ')} · compared with the PR's target branch` : 'This PR changes no form packages';
  console.log(`\nPR ${n}: ${files.length ? `${files.length} package(s), ${forms.length} form(s)` : 'no form packages changed'}\n`);
  const rec = [];
  for (const f of files) if (embedded(source, f) === false) rec.push(`${path.basename(f)} is not an EmbeddedResource in the .csproj, so it will never import.`);
  const theirs = forms.length ? (branchPackages(forms.map(x => x.split('/')[1]), dur(opt('--since'), '14d')), BRANCH_RAW) : {};
  for (const mn of forms) {
    const [module, name] = mn.split('/');
    const mine = newestFormOn(source, module, name, files), base = newestFormOn(target, module, name);
    if (!mine) continue;
    const d = diffForms(base?.form || { markup: { components: [] } }, mine.form);
    printDiff(`${name}: ${base ? `target (${path.basename(base.file)})` : 'target (no package yet)'} -> PR ${n} (${path.basename(mine.file)})`, d);
    if (base && path.basename(base.file) > path.basename(mine.file))
      rec.push(`${name}: the target branch has a newer package (${path.basename(base.file)}) than this PR's (${path.basename(mine.file)}). The PR is built on old content: merge the target in and re-export.`);
    // clashes with other open branches, leaving out this PR's own branch
    for (const c of clashesFor(module, name, (theirs[name] || []).filter(t => prOf(t.ref) !== n), source, files)) rec.push(`${name}: ${c.replace(/your package/g, 'this PR\'s package').replace(/undoes yours/g, 'undoes this PR\'s').replace(/\byours\b/g, 'this PR').replace(/\bYours\b/g, 'This PR').replace(/your changes/g, 'this PR\'s changes')}`);
  }
  if (!rec.length && forms.length) rec.push('No clashes with other open branches, and the packages build on the latest target content.');
  console.log('\nRecommendations'); rec.forEach(r => console.log('  - ' + r)); console.log();
  R.recs = rec.map(t => ({ text: t, tone: /CLASH|never import|newer package/.test(t) ? 'bad' : /^No clashes/.test(t) ? 'good' : 'warn' }));
}
module.exports = { prDiff };
