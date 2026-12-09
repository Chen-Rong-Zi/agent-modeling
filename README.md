# System model viewer — merged v11

A local, read-only viewer and Node 20+ CLI for business models and viewer
`AuthoredModel` files, built on React Flow's official node, Handle, Edge,
Marker, Viewport, Controls, MiniMap and Background ecosystem.

This candidate integrates three lines of work:

- **rf20 runtime** — model upload, session persistence, expanded-scene drag
  performance, edge/label repair, and the traceable flow-chain bar.
- **CLI layer** — `serve` / `validate`, deterministic business-model projection,
  threat-resistant static serving, and package metadata.
- **Bidirectional query** — a read-only query panel in normal document flow that
  locates explicit flows from modules/data and modules from flows.

Status: **v1.2.0**. See `INTEGRATION-REPORT.md` for the integration decisions
and evidence index.

**Default published model:** `site/model.json` now models the
`system-model-viewer` project itself (`id: system-model-viewer`, root
“系统模型查看器”): 40 modules, 43 explicit connections and 10 chains covering
the UI, CLI, delivery, data-asset, external-dependency and runtime layers.
The previous EMS trip/cash-advance example is preserved at
`examples/models/trip-cash-advance.json`; `model/system.json` remains the local
CLI fixture used by the existing test suites.

### v1.2.0

- **Static hosting** — `build` / `export` emits a self-contained viewer and
  `.github/workflows/pages.yml` deploys it to GitHub Pages.
- **query / trace CLI** — read-only module/flow queries and recursive
  field-to-provider tracing with deterministic JSON.
- **system-modeling skill** — `skills/system-modeling/` documents the modeling
  workflow, schema reference, stop rules and worked examples.

## Quick start

```sh
npm install
npm run build

# Serve the local CLI fixture (trip/cash-advance) through the CLI
npm start

# Or serve the published self-model used by GitHub Pages
node bin/system-model-viewer.js serve site/model.json --port 3000

# Or run a specific model
node bin/system-model-viewer.js serve examples/system.json --port 3000
```

Open `http://127.0.0.1:3000`. The server prints the actual bound address,
including the system-assigned port when `--port 0` is used.

## Command-line tool

The package ships a Node 20+ CLI named `system-model-viewer` (alias `smv`).
After installation it needs no repository clone and no separate conversion
script.

```sh
system-model-viewer serve <model.json> [--port 3000] [--host 127.0.0.1]
system-model-viewer validate <model.json> [--root <dir>] [--json]
system-model-viewer build <model.json> --out <dir> [--base-path ./] [--title "..."]
system-model-viewer query module <model.json> --id <id> | --name <name>
system-model-viewer query flow <model.json> --id <flowId>
system-model-viewer trace <model.json> --module <id> --field <name> [--depth N] [--json]
```

### serve

The input format is detected automatically:

- **Business model** — the `meta/actors/entities/states/transitions/apis/flows/
  integrations/dataFlows/crossApplication/evidence/assumptions/facts/coverage`
  shape.
- **Viewer model** — the `AuthoredModel` shape `id/root/data/connections/chains`.

A business model is projected deterministically to an `AuthoredModel` in memory;
`GET /model` returns that projection. A viewer model is served byte-for-byte.
A missing or unreadable file, or invalid JSON, exits with status 2 before the
server listens. `Ctrl-C` closes the server and exits with status 0.

### validate

Evidence paths are tried first against `--root` (default: the current working
directory), then against the model file's directory. An explicit `--root` stays
first. Path escaping, including through symlinks, is rejected. Each issue
reports a field path, reason, repair hint, and evidence file/line when available.
`--json` prints an array with `code`, `message`, `path`, `file`, `line`, `hint`
and `severity`.

| Exit | Meaning |
| --- | --- |
| `0` | Passed; warnings do not block |
| `1` | Validation errors |
| `2` | File unreadable or JSON could not be parsed |

### build

`build` writes a self-contained static viewer with the validated model embedded
in the page:

```sh
system-model-viewer build model/system.json --out _site
```

The output contains `index.html`, `app.js`, `style.css` and
`model-embedded.js`. Open `_site/index.html` directly from disk, or serve the
directory from any static host. The model is projected exactly as in `serve`
mode and then loaded through the same React Flow projection, query and
persistence pipeline. The static bundle has no `/model` request path and never
contacts a backend.

`build` runs the same validation as `validate` before writing anything. Errors
exit with code 1 and malformed or unreadable JSON with code 2; no output
directory is produced. Warnings are printed and do not block the build. The
output directory is replaced atomically only after validation succeeds.

- `--base-path <path>` overrides the asset URL prefix. The default `./` keeps
  every reference relative, so project pages work under `/agent-modeling/` and
  from `file://`. A value such as `/agent-modeling/` is also accepted.
- `--title <text>` sets the browser title.
- `build` and its alias `export` are equivalent.

The `?top=hidden` and `?top=shown` query parameters work in static mode.
Navigation, viewport, expansion and dragged offsets persist in `sessionStorage`
across reloads, and upload-local-model remains available without a server.

### query module

