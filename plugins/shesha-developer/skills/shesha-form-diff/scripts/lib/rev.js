// Debugging: what changed between saved versions of one form (--rev).
const { ago, host, diffForms } = require('./core');
const { api, servers, NODES, live } = require('./server');
const { legacyDb, legacyRows, legacyMarkup, VSTATUS, q } = require('./legacy');
let R, MODULE, NAME, BACKEND, printDiff; const init = c => ({ R, MODULE, NAME, BACKEND, printDiff } = c);
// Debugging: what changed between saves? Designer saves keep their JSON; imports do not, so those come from the package.
async function legacyRevDiff(spec) {
  const rows = legacyRows(`ci.ItemType = 'form' AND ci.Name = ${q(NAME)} AND m.Name = ${q(MODULE)}`, 50).sort((a, b) => b.v - a.v);
  if (!rows.length) return console.log(`${NAME} not found in the local DB`);
  console.log(`
${NAME} on ${host(BACKEND)} (DB): versions (newest first)`);
  R.kind = 'rev'; R.title = `${NAME}: what changed between versions?`; R.sub = `On ${host(BACKEND)}`;
  R.history = rows.slice(0, 12).map(r => ({ v: r.v, t: r.t, what: `${VSTATUS[r.s]}, ${r.imp ? 'from a package import' : 'saved by ' + (r.u || '?')}`, imp: r.imp }));
  R.history.forEach(h => console.log(`  v${h.v}  ${h.t.replace('T', ' ').slice(0, 16)}  ${ago(h.t).padEnd(12)} ${h.what}`));
  const lv = rows.find(r => r.s === 3)?.v;
  const [a, b] = spec.includes('..') ? spec.split('..') : [spec, 'live'];
  const vb = b === 'live' ? lv : b;
  const missing = [a, vb].find(v => !rows.some(r => String(r.v) === String(v)));
  if (missing !== undefined) { const t = `Cannot load v${missing ?? '(live)'}: no such version (newest is v${rows[0].v}).`; R.recs.push({ tone: 'warn', text: t }); return console.log(`\n  ${t}\n`); }
  const A = legacyMarkup(MODULE, NAME, a), B = legacyMarkup(MODULE, NAME, vb);
  printDiff(`v${a} -> v${vb}${b === 'live' ? ' (Live)' : ''}`, diffForms(A, B));
}
async function revDiff(spec) {
  if (legacyDb()) return legacyRevDiff(spec);
  const get = await api(servers()[0]);
  const [node] = await get(NODES, { filter: { and: [{ '==': [{ var: 'name' }, NAME] }, { '==': [{ var: 'discriminator' }, 'form'] }] } }) || [];
  if (!node) return console.log(`${NAME} not found on ${BACKEND}`);
  const revs = (await get('/api/services/app/ConfigurationStudio/GetItemRevisions', { itemId: node.id }))?.revisions || [];
  console.log(`
${NAME} on ${host(BACKEND)}: revisions (newest first)`);
  R.kind = 'rev'; R.title = `${NAME}: what changed between saves?`; R.sub = `On ${host(BACKEND)}`;
  R.history = revs.slice(0, 12).map(r => ({ v: r.versionNo, t: r.creationTime, what: r.creationMethod === 3 ? 'Package import (content not stored)' : `Saved in designer by ${r.creatorUserName || '?'}`, imp: r.creationMethod === 3 }));
  revs.slice(0, 12).forEach(r => console.log(`  v${r.versionNo}  ${r.creationTime.replace('T', ' ').slice(0, 16)}  ${ago(r.creationTime).padEnd(12)} ${r.creationMethod === 3 ? 'package import (no stored JSON)' : 'saved by ' + (r.creatorUserName || '?')}`));
  const load = async v => {
    if (v === 'live') { const L = await live(BACKEND, servers()[0].user, servers()[0].pass, MODULE, NAME); return L.error ? null : L; }
    const r = revs.find(x => String(x.versionNo) === String(v)); if (!r) return null;
    const j = await get('/api/services/app/ConfigurationStudio/GetRevisionJson', { id: r.id });
    const o = typeof j === 'string' ? JSON.parse(j) : j;
    return o?.Markup ? { markup: o.Markup, modelType: o.ModelType, access: o.Access, permissions: o.Permissions } : null;
  };
  const [a, b] = spec.includes('..') ? spec.split('..') : [spec, 'live'];
  const A = await load(a), B = await load(b);
  if (!A || !B) R.recs.push({ tone: 'warn', text: `Cannot load ${!A ? 'v' + a : b === 'live' ? 'live' : 'v' + b}: package imports keep no content. Compare the package files instead.` });
  if (!A || !B) return console.log(`
  Cannot load ${!A ? 'v' + a : b === 'live' ? 'live' : 'v' + b}: ${[a, b].filter(v => v !== 'live').some(v => !revs.some(x => String(x.versionNo) === String(v))) ? `no such revision (newest is v${revs[0]?.versionNo})` : 'it is a package import, which keeps no content (compare the package files with --compare instead)'}.
`);
  console.log(); printDiff(`v${a} -> ${b === 'live' ? 'live' : 'v' + b}`, diffForms(A, B)); console.log();
}
module.exports = { init, revDiff };
