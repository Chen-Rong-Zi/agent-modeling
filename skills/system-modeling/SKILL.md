---
name: system-modeling
description: Trace a field through a system-model-viewer model, find its provider modules, recurse through their required inputs, map container boundaries to internal entry/exit nodes, and write incremental model updates without inventing edges.
---

# System modeling from a required field

Use this skill when a module needs a data field and you must discover which
module provides it, then model the provider's own inputs. The model is evidence
of implemented connections, not a wish list. If the model does not say it, do
not draw it.

Commands below use the repository CLI. If the package is installed globally,
replace `node bin/system-model-viewer.js` with `system-model-viewer`; `smv` is
the same binary.

## 1. Validate and load the model

```sh
npm run build                       # only when dist/ is missing or stale
node bin/system-model-viewer.js validate model/system.json --json
node bin/system-model-viewer.js query module model/system.json --id trip-persistence
```

`validate` returns `0` when the model is structurally valid (warnings allowed),
`1` for validation errors, and `2` for an unreadable file or invalid JSON. Do
not model against a model that fails with `1` or `2`; fix the model first.

The two accepted shapes:

- **Viewer `AuthoredModel`**: `id`, `root`, `data`, `connections`, optional
  `chains`. This is the exact graph the CLI traverses.
- **Business model**: top-level `meta` plus `actors/entities/flows/...`. The CLI
  validates and projects it in memory; it never writes the projection back.

Read `references/model-schema.md` for the full field reference. The short
version:

| Concept | Identity | What it means |
| --- | --- | --- |
| `module` | `id` | A runtime boundary; `children` are its internals; `ports` are its interfaces |
| `data` | `id` | A payload or field; `components` are nested fields; `path` is names joined by `.`, `idPath` is ids joined by `.` |
| `connection` | `(data, from, to)` | One real edge. `from` is an output endpoint, `to` is one or more input endpoints |
| `flow` | `flow.id` | The declared transfer on a connection: kind, direction, producer, consumer, payload, trigger/postcondition |
| `path` / chain | `chains[].step` + connection order | The ordered modules and real edges that carry one data identity |

`query module` prints module info, incoming/outgoing boundary flows, each
flow's ordered chain, and `internalBoundaries` for container modules. A
container's external endpoint is mapped to internal entry/exit endpoints only
through `ports[].bind`; an unmapped endpoint is `bound: false`.

When the input is a business model:

- `dataFlows[]` become `internal-transfer` edges.
- HTTP integrations become `external-input`; other integrations become
  `external-output`.
- `crossApplication[]` become modules and data identities but **do not get an
  edge**. With no `dataFlow`, there is no provider and no chain. Do not infer
  one from a shared table name or prose.
- Original `evidence[]` stays in the business model. The projected model only
  carries the generated trigger/postcondition text and projected ports/chains.

## 2. Start from a module's required field

Resolve the consumer module first, then trace one field at a time:

```sh
node bin/system-model-viewer.js query module model/system.json --name 还款持久化
node bin/system-model-viewer.js trace model/system.json \
  --module repay-persistence --field 还款单与分配 --depth 1 --json
```

`trace` matches the field against **incoming boundary flows** of the module,
not against every data element in the model. Matching is NFKC-normalized,
trimmed, case-insensitive, and accepts:

1. payload data id, name, display path, or id path;
2. a component id/name/path/id path inside the payload;
3. a partial substring match, minimum two characters.

Only the best-scoring tier is used. The JSON reports it in
`tree.match.candidates[]` and each provider's `match.kind` / `match.score`.
Component matches keep both identities: `match.payload` is the transferred
payload and `match.data` is the field inside it.

For each candidate, read the provider:

```sh
node bin/system-model-viewer.js trace model/login-system.json \
  --module password-login --field password --depth 1 --json
```

The tuple is already present at every node:

```text
consumer, field, flow, provider, evidence
```

Do not collapse the payload and the field when they differ. A provider supplies
the payload; the payload contains the field. Write both into your notes.
`tree.module` is the module you requested; `record.consumer` is the authored
`flow.consumer` and may be the bound internal entry when the requested module is
a container.

## 3. Recursive modeling: frontier, tuples, depth, cycles

Use `--depth N` (default `3`) to mean **provider hops from the requested
module**. Depth `1` returns only direct providers. Depth `3` allows
consumer -> provider -> provider -> provider. The CLI enumerates every boundary
input of an expanded provider, so a provider with several inputs produces
several frontier entries.

For each expanded provider:

1. Record `(consumer, field, flow, provider, evidence)` from
   `record.consumer`, `record.field`, `record.flow`, `record.provider`,
   `record.evidence`.
