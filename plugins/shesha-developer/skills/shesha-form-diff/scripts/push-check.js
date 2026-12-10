// Claude Code PreToolUse hook: before an AI `git push`, check the forms in the branch's changed .shaconfig packages.
// Warn-only: it never blocks the push, and stays silent unless the branch changes a package.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), path = require('path');
const DIFF = path.join(__dirname, 'form-diff.js'), { formsIn } = require('./lib/core');
const MAX_FORMS = 8;

let input = ''; process.stdin.on('data', d => input += d).on('end', main);

function main() {
  let ev; try { ev = JSON.parse(input); } catch { return; }
  const cmd = ev.tool_input?.command || '';
  if (!/\bgit\b[^;&|]*\bpush\b/.test(cmd) || /--dry-run|--delete|\s-d\s/.test(cmd)) return;
  // shortcut: only `cd <dir>` / `git -C <dir>` are followed; other ways of changing directory use the session cwd.
  const dir = (cmd.match(/\bgit\s+-C\s+("[^"]+"|'[^']+'|\S+)/) || cmd.match(/^\s*cd\s+("[^"]+"|'[^']+'|\S+)/) || [])[1]?.replace(/^["']|["']$/g, '');
  const cwd = dir ? path.resolve(ev.cwd || '.', dir) : (ev.cwd || process.cwd());
  const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  let files; try { files = git('diff', '--name-only', '--diff-filter=AM', 'origin/main...HEAD', '--', '*.shaconfig').split('\n').filter(f => /(^|\/)ConfigMigrations\/[^/]+\.shaconfig$/i.test(f)); } catch { return; }
  if (!files.length) return;
  const root = git('rev-parse', '--show-toplevel');
  const forms = [...new Set(files.flatMap(f => { try { return formsIn(fs.readFileSync(path.join(root, f))); } catch { return []; } }))];
  if (!forms.length) return;
  const run = args => new Promise(res => { const p = spawn('node', [DIFF, ...args], { cwd: root }); let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d); p.on('close', () => res(o)); });
  const list = forms.slice(0, MAX_FORMS);
  // every form gets the busy + clash check (one process); only the slower live diffs are capped
  Promise.all([run([forms.join(','), '--status']), ...list.map(f => run([f, '--json', '--no-clash']))]).then(([busyOut, ...full]) => { let busy = busyOut;
    // "not merged yet" is always true for the branch being pushed, and its own branch line is not news
    const recs = full.flatMap((o, i) => { const j = o.slice(o.lastIndexOf('\n{') + 1); try { return (JSON.parse(j).rec || []).filter(r => !/is not merged yet|It is not merged yet/i.test(r)).map(r => `${list[i]}: ${r}`); } catch { return []; } });
    let me = ''; try { me = git('rev-parse', '--abbrev-ref', 'HEAD'); } catch { }
    busy = busy.split('\n').filter(l => !(me && me !== 'HEAD' && new RegExp(`^\\s+branch\\s+${me.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\s`).test(l))).join('\n');
    const clashes = (busy.match(/^\s+! CLASH/gm) || []).length;
    const text = [`Form check before push (${forms.length} form${forms.length > 1 ? 's' : ''} in this branch's packages; live diff on ${forms.length > MAX_FORMS ? `the first ${MAX_FORMS}` : 'all'}):`,
      busy.trim().split('\n').slice(1).join('\n').trim(), recs.length ? 'Recommendations:\n' + recs.map(r => '- ' + r).join('\n') : 'No recommendations.'].join('\n\n');
    process.stdout.write(JSON.stringify({ systemMessage: `shesha-form-diff checked ${forms.length} form(s) before push${clashes || recs.length ? `: ${[clashes && `${clashes} clash(es) with other branches`, recs.length && `${recs.length} other recommendation(s)`].filter(Boolean).join(', ')}` : ': nothing to act on'}.`,
      hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: text + '\n\nThe push was not blocked. If a recommendation is serious (CLASH with another PR, RESTART RISK, unexported live edits, package not matching live, missing from .csproj), stop and tell the user before continuing.' } }));
  });
}