Prints one JSON object with the module identity, its containment path, ports,
incoming and outgoing boundary flows, and each flow's producer-to-consumer
module chain. For a container module, `internalBoundaries` maps every external
flow port to the internal entry/exit endpoints reached through `ports[].bind`.
An unbound port reports `bound: false`; a branching binding reports
`ambiguous: true` and lists every candidate instead of choosing one.

```sh
system-model-viewer query module model/system.json --id trip-persistence
system-model-viewer query module model/system.json --name 出差持久化
```

`--name` is Unicode NFKC-normalized and case-insensitive. A unique exact name
wins; otherwise a unique partial match is accepted. An ambiguous or unknown
selector exits with status 1.

### query flow

Prints one JSON object for an exact flow id: producer, consumer, payload,
ordered module chain, real edges from the model's connections, and every data
field with its display path and id path. When one connection fans out to
several targets, `chains[]` contains one entry per target.

```sh
system-model-viewer query flow model/system.json --id F-C-DF-TRIP-PERSIST
```

The ordered chain comes from existing connections that carry the same data
identity. Edges are only the connection keys already present in the model; the
command never synthesizes an edge or writes the file.

### trace

Walks upstream from `--module`/`--field`. The field is matched against incoming
flow data identities by id, name, full path, component fields, and partial
substring (NFKC-normalized, case-insensitive). Every provider records the tuple
`(consumer, field, flow, provider, evidence)`. The provider's own boundary
inputs are then resolved recursively, up to `--depth` provider hops (default 3).

```sh
system-model-viewer trace examples/system.json --module mapper --field record
system-model-viewer trace model/login-system.json \
  --module session-manager --field authenticated-user --depth 3 --json
```

The text output is a tree. `--json` prints the stable schema:
`schemaVersion`, `command`, `model`, `input`, `status`, `summary`, `tree`,
`cycles`, `unresolved`, `gaps`, `boundaries`. Ambiguous providers, ambiguous
field entries, and ambiguous internal bindings are reported in `unresolved`;
the command never guesses between candidates. Cycles, leaves, unbound
boundaries, visited providers and depth truncation are listed separately.

| Exit | Meaning |
| --- | --- |
| `0` | Result found; trace resolved (gaps/cycles may still be reported) |
| `1` | Input/model error, unknown id, or selector not found |
| `2` | Trace is partial because `unresolved` is non-empty |

All query/trace JSON uses insertion-ordered keys, deterministic array order and
two-space indentation, so repeated runs over the same model are byte-identical.
`trace` only reads the model; it never rewrites it.

The agent-facing operating manual lives in
`skills/system-modeling/SKILL.md`; the schema quick reference is
`skills/system-modeling/references/model-schema.md`.

## Static hosting / GitHub Pages

The repository ships the project's own model at `site/model.json` and a Pages
workflow at `.github/workflows/pages.yml`. The default model id is
`system-model-viewer`; it is not a business-case demo. The workflow builds
`_site` and deploys it with `actions/deploy-pages` whenever `site/model.json` or
the viewer source changes.

The former default, the EMS trip/cash-advance `AuthoredModel`, now lives at
`examples/models/trip-cash-advance.json`. It is kept as a real, valid example;
`model/system.json` is still the separate local CLI fixture.

To update the published model:

1. Replace `site/model.json` with the validated viewer or business model.
2. Commit and push to `main`.
3. The workflow runs `validate` through `build`; a model error fails the job and
   leaves the previous deployment online.

The expected project URL is
`https://chen-rong-zi.github.io/agent-modeling/`. Before the first deployment,
enable Pages with **GitHub Actions** as the source in the repository settings.
The `pages` and `id-token` permissions and the `github-pages` environment are
already declared in the workflow.

Static mode is a snapshot: there is no server poll, refresh reads the embedded
model, and a new model appears only after rebuilding. The embedded JSON is
public, so do not publish secrets in the model. Evidence paths are validated at
build time but are not bundled.

### Read-only HTTP boundary

- `GET` and `HEAD` are supported; other methods return `405` with
  `Allow: GET, HEAD`.
- `/model` returns `Cache-Control: no-store`.
- Static files come from a fixed whitelist (`/`, `/app.js`, `/style.css`).
- Unknown paths and plain or percent-encoded traversal return `404` before any
  file lookup.

### Projection boundary

- Actors, entities, flow steps, integrations, cross-application entries and APIs
  become modules. Flow-step `system` strings become modules so data-flow
  endpoints resolve to stable ids.
- Only `dataFlows` and `integrations` create edges. A free-text endpoint becomes
  an explicit declared-endpoint module instead of being silently dropped.
- `crossApplication` entries become modules and data identities but do not get an
  edge unless a `dataFlow` names them. The validator emits a warning.
- Flow-step order, state transitions, permissions, assumptions, coverage and
  evidence stay in the source model; they are not drawn on the canvas.
- Business-model categories are projected as flat root modules. rf20 reserves
  nested modules for real runtime boundaries and requires an internal-to-external
  flow through every container, so category containers would otherwise be
  rejected or need fabricated boundary flows.

## Viewer runtime

### Upload and local mode

