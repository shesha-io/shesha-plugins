// Running backends (0.45+ API): login, form markup, tree nodes and who saved last.
const { ago, host } = require('./core');
let BACKEND, OTHER; const init = c => ({ BACKEND, OTHER } = c);
// ---------- sources ----------
// "Not found" on a backend that lacks the whole module usually means another project's backend is on that port.
async function missingWhy(url, h, MODULE) {
  try {
    const m = await (await fetch(url + '/api/services/app/Module/GetAll?maxResultCount=1000', { headers: h })).json();
    const names = (m.result?.items || []).map(x => x.name);
    if (names.length && !names.includes(MODULE)) return `form not found: ${host(url)} has no module ${MODULE} (is another project's backend running there?)`;
  } catch { }
  return `form not found on ${host(url)}`;
}

async function live(BACKEND, user, pass, MODULE, NAME) {
  try {
    const a = await (await fetch(BACKEND + '/api/TokenAuth/Authenticate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userNameOrEmailAddress: user, password: pass }) })).json();
    const tok = a.result?.accessToken || a.accessToken; if (!tok) return { error: `login failed at ${BACKEND} (check the user and password)` };
    const h = { authorization: 'Bearer ' + tok };
    const f = encodeURIComponent(JSON.stringify({ and: [{ '==': [{ var: 'name' }, NAME] }, { '==': [{ var: 'module.name' }, MODULE] }] }));
    const r = await (await fetch(`${BACKEND}/api/services/Shesha/FormConfiguration/GetAll?maxResultCount=5&filter=${f}`, { headers: h })).json();
    const it = (r.result?.items || []).find(x => x.name === NAME && (x.module === MODULE || x.module?.name === MODULE));
    return it ? { id: it.id, markup: it.markup, modelType: it.modelType, access: it.access, permissions: it.permissions } : { error: await missingWhy(BACKEND, h, MODULE) };
  } catch (e) { return { error: `backend not reachable at ${BACKEND} (${e.message})` }; }
}
const servers = () => [{ url: BACKEND, user: process.env.SHESHA_USER || 'admin', pass: process.env.SHESHA_PASSWORD || '123qwe' },
  ...(OTHER ? [{ url: OTHER, user: process.env.SHESHA_OTHER_USER || 'admin', pass: process.env.SHESHA_OTHER_PASSWORD || '123qwe' }] : [])];
async function api(srv) {
  let a; try { a = await (await fetch(srv.url + '/api/TokenAuth/Authenticate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userNameOrEmailAddress: srv.user, password: srv.pass }) })).json(); } catch (e) { throw new Error(`not reachable (${e.message})`); }
  const tok = a.result?.accessToken || a.accessToken; if (!tok) throw new Error('login failed, check the user and password');
  const h = { authorization: 'Bearer ' + tok };
  return async (p, q = {}) => {
    const u = new URL(srv.url + p); for (const [k, v] of Object.entries(q)) u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    const t = await (await fetch(u, { headers: h })).text(); if (!t) return null; // empty body = nothing stored
    const j = JSON.parse(t); return j.result?.items ?? j.result ?? (j.__abp ? null : j);
  };
}
// Tree nodes carry lastModificationTime, lastModifierUser and isUpdated (changed since its last import).
const NODES = '/api/dynamic/Shesha/ConfigurationItemTreeNode/Crud/GetAll', HIST = '/api/dynamic/Shesha/ConfigurationItemHistoryItem/Crud/GetAll';
async function lastChange(get, node, url) { // on your own backend the login (admin) is you
  const [h] = await get(HIST, { filter: { '==': [{ var: 'configurationItemId' }, node.id] }, sorting: 'creationTime desc', maxResultCount: '1' }) || [];
  // On an import the modifier name is not who ran it (it can be carried over), so only name people for designer saves.
  if (!node.isUpdated && h?.creationMethod === 3) return `${ago(node.lastModificationTime).padEnd(12)} package import`;
  return `${ago(node.lastModificationTime).padEnd(12)} ${node.isUpdated ? 'EDITED' : 'saved'} by ${host(url || '') === 'local' ? `you (${node.lastModifierUser || '?'})` : node.lastModifierUser || '?'}${node.isUpdated ? ', not in any package yet' : ''}`;
}
module.exports = { init, missingWhy, live, servers, api, NODES, HIST, lastChange };
