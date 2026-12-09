# Model structure quick reference

`system-model-viewer` accepts two JSON shapes. It detects a viewer model by the
presence of `root`, `data` and `connections`; otherwise it treats a top-level
`meta` object as a business model and projects it in memory.

## Viewer model (`AuthoredModel`)

```json
{
  "id": "model-id",
  "root": { "id": "root", "name": "Root", "children": [] },
  "data": [],
  "connections": [],
  "chains": []
}
```

All four top-level keys are strict. `chains` is optional.

### module

| Field | Meaning |
| --- | --- |
| `id` | Stable module identity; unique across the whole tree |
| `name` | Display name; not an identity |
| `description` | Optional prose; not evidence |
| `children` | Nested modules; contact with outside is through `ports` |
| `ports` | Interfaces of this module |
| `changes` | Declared state changes; `on` must be an actual input, `target` an input or output |
| `lineage` | Declared identity lineage; both ends must be an input or output |

A module is a boundary. Its `children` are internal implementation nodes, not
additional copies of the parent. A container with children must expose a real
flow from an internal descendant to an external consumer; the validator rejects
models without one.

### port and bind

```json
{ "id": "in", "direction": "in", "data": "X",
  "bind": [["inner", "in"]] }
```

- `direction` is `in` or `out`.
- `data` is the data identity carried by the port.
- `bind` points at ports of direct children only.
- A child port has at most one parent binding.
- Directions must match. An input binding may narrow to a child data element;
  an output binding must preserve the exact data id.

`bind` is the only legal way to cross a container boundary. The CLI uses it to
map an external endpoint on a container to the internal entry/exit endpoint.
No binding means no internal mapping; do not invent a child edge.

### data

```json
{ "id": "X", "name": "Order command",
  "components": [{ "id": "X-ID", "name": "id" }] }
```

- `id` is identity. Components form a forest; a parent payload contains every
  descendant field.
- `path` is the display path of names joined with `.` (for example
  `LoginCredentials.password: secret-string`).
- `idPath` is the same path built from ids (for example
  `credentials.password`).
- A data element may have an empty `name`; the CLI falls back to `id`.

### connection

```json
{
  "data": "X",
  "from": ["producer", "out"],
  "to": [["consumer", "in"]],
  "flow": {
    "id": "F-1",
    "chains": [{ "id": "chain-1", "step": 1 }],
    "kind": "internal-transfer",
    "direction": "internal",
    "producer": "producer",
    "consumer": "consumer",
    "payload": "X",
    "trigger": "submit",
    "postcondition": "consumer received X"
  }
}
```

- `connection.data` must equal both endpoint port data ids and `flow.payload`.
- `flow.id` is unique across connections. Reusing it is a model error.
- `flow.producer` must be the source module or one of its descendants;
  `flow.consumer` must be the target module or one of its descendants.
- `flow.kind` is `external-input`, `internal-transfer`, `external-output` or
  `side-effect`. An `external-input` provider is a system boundary, not an
  internal module to keep expanding.
- A flow needs `trigger` or `postcondition`. These strings, the chain ids and
  the endpoint ports are the evidence the CLI reports; the viewer model has no
  separate evidence collection.
- `chains[].step` orders members of the same chain. Chain members must join:
  the current `producer` must equal a previous `consumer`.

### ordered module chain

The query catalog builds one record per `(connection, target)` pair. It then
extends a record through adjacent connections that carry the same `data` id,
stopping whenever there is zero or more than one candidate. This produces
`modulePath` / `pathKeys`:

- `modulePath` is the ordered module list, deduplicated per adjacent pair.
- `pathKeys` are the real `connectionIndex:targetIndex` edges used.
- No edge is created when the same data id is not carried by an existing
  connection.

`query flow` prints this chain and resolves every `pathKey` back to a real
connection. `query module` shows only boundary flows of the selected module,
plus its wholly internal flows under `internal`.

## Business model projection

A business model is validated and projected deterministically. It is never
written back.

| Business source | Projected module |
| --- | --- |
| `actors[]` | `actor:<id>` |
| `entities[]` | `entity:<id>` |
| `flows[]` | `flow:<id>` |
| `flows[].steps[].system` | `system:<slug>` |
| `integrations[]` | `integration:<id>` plus `external:<id>` |
| `crossApplication[]` | `cross:<id>` |
| `apis[]` | `api:<id>` |

Edges come only from `dataFlows[]` and `integrations[]`:

- `dataFlows[]` becomes an `internal-transfer` connection from `from` to `to`.
- An integration whose endpoint starts with an HTTP method becomes an
  `external-input` connection from the external module to the integration.
  Other integrations become `external-output` from the integration module.
- A free-text endpoint that matches no typed module becomes an explicit
  `endpoint:<slug>` module. It is not guessed into an actor or entity.

### crossApplication

Each `crossApplication[]` entry becomes a module and a data identity, but **no
edge**. The validator emits `CROSS_APPLICATION_UNCONNECTED`. Therefore:

