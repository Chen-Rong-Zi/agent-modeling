# Agent instructions

`model/system.json` describes the current implementation, manually traced from actual functions, types, calls and field consumption. Code is the source of truth. Requirements, planned architecture and prose are not evidence of implemented behavior. This replaces the earlier target-architecture modeling principle.

Maintain meaningful expandable processing stages and actual nested fields, not a source-file directory. Distinguish synchronous stages, closures, side effects, temporal versions and deployed adapters. Do not invent data, consumers or execution semantics to fit the schema. Update `docs/code-model-map.md` with source symbols/line references and explicit omissions or representational limits whenever the model changes.

The production canvas is React Flow (`src/react/`). React Flow owns viewport pan,
zoom, node hit testing and edge rendering. React Flow nodes represent modules
only; do not reintroduce data-band nodes. Data identities belong on the official
Edge label (`labelShowBg`/`EdgeText`) and must use real source/target Handles
with the official BaseEdge path + ArrowClosed marker.
Keep `.react-flow__edges` at an explicit non-zero size; a 0x0 edge SVG makes valid
paths pixel-invisible. The legacy SVG renderer source is comparison-only and must
stay out of the build and server paths.

Validate the default model with `npm test` and `npm run browser`, including real
pointer refinement, Handle attachment, edge-container size and actual screenshot
pixels. Preserve previous `.audit/` evidence and keep `docs/acceptance/` read-only.
Do not alter or restart deployed containers without explicit authorization.
