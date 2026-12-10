---
name: shesha-form-diff
description: Read-only checks and debugging of Shesha forms (0.45+ over the API; 0.43 and older through the local DB) across the live backend (local and/or a remote server such as dev), local .shaconfig packages, the current branch, the main branch and other people's unmerged branches. Answers "is anyone busy with these forms?" for one or many forms (last save per server - designer edit vs package import, who, when - plus unmerged branch packages that touch them and clashes with other open PRs), lists everything edited recently on a server, and gives a component-level diff for one form that names the exact setting changed, with plain recommendations (export, commit, merge main first, restart risk). Use when the team asks who is working on a form, before starting on a form, before exporting or committing a form package, before restarting the backend after live edits, to diff a form between two .shaconfig files, to debug a form that broke (an earlier saved revision against live, or dev against local), or to review the form changes in a pull request (optionally published as an artifact link for reviewers).
---

# Shesha form diff

All commands run the bundled Node script (Node 18+, no npm install) from anywhere inside the project repo:

```bash
FD="<skill-base-dir>/scripts/form-diff.js"
```

Main backend: `SHESHA_BACKEND_URL` (default `http://localhost:21021`), `SHESHA_USER` / `SHESHA_PASSWORD` (default `admin` / `123qwe`).
Second server for `--other`: `SHESHA_OTHER_USER` / `SHESHA_OTHER_PASSWORD`. Load those from the project's `.env` and never print them:

```bash
set -a; . ./.env; set +a
export SHESHA_OTHER_USER=... SHESHA_OTHER_PASSWORD=...   # map from the project's own .env names
DEV=https://<project>-api.<host>                          # the remote backend to compare with
```

## First run: offer the push check (once per user)

Before the first command, run `node "$FD" --hook-status`:
- If the result is `not installed`, ask the user once: "Install the form check that runs before AI pushes? Before Claude pushes a branch that changes a .shaconfig, it checks those forms (who else is on them, clashes with other PRs, live vs package, .csproj, restart risk) and warns; it never blocks the push." Then:
  - if they say yes, run `--install-hook`;
  - if they say no, run `--decline-hook`.
- If the result is `installed` or `declined`, say nothing and do nothing.

`--uninstall-hook` removes it. `--hook-status` also re-points an installed hook at the current skill folder, so it keeps working after a plugin update.

What the check does:
- It adds a single PreToolUse hook (`scripts/push-check.js`) to `~/.claude/settings.json`, after making a backup.
- It does nothing unless the command is a `git push` from a branch whose commits change a `.shaconfig` compared with `origin/main`. That non-push exit takes about 0.2 s.
- When it runs, it checks every form in the branch's packages for other people's work and clashes, and runs the full diff on up to 8. It hands the results to Claude, which must stop and tell the user about serious ones.

## 1. Who is busy with these forms? (one or many)

```bash
node "$FD" formA formB formC --other $DEV --fetch
# names can be comma-separated; "Module/name", or a bare name (module from SHESHA_MODULE, else the newest committed package)
# one form: add --status to get this view instead of the full diff
```

For each form, it shows:
- **local / dev**: the last change, and whether it was
  - `EDITED by <user>, not in any package yet`: someone changed it in the designer and hasn't exported it. This is work in progress.
  - `saved by <user>`
  - `package import`: it came from a deployment or a startup import, so nobody is editing it.
  - On your own local backend the user reads `you (admin)`.
- **branch**: every origin branch active in the last `--since` (default `14d`) that has an unmerged package containing the form, with the PR number, the package, and the last commit's time and author (`you` for your own commits).

`--fetch` runs `git fetch --prune origin` first. Without it, the branch list is only as fresh as your last fetch.

### Clashes with other PRs (read-only)

Both who is busy and the full diff compare your unmerged package for each form with every other open branch that ships the same form. Results appear in the output only: the skill never comments on, votes on or changes a PR.
- `! CLASH with PR <n> <branch> (<author>)` means the two packages hold different content. It says which side lacks which changes, and who undoes whom depending on merge order.
- PR numbers come from git (`refs/pull/*/merge`, on Azure DevOps and GitHub), not a hosting API. A branch with no open PR shows as `branch`.
- A branch with the same content as yours is not reported.

## 2. What changed recently on a server?

```bash
node "$FD" --recent 4h --other $DEV
```

Lists every configuration item changed in that window on local and dev, newest first, with the same edited-or-imported label.

## 3. Full diff of one form

```bash
node "$FD" <Module>/<form> [--other $DEV] [--base origin/main] [--fetch]
node "$FD" <form> --compare old.shaconfig,new.shaconfig
```

What it reports:
- **Live (local)**: the last save and the revision history. "imported from <package>" names come from the local DB.
- **Local package**: its git state, and whether it is missing from the `.csproj`.
- **Base package**: commit time and author.
- **`--other`**: diffs that server too.