The toolbar's **上传模型** entry reads a local JSON file (5 MB limit) and switches
the viewer to local-model mode without a write request. Local mode pauses the
two-second server poll and offers **恢复默认模型**. A malformed file, schema
failure, or semantic failure keeps the previous valid canvas and shows the issue
path and message.

### Persistence

Navigation state is stored only in `sessionStorage`:

- `system-model-viewer:view` — expanded modules/data, focus, selection.
- `system-model-viewer:reactflow-viewport` — pan/zoom.
- `system-model-viewer:node-offsets:v1` — dragged module offsets.

Reloading restores the expanded scene, viewport and module positions. The model
file and query catalog are never written.

### Expanded-scene drag performance

Node positions during a drag are accumulated in refs and flushed once per
animation frame. Offsets are committed on release; edge geometry signatures and
label layout are reused while dragging, and labels resume after the drag. The
default 74-module / 65-data / 85-connection model can be fully expanded and
dragged without a >200 ms long task in the recorded run; see
`evidence/integration-20261207/perf/`.

### Traceable flow-chain bar

The flow legend and chain bar stay above the canvas. Selecting a chain highlights
only that chain's edges, lists each step's kind, direction, producer, consumer,
payload and trigger/postcondition, and focuses a producer/consumer pair when a
step is clicked. The bar has bounded height and internal scrolling; it does not
overlay the canvas.

## Bidirectional query

The toolbar's **查询** entry opens a query panel in normal document flow above the
canvas and below the chain bar. Opening it collapses the inspector so the canvas
keeps a usable height; the inspector can be reopened normally.

- **模型 → 数据流** matches module ID/name and data ID/name/path with Unicode
  normalization, case-insensitive partial matching. Each result shows flow ID,
  chain name, source, target and data identity. Clicking reveals only the needed
  ancestors, selects the data identity, fits the route, and highlights the edge
  plus endpoint modules.
- **数据流 → 模块** filters by flow ID, chain name, data identity, endpoints,
  trigger and postcondition. The ordered module list shows start, unambiguous
  intermediate modules, and end. Clicking a module locates it and highlights the
  module plus that flow's links.

The catalog is built from the current `AuthoredModel`; it works for a raw viewer
file and for a projected business model. It reads existing connections and
containment only, and does not write the model or session storage. A
`crossApplication` identity without a `dataFlow` stays unconnected and the panel
says so explicitly.

## Build, test and package

```sh
npm run build                 # TypeScript + CLI bundle + viewer bundle
npm test                      # viewer + CLI + query unit/server suites

npm run browser               # upload, drag, refresh, narrow layout, HTTP boundary
npm run browser:flows         # chain bar and edge routing at both viewports
npm run browser:query         # query at 1440x900 and 375x667
npm run browser:persistence   # reload restores viewport, expansion and offsets
npm run browser:static        # embedded model, subpath, file://, no /model request
npm run perf                  # expanded-scene pointer and frame measurements

npm run runtime:prepare       # copy the six runtime files into runtime/
npm run runtime:verify        # feature markers + model scale + SHA256
npm pack                      # tarball; prepack runs the build
```

Browser suites use installed Google Chrome. Set `CHROME_BIN` if it is not on the
default path. Set `NATIVE_EVIDENCE_DIR`, `FLOW_EVIDENCE_DIR`,
`QUERY_EVIDENCE_DIR`, `PERSISTENCE_EVIDENCE_DIR` or `PERF_EVIDENCE_DIR` to keep
their screenshots and summaries.

## Runtime files

`runtime/` is a six-file snapshot for verifying that the deployed surface keeps
the rf20 features:

| File | Source | Role |
| --- | --- | --- |
| `app.js` | `dist/public/app.js` | viewer, upload, query, drag, chain bar |
| `index.html` | `public/index.html` | static entry |
| `style.css` | `dist/public/style.css` | viewer + React Flow + query CSS |
| `react.css` | `public/react.css` | module/edge/handle presentation |
| `model/system.json` | `model/system.json` | 74 modules / 65 data / 85 connections |
| `nginx.conf` | `nginx.conf` | read-only routing contract |

`npm run runtime:verify` is the reproducible check. It fails if any required
upload, persistence, drag/performance, chain-bar, query, or read-only marker is
missing, or if the default model scale changes.

## Known limits

- Query intermediate paths stop at a branch, cycle, or ambiguous entry; the panel
  does not infer execution order.
- Only explicit connections become flow edges; unconnected cross-application data
  is reported and left unconnected.
- rf20 rejects duplicate flow IDs. Query still keys results per connection, but
  duplicate IDs are a model error under the merged contract.
- On 375×667 the query results use page-level vertical scrolling rather than
  covering the canvas or chain bar.
- The repository's historical `browser:edge-repair` check retains its known
  baseline failure; it is not used as a release gate here.

## Author the model

Maintain `model/system.json` from actual code: function inputs and returns,
consumed fields, synchronous stages and DOM side effects. Requirements or
intended architecture must not replace implementation facts. The model is not an
execution engine; it cannot simulate union branches, time, mutation or recursive
types, and those limits are documented rather than replaced by invented flows.

See `docs/code-model-map.md` for function-level references and retained
omissions.
