# Replacing the `map` component with `mapBoundary`

`@shesha-io/enterprise` 8 (the 0.46 line) removed the Leaflet-based `map` component. A form that
still uses it renders **`Component 'map' not registered`** where the map was. Nothing fails at
build or start-up.

`mapBoundary` (Mapbox GL) absorbed every `map` feature: single point, layers of entity points with
filters, quick view, custom URL. The rewrite is mechanical except for one input only the app owner
can supply: a **Mapbox access token**. `map` needed none; `mapBoundary` renders nothing without one.

Enterprise 8 also dropped `breadcrumb`, `calendar`, `contentFields`, `diffViewer` and
`structuredList`. Those have no replacement in the package; search for them the same way.

---

## §1. Procedure

1. **Find them.** `node scripts/migrate_map_component.mjs <repo>/backend/src` reports every form
   whose newest package copy holds a `map`. Add `--all-versions` to see historical copies.
2. **Get the token.** Ask the owner for a Mapbox *public* token (`pk.…`). It ships to the browser
   by design, but it is still the owner's account. Never invent one or reuse one from another app.
3. **Fix the database copy.** The packages are history; the database is what renders (see
   [config-packages.md](config-packages.md) §2). For each form: read it with
   `FormConfiguration/GetJson?id=`, run the script on the file with
   `--write --access-token <token>`, and push it with `UpdateMarkup`. For more than one form,
   dispatch the **fleet-transformer** agent with this script as the transform. That agent pushes one
   pilot form first and only rolls out to the rest after the pilot is verified.
4. **Ship it.** Export the fixed forms into a **new** package. `--out <dir>` writes each migrated
   form as `<Module>/form/<name>.json`, ready to package
   ([config-packages.md](config-packages.md) §5).
5. **Verify.** Re-run the script over the new package and the exported forms: exit `0` means no
   `map` remains and every `mapBoundary` has a token. Then look at each page (§3).

---

## §2. What the script changes

| `map` | `mapBoundary` | Why |
|---|---|---|
| `type: "map"` | `type: "mapBoundary"` | |
| `version` | removed | `mapBoundary` upgrades settings through its own migrator chain; a carried-over version skips it |
| `mapType: "single"` | `mapType: "singlePoint"` | `"layers"` is unchanged |
| `defaultZoom` (default 6) | `zoomLevel` (number) | written explicitly; `mapBoundary` would otherwise default to 15 |
| `width` (unitless = `%`, default 100%) | `desktop`/`tablet`/`mobile` `.dimensions.width` | `migratePrevStyles` keeps an existing breakpoint value |
| `height` (unitless = `vh`, default 100vh) | same, `.dimensions.height` | a leftover top-level `height` would be re-read by the style migration with a different unit |
| `color` | `iconColor` | |
| `customIcon: false` + `icon` | `icon` removed | `map` never showed it |
| layer `visible` | layer `isHidden` (inverted) | |
| layer `iconSize` (number) | string | |
| layer `chosen`, `selected` | removed | drag-and-drop leftovers from the old layers editor |
| — | `accessToken`, `content: {id, components: []}`, `hideLabel: true` | required by `mapBoundary` |

Everything else passes through unchanged: `latitude`/`longitude` expressions, `defaultLat`/`defaultLng`,
layer `filters`, `entityType`, `customUrl`, `quickViewForm`, `ownerId`, `getEntityUrl`.

**Older forms hold the same component two to four times.** The same child sits under both
`components` and `content.components` or `columns[i].components`. The script migrates every copy
identically and reports it once, with the number of copies.

Safety: the script refuses to write a form if the set of component ids changes or a `map` survives.
It never edits a `.shaconfig`.

---

## §3. Checking on screen

The script proves the configuration. It cannot prove the page works:

- The map draws, at the old size, and is not blank. A blank map usually means a wrong or restricted
  token. Check the browser console for Mapbox 401s.
- Layer maps show their pins, and changing a filter field re-queries.
- Clicking a pin opens the quick view form.
- The default tiles are Mapbox `streets-v12`, not OpenStreetMap, so the map will look different
  even when it is correct.

`mapType` unset is reported, not guessed: set it to whatever the map used to show.

**Known upstream defect: filtered entity layers break (enterprise 8.0.1-beta1).** No pins appear,
and filters never apply. Four causes, all in the package's `mapBoundary` hook and
`evaluateFilterAsync`:
- an all-empty filter is sent as the string `filter=null` (400);
- layer data loads once, from `useFormData()`, which does not follow field edits on 0.46;
- a string entity type (`SM.Case`, as converted from `map`) gets no metadata, so reference-list
  values go out as `"3"` (400);
- unset clauses stay in the `and` as `null` (400).

These are fixed in pd-enterpriseproject but unreleased at the time of writing. Check that the
installed enterprise build includes the fix before signing off a map page. On a build without it,
do not strip the filters to make pins appear: that silently changes what the page shows.

Forms carried over from 0.43 can also break their own filter inputs. A date-range `onChange` that
calls `value[0].toISOString()` throws on 0.46, so `firstDate` / `secondDate` are never set.

Calibration from one host app: 4 forms in the newest packages, 32 occurrences across all package
versions, up to 4 copies per form.