How changes are shown:
- `+` added, `-` removed, `~` changed component, then one line per changed setting with its full path, such as `permanentFilter.and[1] (query builder)`, `hidden (hide)` or `formSettings.onAfterDataLoad`. Long scripts are shown from the first changed character.
- `(moved)` means the component has a new parent.
- `!` marks a change to `modelType`, `access` or `permissions`.

Recommendations:
- export live edits;
- commit the package;
- add the package to the `.csproj`;
- not merged yet;
- merge the base first;
- **RESTART RISK**, when an embedded package this DB has never imported differs from live;
- **CLASH** with another open PR.

## 4. Debug a form: what changed between saves?

When a form "worked yesterday", diff an earlier saved revision against live, or two revisions against each other:

```bash
node "$FD" <form> --rev 21        # v21 -> live
node "$FD" <form> --rev 20..21    # v20 -> v21
# on a remote server: SHESHA_BACKEND_URL=$DEV SHESHA_USER=... SHESHA_PASSWORD=... node "$FD" <form> --rev <n>
```

It prints the revision list first: number, time, and "saved by <user>" or "package import".
- Designer saves keep their JSON, so they can be diffed.
- Package imports store no JSON. For those, diff the package files with `--compare`.

Other debugging uses:
- **Works on dev but not local** (or the reverse): `<form> --other $DEV`. Every component that differs between the two servers is listed.
- **Did my fix land?** The full diff shows whether live matches your package and main.

## 5. Visual report (GitHub-style)

Add `--html` to any mode. It writes one self-contained HTML page and opens it in the browser. Add `--out <file>` to choose the path and `--no-open` to skip opening it.

What the page shows:
- **Where this form lives**: cards for the running app, your package file and the merged branch, each with a status dot.
- **What to do next**: the recommendations, coloured by severity.
- **The diff**, laid out like a pull request's *Files changed* tab: one collapsible box per component, a file list on the side, Added / Removed / Changed / Moved labels, +/− counts, line numbers, unified or split view. Each changed box starts with a "Changed:" line naming the exact settings, and each red/green block is labelled with the setting it sits in.
- **Help**: a "New here? How to read this page" section explains every term.

The who-is-busy page is a table with a plain verdict for each form: *Free to work on*, *Work in progress on a branch* or *Someone is editing it*.

## 6. Review a PR's form changes

```bash
node "$FD" --pr <number|PR link>
node "$FD" --pr <number|PR link> --html --no-open --out <file>
```

- Finds the PR through git (`refs/pull/<n>/merge`), so a reviewer needs only a clone of the repo. It never calls a hosting API and never comments on the PR.
- For every form in the PR's added or changed `.shaconfig` packages, it diffs the newest package on the PR's target branch against the PR's package.
- Recommendations: clashes with other open branches (the PR's own branch left out), a target branch with a newer package for the form (the PR is built on old content), and packages missing from the `.csproj`.
- Takes about 40 s on an 11-form PR; most of it is scanning other branches for clashes.

**Sharing it as a link (artifact).** When the user asks for a link, or when opening a PR that contains a `.shaconfig` and the user agrees:
1. Run `--pr <n> --html --no-open --out <scratchpad>/pr-<n>.html`.
2. Publish that file as an artifact (the claude-artifacts `publish_files` tool), title `PR <n>: form changes`.
3. Give the user the link and tell them it is private to them: they must share it with their organisation from the artifact page before reviewers can open it. Claude cannot change sharing.
4. Adding the link to the PR description is part of creating or editing the PR, so it needs the user's go-ahead like the PR itself. Never post it as a PR comment.

The page holds the forms' markup (scripts, filters, permissions): keep it shared inside the organisation, never public.

## Limits and rules

- Read-only. It never pushes markup, exports or commits. Act on its findings only through the project's normal gates.
- Opening a form in the designer leaves no trace. Only saves show, so "nobody saved it" is not proof that nobody has it open.
- On an import, the stored modifier name isn't who ran the import, so imports show no name.
- The same form has a different id on each server, so matching is always by module and name.
- Server times carry no offset; they are read as this machine's time zone.
- The DB history in mode 3 is only shown when `SHESHA_BACKEND_URL` is localhost. It reads `backend/src/*Web.Host/appsettings.json` and needs `sqlcmd` (SQL Server). Without them, everything else still works.
- Tested on Shesha 0.46 and 0.45.1. Both per-file and wildcard (`ConfigMigrations/*.shaconfig`) `.csproj` entries are understood.
- Shesha 0.43 and older: versions are separate rows (Draft, Ready, Live, Cancelled, Retired). With a local backend the skill reads them from its DB (`dbo.Frwk_ConfigurationItems`): the full diff lists the versions, and who is busy / `--recent` flag an open **Draft or Ready** version as unpublished edits. `--rev` diffs any two versions straight from the DB (forms over 1 MB are read in chunks). A remote 0.43 server has no tree-node API, so those modes need the local DB. Verified against a 0.43 database, not yet against a running 0.43 API.
- Only `ConfigMigrations/*.shaconfig` files count as packages, so upload copies such as `App_Data/Upload` are ignored.
- If a form is not found and the server has no such module, the skill says so. That usually means another project's backend is running on the same port.
