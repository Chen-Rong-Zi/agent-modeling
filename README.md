# System model viewer

A local, read-only viewer built on React Flow and its official node, Handle, Edge,
Marker, Viewport, Controls, MiniMap and Background ecosystem. Its default model
is manually traced from the current implementation. It shows module boundaries,
declared data access, and explicit data flows. React Flow nodes represent modules
only; data identities are labelled directly on the connecting edges. Expanding a
module changes the viewing scope; it does not simulate execution or infer
undeclared behavior.

## Command-line tool

The package also ships a Node 20+ CLI named `system-model-viewer` (alias `smv`).
It is self-contained after installation: it does not need a clone of this
repository and does not need a separate conversion script.

```sh
npm install -g system-model-viewer

# or run without a global install
npx system-model-viewer serve model.json --port 3000

# validate the bundled examples from the package root
system-model-viewer validate examples/business-model.json
system-model-viewer validate examples/system.json
```

### serve

```sh
system-model-viewer serve <model.json> [--port 3000] [--host 127.0.0.1]
```

The input format is detected automatically:

- **Business model** (`model.json`): the flat `meta/actors/entities/states/
  transitions/apis/flows/integrations/dataFlows/crossApplication/evidence/
  assumptions/facts/coverage` shape described by `AGENT-MODELING-GUIDE.md`.
- **Viewer model** (`system.json`): the `AuthoredModel` shape
  `id/root/data/connections/chains`.

A business model is converted deterministically to an `AuthoredModel` in memory;
`GET /model` returns that projection. A viewer model is served byte-for-byte.
The server prints the actual address, including the system-assigned port for
`--port 0`. An occupied port is an error; the CLI never silently chooses another
port. A missing or unreadable model file, or invalid JSON, exits with status 2
before the server listens. `Ctrl-C` closes the server and exits with status 0.

### validate

```sh
system-model-viewer validate <model.json> [--root <dir>] [--json]
```

Evidence paths are resolved first against `--root` (default: the current working
directory). If the file is not found there, they are resolved against the model
file's directory. Only when neither location contains the file does validation
report an error. An explicit `--root` is still tried first. A path that escapes
the directory being tried is rejected, including through a symlink. Each error
reports a field path such as `transitions[3].evidence[1]` or
`model.json:meta.title`, the reason, a repair hint, and the evidence file/line
when one is available. `--json` prints a machine-readable array with `code`,
`message`, `path`, `file`, `line`, `hint` and `severity`.

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Passed; warnings do not block |
| `1` | Validation errors |
| `2` | File unreadable or JSON could not be parsed |

Warnings include support-only entities that are not referenced by a modeled
flow, missing optional display fields, and cross-application entries without an
explicit source/consumer endpoint.

### Read-only boundary

- `GET` and `HEAD` are supported; every other method returns `405` with
  `Allow: GET, HEAD`.
- `/model` returns `Cache-Control: no-store` and the exact bytes of the
  conversion result (or the original viewer file).
- Unknown paths return `404`.
- Plain and percent-encoded traversal is rejected before any file lookup and
  never returns model bytes.
- Static files come from a fixed whitelist (`/`, `/app.js`, `/style.css`);
  arbitrary paths are never read.

### Projection boundary

The business-model converter is deterministic and offline, but it is not a
semantic execution engine. Its limits are deliberate:

- Actors, entities, flow steps, integrations, cross-application entries and APIs
  become modules. Flow-step `system` strings become modules so data-flow
  endpoints can resolve to stable ids.
- Only `dataFlows` and `integrations` create edges. A `dataFlow` edge is built
  from its declared `from`/`to` text; an unmatched free-text endpoint becomes an
  explicit “declared endpoint” module instead of being silently dropped.
- `crossApplication` entries become modules and data identities but do not get
  an edge unless a `dataFlow` names them. The validator emits a warning for this
  known projection limit.