2. Put the provider on the frontier.
3. Resolve **each** incoming boundary flow of that provider as its required
   input. The `inputs[]` array is that resolution.
4. Recurse until a stop rule fires.

The traversal is deterministic:

- `visited` is the set of expanded provider module ids. A module is expanded at
  most once; later branches become `state: "visited"`.
- `stack` is the current module path. If a provider is already on the stack,
  the node becomes `state: "cycle"` and is recorded in `cycles[]`; no further
  expansion happens.
- `--depth` truncation becomes `state: "depth-limit"` and a `DEPTH_LIMIT` gap.

If two providers carry the same required field at the best match tier, the
result is `AMBIGUOUS_PROVIDER` in `unresolved[]` and the process exits `2`.
If one provider carries more than one equally matching data identity, the
result is `AMBIGUOUS_ENTRY`. The CLI never picks one. Stop and ask a human, or
make the model distinguish the identities, before writing anything.

The frontier an agent should carry forward is the set of provider nodes whose
state is not `expanded`, plus every `unresolved` entry. Keep the path from the
root to each frontier item; a provider without its consumer/field context is
not actionable.

## 4. Internal modeling: map the boundary to internal nodes

When a provider or consumer module is a container, do not attach the external
edge to the container and stop. The continuous chain is:

```text
external flow -> container boundary port -> bound child port -> internal module
internal module -> bound child port -> container boundary port -> external flow
```

Read the mapping from the model:

```sh
node bin/system-model-viewer.js query module model.json --id container
node bin/system-model-viewer.js query flow model.json --id F-out
```

- `internalBoundaries.incoming[].internal.entries[]` lists the internal entry
  endpoints reached from an external target port.
- `internalBoundaries.outgoing[].internal.entries[]` lists the internal exit
  endpoints reached from an external source port.
- `query flow` repeats the same mapping on each real edge as
  `edge.from.internal` and `edge.to.internal`.

Rules:

- Use only endpoints listed in `entries[]`. Their `path` is the actual chain of
  ports from the boundary to the internal node.
- `bound: false` means the model declares no child binding. Record a gap; do
  not invent a child edge.
- `ambiguous: true` or more than one entry means the entry/exit is not
  determined. Record `AMBIGUOUS_INTERNAL_ENTRY`; do not choose.
- The data identity must not change across the boundary. An input binding may
  narrow a parent payload to a child field; an output binding must preserve the
  exact data id. A changed id is a gap, not a license to rename the edge.
- After mapping, continue with the internal module's own incoming flows. This
  is how the external flow and the internal module become one continuous
  chain.

`trace` reports the resolved consumer-side receiver as `entry` and the
provider-side producer as `exit` on the provider node. It marks an ambiguous
consumer mapping as `state: "ambiguous-entry"` and records the boundary stop in
`boundaries[]`.

## 5. Stop rules and gaps

Stop a branch at any of these conditions:

| Condition | Trace marker | Action |
| --- | --- | --- |
| Provider has no incoming boundary flow | `state: leaf`, `NO_INCOMING_FLOW` | Treat as a leaf/source only after a human confirms it; otherwise add the missing flow |
| Provider is an external system | `state: external-boundary`, `boundaries[]` | Stop; external systems are not modeled as internals |
| `--depth` reached | `state: depth-limit`, `DEPTH_LIMIT` | Re-run with more depth only when the task needs it |
| Provider repeats on the current path | `state: cycle`, `cycles[]` | Stop; record the cycle, do not break it by guessing |
| Provider was expanded elsewhere | `state: visited`, `VISITED` | Keep the earlier evidence; do not duplicate the subtree |
| Multiple providers at the same tier | `unresolved: AMBIGUOUS_PROVIDER` | Stop; require disambiguation |
| Multiple data identities at the same tier | `unresolved: AMBIGUOUS_ENTRY` | Stop; require disambiguation |
| Container binding is missing or branches | gap / `AMBIGUOUS_INTERNAL_ENTRY` | Stop; require a binding or confirmation |
| No incoming flow matches the field | `FIELD_NOT_FOUND` | Check the field name/path and whether the required input is modeled at all |

Every stop produces a row in `gaps[]` with `code`, `severity`, `moduleId`,
`field`, `flowId` (or `null`), and a message. When handing work back, produce a
short gaps list:

```text
code | consumer | field | provider/flow | why it stopped | what a human must confirm
```

Never convert a gap into a model edge. Never use a description, a name
similarity, a planned design, or an unconnected `crossApplication` entry as a
substitute for a declared flow.

## 6. Incremental model writes: order and idempotency

`query` and `trace` are read-only. When the task also asks you to update the
model, treat the model file as the only source of truth and make the edit
converge on re-run.

Before editing:

