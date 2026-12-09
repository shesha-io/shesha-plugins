---
name: upgrade-to-0-46
description: Upgrades a Shesha application from the 0.43 line or an internal 0.0.0-build line to Shesha 0.46.0. Covers NuGet and npm version pinning, the Configuration Items rewrite, Abp 10.3 and removed framework APIs, the Next 16 frontend stack, Configuration Studio, and the migration failures that only appear at start-up. Use when the user asks to upgrade Shesha, move to 0.46, or is debugging SqlException or TypeLoadException failures after such an upgrade.
---

# Upgrade to Shesha 0.46.0

Upgrade a Shesha application to Shesha `0.46.0` based on $ARGUMENTS.

## The one thing to internalise first

A clean build proves almost nothing here. Three of the four failure classes below are invisible at compile time:

- **Version drift** resolves silently to the wrong package
- **Companion packages** compiled against 0.43 fail at *type load*, not compile
- **Migration failures** only happen when the app first talks to a database
- **Config-package defects** survive all of the above and are only visible on screen

Budget accordingly: compiling is the early, easy part.

## Phases

Work in this order. Each phase surfaces problems the previous one was hiding.

| # | Phase | Reference |
|---|-------|-----------|
| 0 | Pre-flight sweep (`scripts/preflight_sweep.py`) — repeat after each change | [references/preflight-and-test-run.md](references/preflight-and-test-run.md) |
| 1 | Feeds, credentials, version pins | [references/packages-and-feeds.md](references/packages-and-feeds.md) |
| 2 | Backend code migration | [references/backend-apis.md](references/backend-apis.md) |
| 3 | Frontend stack + Configuration Studio | [references/frontend-stack.md](references/frontend-stack.md) |
| 4 | Start-up / migration failures | [references/migration-failures.md](references/migration-failures.md) |
| 5 | Config packages — layout and data-context breaks | [references/config-packages.md](references/config-packages.md) |
| 5a | Removed `map` component → `mapBoundary` (`scripts/migrate_map_component.mjs`) | [references/map-to-mapboundary.md](references/map-to-mapboundary.md) |

## Target versions

```xml
<!-- backend/Directory.Build.props -->
<SheshaVersion>0.46.0</SheshaVersion>
<TargetFramework>net10.0</TargetFramework>
```

```jsonc
// adminportal/package.json
"@shesha-io/reactjs": "0.46.0",
"react":  "^19.2.4",   "next":       "^16.3.1",
"antd":   "^6.6.2",    "antd-style": "^4.1.0"
```

Verify the resolved graph, not the declared versions:

```bash
dotnet restore && python -c "import json;d=json.load(open('obj/project.assets.json'));t=next(iter(d['targets'].values()));print([k for k in sorted(t) if k.startswith('Shesha')])"
```

## Order of operations that actually works

1. **Fix feeds first.** A disabled or unauthenticated feed reports missing packages as though they do not exist. Diagnosing anything else before this wastes hours.
2. **Pin exactly** (`[0.46.0]`) until the resolved graph is proven correct.
3. **Backend compiles** — expect a cascade: each fixed project reveals the next one's errors.
4. **Run the app against a real database.** This is where the upgrade is actually tested. Follow the
   test run procedure ([references/preflight-and-test-run.md](references/preflight-and-test-run.md) §4):
   a fresh restore of a pre-upgrade database every time, two starts, the log file as well as the
   console, then a page-by-page comparison with the old version.
5. **Frontend last** — it is independent and rarely blocks the backend.
6. **Then read the shipped config packages.** Flattened containers and out-of-context `selectedRow`
   pass every gate above. Phase 5.
7. **Reconcile the forms** — once the backend starts cleanly against an upgraded database, run `shesha-upgrade-reconciler` to make the application's forms look and behave as they did before the upgrade.

## Do not trust these signals

| Signal | Why it misleads |
|---|---|
| `dotnet build` succeeds | Says nothing about type load or migrations |
| `NU1101 no packages exist with this id` | Usually a *disabled* or unauthenticated source |
| A migration is in `VersionInfo` | May have been backfilled, never executed |
| A `.shaconfig` in the repo looks correct | The upgrade writes layout damage to the *database*, not the package |
| `npm view <pkg> version` | Returns the `latest` dist-tag, not the newest version |
| Another project "works" | Its packages may only be in the global cache |
| `column_id` has no gaps | bacpac import renumbers, destroying the evidence |
| A package ships the app's copy of a framework form | Without code-side exposure and the app as root module, it is an unrelated form (phase 5 §4) |
| The API root works locally | `defaultEndpointAccess = 5` in a dev database masks the 401 deployed environments get |
| Every migration succeeded | The DB health checker still refuses to start on disabled or untrusted foreign keys (phase 4 §6d) |
| The Dockerfile was not touched by the upgrade | `sdk:8.0` / `aspnet:8.0` cannot build or run net10.0 (phase 2 §11) |

## Verification checklist

- [ ] Pre-flight sweep shows no migration clashes or duplicates, and every package finding is fixed or explained
- [ ] `dotnet restore` clean, and resolved `Shesha.*` are all `0.46.0`
- [ ] No package still declaring `Shesha.Framework 0.43.x` (see phase 1 — this is the TypeLoadException source)
- [ ] Backend builds, **including projects outside the main .sln**
- [ ] App starts twice cleanly on a **fresh restore** of a pre-upgrade database and serves an authenticated endpoint
- [ ] Adminportal typechecks and `/configuration-studio` returns 200
- [ ] Config packages swept for flattened containers and out-of-context `selectedRow`
- [ ] `migrate_map_component.mjs` exits 0 over the database forms and the new package: no `map` left, every `mapBoundary` has the owner's Mapbox token
- [ ] Any form fixed in a designer has been re-exported into a new package and committed
- [ ] Every component `settings.ts` is tabbed (`addSearchableTabs`) and uses `addSettingsInput` / `addSettingsInputRow` (phase 3 §4)
- [ ] Root module is the app module (`frwk.modules.is_root_module`), and every overridden framework form is exposed, not just packaged (phase 5 §4)
- [ ] No duplicate `frwk.setting_values` per setting/app/user, and no configuration-only module soft-deleted (phase 4 §6c)
- [ ] Every `SheshaModuleInfo` name is unique, with the old name's settings and editor forms moved (phase 2 §7)
- [ ] No custom `*CrudAppService` collides with a generated one on its first boot (phase 2 §8)
- [ ] Every endpoint an external system calls (callbacks, webhooks) still answers without a user token (phase 2 §5)
- [ ] No disabled or untrusted foreign keys or disabled triggers on restored databases (phase 4 §6d)
- [ ] Who holds the `Admin` role reviewed on each deployed environment (phase 2 §10)
- [ ] Docker images build on `10.0` (phase 2 §11)
- [ ] First sign-in on a fresh browser profile loads the app without a refresh (phase 3 §5)
- [ ] Every page and detail tab compared against the pre-upgrade site, same record ids (phase 5 §6)
- [ ] Any migration workaround is written down and owned by a ticket

Now perform the upgrade described in: $ARGUMENTS