- Flow step order, state transitions, permissions, assumptions, coverage and
  evidence are not drawn on the canvas. They remain reviewable in the source
  model; evidence is never copied into the viewer model.
- The converter never invents missing fields, consumers, execution order or
  runtime behavior. Support-only tables may appear as unconnected modules.

### Bundled examples

- `examples/business-model.json` is a small, synthetic, self-contained business
  model created for this package. It validates with exit 0 and is the model used
  by the CLI self-tests and the `serve` demonstration. It is not a copy of the
  production model and makes no claim about a real repository.
- `examples/system.json` is a small, clean `AuthoredModel` with `flow` and
  `chains` metadata. It also validates with exit 0.
- The production model is used only as an external negative fixture during
  verification (set `SMV_OFFICIAL_MODEL` and `SMV_OFFICIAL_ROOT`). Its stale
  `E099` evidence pointer is intentionally left unchanged and must keep causing
  exit 1. The official model is not shipped in this package.

## Build and start

Install dependencies and build the viewer:

```sh
npm install
npm run build
```

Start the server with the curated model at `model/system.json`:

```sh
npm start
```

Open `http://127.0.0.1:3000`. Set `PORT` to change the local port. To inspect another model, run `node dist/src/server.js --model /absolute/path/to/system.json` after building.

## Test

Run the focused unit and server tests, which also compile the viewer and browser check:

```sh
npm test
```

This now runs both the existing viewer suite and the new CLI end-to-end suite.
Use `npm run test:viewer` for the viewer suite alone or `npm run test:cli` for
the CLI suite alone.

Run the real-browser acceptance check after `npm test`:

```sh
npm run browser
```

The browser check uses Linux, installed Google Chrome and its built-in DevTools
Protocol. It starts and stops a temporary local server and Chrome profile. It
checks that modules are the only native React Flow nodes, data names are rendered
on edges via official label/background support, every edge starts and ends on a
source/target Handle, labels do not cover nodes, handles or each other, the edge
SVG has non-zero CSS size, every declared data flow is visible in actual
screenshot pixels, pan preserves zoom, zoom controls change scale, read-only
nodes do not move, invalid refresh keeps the last valid view, narrow layout does
not clip, and no write requests are issued.

## Author the model

Maintain `model/system.json` from actual code: function inputs and returns, consumed fields, synchronous stages and DOM side effects. Requirements or intended architecture must not replace implementation facts. This supersedes the earlier conceptual-target model principle. Manual authoring avoids a mechanical source-file inventory; it does not relax code provenance.

The default model expands the refresh loop, parser/index construction, state transitions, scene/routing pipeline, and SVG updates. Data expands through actual fields, including `Scene → geometry → edges → references` and `ModelIndex → moduleAccess`. Select a module or a data label, then use **细化**; the button appears only when that object has described children/components. **抽象** returns outward. The old default model lacked those details; the navigation entry itself already existed.

See [code-to-model mapping](docs/code-model-map.md) for function/line references, branch and temporal semantics, retained fields and omissions. `parseModel` returns a discriminated success/error union; `deriveScene` consumes model/state, not ModelIndex. React Flow consumes the derived scene and owns viewport interaction; the legacy `renderScene` source is retained only for comparison and is not in the build or deployment path. Camera scale is separate from ViewState. The repository Node file adapter and the current Nginx deployment are distinct implementations of the model-fetch boundary.

Validate changes with `npm test` followed by `node dist/test/browser-check.js`. This is a finite code-derived model, not an execution engine or an automatic full-source parser. It cannot simulate union branches, time, mutation or recursive types; those limits are documented rather than replaced by invented flows.

## Read-only boundary

The server binds to `127.0.0.1`, serves the configured model through `GET /model`, and rejects non-GET requests with `405`. The viewer never writes to the model file. It stores navigation state only in the current browser session and may copy a stable reference when you request it. Do not expose the server on a network interface that other machines can reach.