```sh
sha256sum model/system.json
node bin/system-model-viewer.js validate model/system.json --json
```

Write in dependency order:

1. **Data**: parent payload first, then components. Reuse an existing id if the
   identity is the same; never duplicate a component under a second parent.
2. **Modules**: parent before child. Reuse the stable module id; never add a
   second module for the same runtime boundary.
3. **Ports and bindings**: add child ports first, then the parent port's
   `bind`. A child port has at most one parent binding and directions must
   match.
4. **Chains**: declare every `chains[]` definition before a flow references it.
5. **Connections and flows**: use a new unique `flow.id`; set `data`,
   `from`, `to`, `payload` consistently; set `producer`/`consumer` inside the
   endpoint boundaries; add `trigger` or `postcondition`.
6. **Re-validate and re-query**: `validate`, `query module`, `query flow`,
   then the same `trace`.

Idempotency checklist for every added object:

- Search the model for the same `module.id`, `data.id`, `port.id`,
  `chain.id`, `flow.id`, and connection endpoint/data pair.
- If it already exists, verify it answers the same tuple instead of appending a
  duplicate. Re-running the modeling procedure must not add a second module,
  flow, port, or chain.
- Keep ids stable and deterministic. Do not derive a new id from a display name
  that can change.
- Write to a temporary file and rename it into place; do not leave a
  half-written JSON file.
- Re-run the hash check, `validate`, the relevant `query`, and `trace`. The
  second run must produce the same graph and no new duplicate issues.
- Run `npm test` after edits. Browser suites are unaffected by read-only query
  commands, but run the project's required checks before handing off.

Never "fix" a gap by editing evidence text or by adding an edge the source does
not support. A gap is a finding for a human, not a failure to hide.

## 7. Worked example (repository default model)

This is a real run against `model/system.json` (v1.1.3 baseline). The chain is
`还款持久化 <- 还款操作 <- 审计日志`; the second provider is a leaf.

```sh
node bin/system-model-viewer.js trace model/system.json \
  --module repay-persistence --field 还款单与分配 --depth 2
```

Real output:

```text
status: resolved  module: 还款持久化 [repay-persistence]  field: 还款单与分配  depth: 2
providers: 2  inputs: 1  cycles: 0  unresolved: 0  gaps: 1
match: score=0.98 candidates=1
  F-C-DF-REPAY: exact-name data=还款单与分配 (DF-REPAY) payload=还款单与分配 (DF-REPAY)

- provider 还款操作 [repay-operations] via F-C-DF-REPAY (expanded, confidence 0.98)
  tuple: consumer=还款持久化 [repay-persistence] field=还款单与分配 flow=F-C-DF-REPAY provider=还款操作 [repay-operations]
  match: exact-name score=0.98 data=还款单与分配 (DF-REPAY)
  evidence: {"flowId":"F-C-DF-REPAY","flowName":"备用金还款链","kind":"internal-transfer","direction":"internal","trigger":"dataFlows.DF-REPAY 触发","postcondition":"repay-persistence 接收 DF-REPAY","chains":[{"id":"chain-repay","step":1}],"source":{"moduleId":"repay-operations","moduleName":"还款操作","modulePath":["trip-cash-advance","cash-advance-repayment","repay-operations"],"portId":"out-C-DF-REPAY"},"target":{"moduleId":"repay-persistence","moduleName":"还款持久化","modulePath":["trip-cash-advance","cash-advance-repayment","repay-persistence"],"portId":"in-C-DF-REPAY"}}
  - provider 审计日志 [audit-log] via F-C-X-AUDIT-repay-operations (leaf, confidence 0.98)
    tuple: consumer=还款操作 [repay-operations] field=审计日志 flow=F-C-X-AUDIT-repay-operations provider=审计日志 [audit-log]
    match: exact-name score=0.98 data=审计日志 (X-AUDIT)
    evidence: {"flowId":"F-C-X-AUDIT-repay-operations","flowName":"crossApplication.X-AUDIT 单步链","kind":"internal-transfer","direction":"internal","trigger":"crossApplication.X-AUDIT 触发","postcondition":"repay-operations 接收 X-AUDIT","chains":[{"id":"chain-C-X-AUDIT-repay-operations","step":1}],"source":{"moduleId":"audit-log","moduleName":"审计日志","modulePath":["trip-cash-advance","shared-master-data","audit-log"],"portId":"out-C-X-AUDIT-repay-operations"},"target":{"moduleId":"repay-operations","moduleName":"还款操作","modulePath":["trip-cash-advance","cash-advance-repayment","repay-operations"],"portId":"in-C-X-AUDIT-repay-operations"}}

gaps:
- NO_INCOMING_FLOW (info) audit-log field=审计日志: provider audit-log has no incoming boundary flow; treat as a leaf or confirm an external source
```

