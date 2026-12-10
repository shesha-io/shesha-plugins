// Push-check hook: --hook-status | --install-hook | --decline-hook | --uninstall-hook (edits ~/.claude/settings.json only when asked)
const fs = require('fs'), path = require('path');
const HOOK_FLAGS = ['--hook-status', '--install-hook', '--decline-hook', '--uninstall-hook'];
function hook(flag) {
  const home = require('os').homedir(), SETTINGS = process.env.CLAUDE_SETTINGS_FILE || path.join(home, '.claude', 'settings.json'), PREF = path.join(path.dirname(SETTINGS), 'shesha-form-diff.json');
  const SCRIPT = path.join(__dirname, '..', 'push-check.js').replace(/\\/g, '/');
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')); } catch (e) { if (e.code === 'ENOENT') return {}; console.error(`${f} is not valid JSON, so it was left alone: ${e.message}`); process.exit(1); } };
  const isOurs = h => /shesha-form-diff[\\/].*push-check\.js/.test((h.args || []).concat(h.command || '').join(' '));
  const s = read(SETTINGS), pre = (s.hooks ||= {}).PreToolUse ||= [];
  const installed = pre.some(m => (m.hooks || []).some(isOurs));
  const save = () => { if (fs.existsSync(SETTINGS)) fs.copyFileSync(SETTINGS, SETTINGS + '.bak-form-diff'); fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + '\n'); };
  // a plugin update moves the skill folder: keep an installed hook pointing at this copy
  const stale = pre.flatMap(m => (m.hooks || []).filter(h => isOurs(h) && h.args?.[0] !== SCRIPT));
  if (stale.length) { stale.forEach(h => { h.command = 'node'; h.args = [SCRIPT]; }); save(); }
  if (flag('--hook-status')) console.log(installed ? 'installed' : read(PREF).hook === 'declined' ? 'declined' : 'not installed');
  else if (flag('--install-hook')) {
    if (installed) console.log('Already installed.');
    else { pre.push({ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: 'node', args: [SCRIPT], timeout: 180, statusMessage: 'Checking forms before push' }] }); save(); fs.writeFileSync(PREF, JSON.stringify({ hook: 'installed' }) + '\n'); console.log(`Installed the push check in ${SETTINGS} (backup: settings.json.bak-form-diff).`); }
  } else if (flag('--decline-hook')) { fs.writeFileSync(PREF, JSON.stringify({ hook: 'declined' }) + '\n'); console.log('Noted: the push check will not be offered again (run --install-hook any time).'); }
  else { // uninstall
    for (const m of pre) m.hooks = (m.hooks || []).filter(h => !isOurs(h));
    s.hooks.PreToolUse = pre.filter(m => m.hooks.length); if (!s.hooks.PreToolUse.length) delete s.hooks.PreToolUse;
    if (installed) { save(); console.log('Removed the push check.'); } else console.log('The push check was not installed.');
    fs.writeFileSync(PREF, JSON.stringify({ hook: 'declined' }) + '\n');
  }
}
module.exports = { HOOK_FLAGS, hook };