## Inspecting routes and partial data

A connection may name either a whole data identity or one of its declared components; both interfaces must name that exact ID. A component keeps its containing business-data identity. Collapsing modules preserves the original endpoint and delivered scope. Click a branch endpoint to inspect its component reference and original module/port.

Data flows are drawn directly between module boundaries. Each edge carries a compact data-name label with a light background so it stays distinct from module titles without covering nodes, handles or other labels. Selecting an edge opens that data identity in the inspector. Component structure remains available through the inspector and model, not through a separate data-band node. Missing descriptions and details remain unspecified.

The browser check captures PNG screenshots and exercises pointer clicks, pane
panning, zoom, read-only node drag, polling recovery, invalid refresh retention,
narrow layout and read-only requests. Set `NATIVE_EVIDENCE_DIR` to a writable
evidence directory to retain the captures at a known location; otherwise a fresh
temporary evidence directory is used. The checker stops its own browser and
server. Evidence is separate from source and the independently maintained
acceptance directory.

Internal interface routes reserve separate channels for each data identity and interface. Explicit fanout shares one trunk; dots mark actual junctions, while a small break at a perpendicular crossing indicates no connection. Channels stay in the space around child cards.

Refine/abstract navigation controls screen magnification independently of layout. A model reload reanchors the current view without refitting its scale; overview restores the whole scene without clearing module or data expansion. When a large parent extends outside the focused viewport, a visible “上层” label retains its name while its containing frame remains in the scene. Browser regressions measure actual SVG screen transforms and label sizes, audit rendered route segments, and include the approved order example in all four expansion combinations.

Bindings and connectors share one obstacle-aware geometry planner. It routes through explicit boundary interfaces, keeps internal route bands inside their owning module, and avoids unrelated cards, containers, bands and labels. Shared segments retain every contributing route/endpoint reference and are drawn once only for the same explicit output family and compatible data identity. Rendering consumes the normalized segments rather than independently drawing connectors.

The browser regression audit checks every painted business path, including connector and in-band component transmissions; an unclassified path fails the check. It checks duplicate runs, obstacle intersections, genuine branch junctions and non-connecting crossings, as well as actual pointer selection and screen magnification. Fixtures in `test/fixtures/` preserve the independently reported shared-output, connector-through-card and adjacent-crossing failures. Forward and reversed layouts, internal bands, explicit component boundaries and expanded structures remain regression cases.

Routing reserves visible clearance between different output families. A crossing uses a mask owned by its vertical segment, so its gap cannot erase neighboring routes. Normalized subsegments own separate reference arrays: a shared interval has exactly its contributors, while an exclusive interval retains only its original references. Tests freeze normalization inputs and verify exact interval coverage under input permutations. Browser checks reconstruct each original reference path with its exact interfaces and scope, measure gap clearance from real turns/endpoints, and sample actual screenshot pixels in the minimal crossing case.

Arrow size, port dimensions, lane spacing and crossing gaps have an explicit SVG user-space contract. Routing reserves the complete receiving arrow and port area before planning any route, including later routes, and module channels leave room for those shapes. Marker size does not grow when a selected band changes its line width. Parent context labels use an unoccupied region or a separate layout row when the viewport is full; their whole clickable area stays away from business graphics. Resize and reload retain the operation’s screen scale. Long route captions are bounded to their band; their complete text remains in the SVG title and object inspector.

Browser checks reconstruct actual marker triangles and masked visible strokes, audit marker/route/port separation, and sample whole marker neighborhoods in the actual viewport screenshot. Parent-context cases also sample visible route continuity and exercise long names, pointer selection, reload, reorder and viewport resize.

For code-derived models, port scope paths can be longer than a card. Their visible labels are bounded to the card; truncated labels retain the full path in an SVG title and the selection inspector. This changes presentation only, not the endpoint, scope or transmitted data identity.