Read it as:

1. `(还款持久化, 还款单与分配, F-C-DF-REPAY, 还款操作, evidence)`.
2. `还款操作`'s required input is `审计日志`, supplied by `审计日志` via
   `F-C-X-AUDIT-repay-operations`.
3. `审计日志` has no incoming boundary flow, so the branch stops as a leaf and
   produces one gap for human confirmation.

The same command with `--json` returns the identical facts in the stable schema
described in `references/model-schema.md`; the full result is reproducible and
contains no hand-written fields.

### Unresolved example (login model)

```sh
node bin/system-model-viewer.js trace model/login-system.json \
  --module session-manager --field authenticated-user --depth 3
```

Real output (exit code `2`):

```text
status: partial  module: 创建会话与响应 [session-manager]  field: authenticated-user  depth: 3
providers: 2  inputs: 0  cycles: 0  unresolved: 1  gaps: 1
match: score=1 candidates=2
  authn-principal-session: exact-id data=AuthenticatedUser (authenticated-user) payload=AuthenticatedUser (authenticated-user)
  cookie-principal-session: exact-id data=AuthenticatedUser (authenticated-user) payload=AuthenticatedUser (authenticated-user)

- provider 恢复会话用户 [restore-session] via cookie-principal-session (ambiguous-provider, confidence 1)
  tuple: consumer=创建会话与响应 [session-manager] field=authenticated-user flow=cookie-principal-session provider=恢复会话用户 [restore-session]
  match: exact-id score=1 data=AuthenticatedUser (authenticated-user)
  internal exit: 恢复会话用户 [restore-session] port=authenticated-user
  evidence: {"flowId":"cookie-principal-session","flowName":"Cookie 会话恢复","kind":"internal-transfer","direction":"internal","trigger":"持久化会话记录有效且未过期","postcondition":"会话管理器收到已恢复的登录主体","chains":[{"id":"cookie-session","step":5}],"source":{"moduleId":"cookie-login","moduleName":"Cookie 登录","modulePath":["login-system","auth-service","cookie-login"],"portId":"authenticated-user"},"target":{"moduleId":"session-manager","moduleName":"创建会话与响应","modulePath":["login-system","auth-service","session-manager"],"portId":"authenticated-user"}}
- provider 确认认证主体 [verify-credentials] via authn-principal-session (ambiguous-provider, confidence 1)
  tuple: consumer=创建会话与响应 [session-manager] field=authenticated-user flow=authn-principal-session provider=确认认证主体 [verify-credentials]
  match: exact-id score=1 data=AuthenticatedUser (authenticated-user)
  internal exit: 确认认证主体 [verify-credentials] port=authenticated-user
  evidence: {"flowId":"authn-principal-session","flowName":"账号密码登录","kind":"internal-transfer","direction":"internal","trigger":"用户记录与密码比较均通过","postcondition":"会话管理器收到已确认的登录主体","chains":[{"id":"password-login","step":6}],"source":{"moduleId":"password-login","moduleName":"账号密码登录","modulePath":["login-system","auth-service","password-login"],"portId":"authenticated-user"},"target":{"moduleId":"session-manager","moduleName":"创建会话与响应","modulePath":["login-system","auth-service","session-manager"],"portId":"authenticated-user"}}

unresolved:
- AMBIGUOUS_PROVIDER session-manager field=authenticated-user: field "authenticated-user" matches 2 providers at score 1

gaps:
- AMBIGUOUS_PROVIDER (warning) session-manager field=authenticated-user: field "authenticated-user" matches 2 providers at score 1
```

Do not pick `restore-session` or `verify-credentials`. Record both candidates
and ask for the intended entry, or make the model distinguish them with
different data/ports.

## CLI exit codes and stable JSON

| Code | Meaning |
| --- | --- |
| `0` | Query found a result, or trace resolved. Gaps/cycles may still be reported |
| `1` | Bad arguments, unreadable/invalid model, duplicate flow id, unknown selector |
| `2` | Trace finished but `unresolved` is non-empty |

JSON keys are emitted in a fixed order, arrays have deterministic order, and
objects use two-space indentation. The same model and arguments therefore produce
byte-identical output. `schemaVersion` is `1`. The fixed top-level trace keys
are `schemaVersion`, `command`, `model`, `input`, `status`, `summary`, `tree`,
`cycles`, `unresolved`, `gaps`, `boundaries`.

## Related files

- `references/model-schema.md` — full field semantics, business projection,
  matching table, trace tuple, exit codes and limits.
- `README.md` — CLI usage for `query module`, `query flow` and `trace`.