- `query module --id cross:<id>` returns the module with no incoming or
  outgoing flow.
- `query flow` cannot find a flow for that data identity.
- `trace` never uses it as a provider. If a consumer's field only matches an
  unconnected cross-application identity, there is no incoming flow to match.

Only a `dataFlow` that names the shared data and its concrete endpoints can
connect it.

### no dataFlow

Without a `dataFlow`, no relationship is inferred from names, descriptions,
shared table names, or prose. The data identity may still exist and appear in
`query module` (for example through a cross-application entry), but there is no
edge and therefore no provider chain. `trace` reports a gap rather than
fabricating a provider.

Projected evidence is limited to the trigger/postcondition text
(`dataFlows.<id>.…` / `integrations.<id>.…`) and the projected port/chains.
Original `evidence[]` entries, assumptions, coverage and line references stay
in the business model and are not copied into the viewer projection.

## Field matching used by `trace`

Both sides are NFKC-normalized, trimmed and lower-cased. Full-width Latin
characters therefore match their ASCII forms.

| Score | Kind | Meaning |
| --- | --- | --- |
| 1.00 | `exact-id` | field equals payload data id |
| 0.98 | `exact-name` | field equals payload display name |
| 0.96 | `exact-path` | field equals full display path |
| 0.94 | `exact-id-path` | field equals full id path |
| 0.92 / 0.90 / 0.88 / 0.86 | `component-*` | field equals a component id/name/path/id path |
| 0.60–0.44 | `partial-*` | field is a substring (or superset) of id/name/path, minimum 2 chars |

Only the highest-scoring tier is used. If that tier contains more than one
provider, the result is `AMBIGUOUS_PROVIDER`. If it contains more than one data
identity under one provider, the result is `AMBIGUOUS_ENTRY`. Both are
`unresolved`; the CLI stops instead of choosing.

## Trace result

```json
{
  "schemaVersion": 1,
  "command": "trace",
  "model": { "id": "...", "path": "...", "format": "authored" },
  "input": { "moduleId": "...", "moduleName": "...", "field": "...", "depth": 3 },
  "status": "resolved",
  "summary": { "providers": 1, "inputs": 1, "cycles": 0,
               "unresolved": 0, "gaps": 1, "boundaries": 0 },
  "tree": {},
  "cycles": [],
  "unresolved": [],
  "gaps": [],
  "boundaries": []
}
```

Each tree provider contains:

```json
{
  "record": {
    "consumer": { "moduleId": "...", "moduleName": "..." },
    "field": "...",
    "flow": { "flowId": "...", "flowName": "..." },
    "provider": { "moduleId": "...", "moduleName": "..." },
    "evidence": {
      "flowId": "...", "kind": "internal-transfer", "direction": "internal",
      "trigger": "...", "postcondition": "...", "chains": [],
      "source": { "moduleId": "...", "portId": "..." },
      "target": { "moduleId": "...", "portId": "..." }
    }
  },
  "provider": { "id": "...", "name": "...", "path": [] },
  "confidence": 0.98,
  "match": { "kind": "exact-name", "score": 0.98, "data": {}, "payload": {}, "component": false },
  "entry": { "moduleId": "...", "portId": "...", "path": [] },
  "entryAmbiguous": false,
  "exit": { "moduleId": "...", "portId": "...", "path": [] },
  "exitAmbiguous": false,
  "state": "expanded",
  "inputs": []
}
```

`state` is one of `expanded`, `leaf`, `external-boundary`, `depth-limit`,
`cycle`, `visited`, `ambiguous-provider`, `ambiguous-entry`. `inputs` are the
provider's own required boundary inputs; each input is the same provider node
shape, so `(consumer, field, flow, provider, evidence)` repeats at every layer.
The provider is the authored `flow.producer`, not merely the source boundary
module. `entry` is the internal node that receives the flow (consumer side) and
`exit` is the internal node that produces it (provider side), both resolved
through `ports[].bind`.

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Query found a result, or trace resolved. Gaps/cycles may still exist |
| `1` | Bad arguments, unreadable/invalid model, duplicate flow id, unknown selector |
| `2` | Trace finished but `unresolved` is non-empty |

`trace` opens the model read-only. Neither command writes the model, session
storage, or any derived file.

## Known representation limits

- The model has no per-module "required fields" list. Required inputs are the
  data identities of incoming boundary flows. Absence of a flow is a gap, not
  proof that the field is unused.
- There is no producer formula or transformation expression. The CLI can say
  which module produced a payload, not how it computed each field.
- `query` uses existing connections only. It cannot recover an edge that the
  model never declared.
- `flow.id` uniqueness is per connection; a fan-out connection produces one
  query `chains[]` entry per target. Reusing the same id on two different
  connections is rejected by the model validator.
- The ordered chain is a same-data-identity projection. A change of data id at
  a boundary stops the chain; that boundary is evidence of a gap to model
  explicitly.
