// "Is anyone busy with these forms?" (--status) and "what changed recently?" (--recent).
const fs = require('fs'), path = require('path');
const { ago, dur, host } = require('./core');
const { api, servers, NODES, lastChange } = require('./server');
const { legacyDb, legacyStatus, legacyRows, VSTATUS, q } = require('./legacy');
const { git, branchPackages, BRANCH_RAW, clashesFor } = require('./repo');
let R, TARGETS, opt, flag, REPO, BACKEND; const init = c => ({ R, TARGETS, opt, flag, REPO, BACKEND } = c);
async function status() {
  R.kind = 'busy'; R.title = 'Is anyone working on these forms?'; R.sub = `Branches active in the last ${opt('--since', '14d')} are checked`;
  const names = TARGETS.map(t => t[1]), sinceMs = dur(opt('--since'), '14d');
  if (flag('--fetch')) git('fetch', '--prune', 'origin');
  const rows = Object.fromEntries(names.map(n => [n, []]));
  for (const srv of servers()) {
    if (srv.url === BACKEND && legacyDb()) { TARGETS.forEach(([m, n]) => rows[n].push({ server: host(srv.url) + ' (DB)', ...legacyStatus(m, n) })); continue; }
    let get; try { get = await api(srv); } catch (e) { names.forEach(n => rows[n].push({ server: host(srv.url), text: e.message, state: 'error' })); continue; }
    const nodes = await get(NODES, { filter: { or: names.map(n => ({ '==': [{ var: 'name' }, n] })) }, maxResultCount: '200' }) || [];
    const mods = nodes.length < names.length ? (await get('/api/services/app/Module/GetAll', { maxResultCount: '1000' }) || []).map(m => m.name) : [];
    const noModule = TARGETS.filter(t => mods.length && !mods.includes(t[0])).map(t => t[1]);
    for (const n of names) {
      const node = nodes.find(x => x.name === n && x.discriminator === 'form');
      const text = node ? await lastChange(get, node, srv.url) : noModule.includes(n) ? `form not found: no module ${TARGETS.find(t => t[1] === n)[0]} here (another project's backend?)` : 'form not found';
      rows[n].push({ server: host(srv.url), text: text.replace(/\s{2,}/g, ' '), state: !node ? 'error' : /EDITED/.test(text) ? 'busy' : /package import/.test(text) ? 'free' : 'saved', who: node?.lastModifierUser, when: node?.lastModificationTime });
    }
  }
  const br = branchPackages(names, sinceMs);
  const fetchHead = path.join(REPO, '.git', 'FETCH_HEAD');
  console.log(`\nWho is busy? Last saves per server, plus unmerged packages on origin branches active in the last ${opt('--since', '14d')}` +
    (fs.existsSync(fetchHead) ? ` (branches fetched ${ago(fs.statSync(fetchHead).mtime)})` : '') + '\n');
  for (const n of names) {
    console.log(n); rows[n].forEach(r => console.log(`  ${r.server.padEnd(10)} ${r.text}`));
    (br[n] || ['no unmerged branch package']).forEach(b => console.log(`  branch     ${b}`));
    const cl = BRANCH_RAW[n] ? clashesFor(TARGETS.find(t => t[1] === n)[0], n, BRANCH_RAW[n]) : [];
    cl.forEach(c => console.log(`  ! ${c}`)); console.log();
    R.busy.push({ name: n, module: TARGETS.find(t => t[1] === n)[0], rows: rows[n], branches: br[n] || [], clashes: cl });
  }
  console.log('Hint: "edited in designer, not in any package yet" or a branch package means someone has work in progress on it. Opening a form without saving leaves no trace.');
}
async function recent() {
  R.kind = 'recent'; R.title = `What changed in the last ${opt('--recent') || '4h'}?`;
  const span = opt('--recent'), since = new Date(Date.now() - dur(span, '4h'));
  const iso = new Date(since.getTime() - since.getTimezoneOffset() * 6e4).toISOString().slice(0, 19); // server-local, no offset
  for (const srv of servers()) {
    console.log(`\n${host(srv.url)}: config items changed in the last ${span || '4h'}`);
    const sec = { server: host(srv.url), items: [] }; R.recent.push(sec);
    if (srv.url === BACKEND && legacyDb()) {
      for (const x of legacyRows(`ci.VersionStatusLkp IN (1, 2, 3) AND COALESCE(ci.LastModificationTime, ci.CreationTime) >= ${q(iso)}`)) {
        const how = x.s === 1 || x.s === 2 ? `${VSTATUS[x.s]} v${x.v} by ${x.u || '?'} (unpublished edits)` : `${VSTATUS[x.s] || x.s} v${x.v}, ${x.imp ? 'package import' : `saved by ${x.u || '?'}`}`;
        sec.items.push({ when: x.t, type: x.type, name: x.name, how, state: x.s <= 2 ? 'busy' : x.imp ? 'free' : 'saved' });
        console.log(`  ${x.t.replace('T', ' ').slice(0, 16)}  ${x.type.padEnd(14)} ${x.name.padEnd(48)} ${how}`);
      }
      if (!sec.items.length) console.log('  nothing'); continue;
    }
    let get; try { get = await api(srv); } catch (e) { console.log(`  ${e.message}`); sec.error = e.message; continue; }
    const nodes = (await get(NODES, { filter: { '>=': [{ var: 'lastModificationTime' }, iso] }, sorting: 'lastModificationTime desc', maxResultCount: '200' }) || []).filter(x => x.discriminator);
    if (!nodes.length) console.log('  nothing');
    for (const x of nodes) { const how = await lastChange(get, x, srv.url); sec.items.push({ when: x.lastModificationTime, type: x.discriminator, name: x.name, how: how.replace(/^.*? ago\s+/, ''), state: /EDITED/.test(how) ? 'busy' : /package import/.test(how) ? 'free' : 'saved' });
      console.log(`  ${x.lastModificationTime.replace('T', ' ').slice(0, 16)}  ${x.discriminator.padEnd(14)} ${x.name.padEnd(48)} ${how}`); }
  }
  console.log();
}
module.exports = { init, status, recent };
