import type { ModuleId } from "../model.js";
import type { FlowRecord } from "../query.js";
import { ModelInputError, loadQueryModel, type LoadedModel } from "./model-input.js";
import {
  boundaryMapping,
  dataRef,
  flowEvidence,
  flowConsumerId,
  flowProducerId,
  flowTarget,
  incomingFlows,
  matchFlowField,
  moduleRef,
  normalizeMatchText,
  type FieldMatch,
  type ModuleRef,
} from "./model-refs.js";

export interface TraceOptions {
  modelPath: string;
  moduleId: string;
  field: string;
  depth?: number;
}

export interface TraceResult {
  schemaVersion: 1;
  command: "trace";
  model: LoadedModel["summary"];
  input: {
    moduleId: ModuleId;
    moduleName: string;
    field: string;
    depth: number;
  };
  status: "resolved" | "partial";
  summary: {
    providers: number;
    inputs: number;
    cycles: number;
    unresolved: number;
    gaps: number;
    boundaries: number;
  };
  tree: TraceTree;
  cycles: TraceCycle[];
  unresolved: TraceUnresolved[];
  gaps: TraceGap[];
  boundaries: TraceBoundary[];
}

interface TraceTree {
  module: ModuleRef;
  field: string;
  depth: number;
  match: {
    score: number | null;
    candidates: Array<{
      flowId: string;
      kind: string;
      data: ReturnType<typeof dataRef>;
      payload: ReturnType<typeof dataRef>;
      component: boolean;
    }>;
  };
  providers: TraceProvider[];
}

interface TraceProvider {
  record: {
    consumer: { moduleId: ModuleId; moduleName: string };
    field: string;
    flow: { flowId: string; flowName: string };
    provider: { moduleId: ModuleId; moduleName: string };
    evidence: Record<string, unknown>;
  };
  provider: ModuleRef;
  confidence: number;
  match: {
    kind: string;
    score: number;
    data: ReturnType<typeof dataRef>;
    payload: ReturnType<typeof dataRef>;
    component: boolean;
  };
  entry: {
    moduleId: ModuleId;
    moduleName: string;
    portId: string;
    path: Array<{ moduleId: ModuleId; portId: string }>;
  } | null;
  entryAmbiguous: boolean;
  exit: {
    moduleId: ModuleId;
    moduleName: string;
    portId: string;
    path: Array<{ moduleId: ModuleId; portId: string }>;
  } | null;
  exitAmbiguous: boolean;
  state:
    | "expanded"
    | "leaf"
    | "external-boundary"
    | "depth-limit"
    | "cycle"
    | "visited"
    | "ambiguous-provider"
    | "ambiguous-entry";
  inputs: TraceProvider[];
}

interface TraceCycle {
  modules: ModuleId[];
  moduleId: ModuleId;
  field: string;
  flowId: string;
}

interface TraceUnresolved {
  code: "AMBIGUOUS_PROVIDER" | "AMBIGUOUS_ENTRY" | "AMBIGUOUS_INTERNAL_ENTRY" | "FIELD_NOT_FOUND";
  moduleId: ModuleId;
  field: string;
  message: string;
  candidates: Array<{
    provider: { moduleId: ModuleId; moduleName: string };
    flowId: string;
    data: ReturnType<typeof dataRef>;
  }>;
}

interface TraceGap {
  code:
    | "FIELD_NOT_FOUND"
    | "AMBIGUOUS_PROVIDER"
    | "AMBIGUOUS_ENTRY"
    | "AMBIGUOUS_INTERNAL_ENTRY"
    | "NO_INCOMING_FLOW"
    | "DEPTH_LIMIT"
    | "CYCLE"
    | "VISITED";
  severity: "info" | "warning";
  moduleId: ModuleId;
  field: string;
  flowId: string | null;
  message: string;
}

interface TraceBoundary {
  moduleId: ModuleId;
  moduleName: string;
  reason: "external-input-flow" | "external-module";
  flowId: string;
}

interface TraceContext {
  loaded: LoadedModel;
  maxDepth: number;
  visited: Set<ModuleId>;
  cycles: TraceCycle[];
  unresolved: TraceUnresolved[];
  gaps: TraceGap[];
  boundaries: TraceBoundary[];
  cycleKeys: Set<string>;
  unresolvedKeys: Set<string>;
  gapKeys: Set<string>;
  boundaryKeys: Set<string>;
}

interface FlowMatch {
  flow: FlowRecord;
  match: FieldMatch;
}

function selfMatch(loaded: LoadedModel, flow: FlowRecord): FieldMatch {
  const data = dataRef(loaded.index, flow.dataId);
  return { kind: "exact-path", score: 1, data, payload: data, component: false };
}

function addCycle(context: TraceContext, cycle: TraceCycle): void {
  const key = `${cycle.modules.join(">")}\0${cycle.moduleId}\0${cycle.field}\0${cycle.flowId}`;
  if (context.cycleKeys.has(key)) return;
  context.cycleKeys.add(key);
  context.cycles.push(cycle);
  addGap(context, {
    code: "CYCLE",
    severity: "info",
    moduleId: cycle.moduleId,
    field: cycle.field,
    flowId: cycle.flowId,
    message: `cycle detected: ${cycle.modules.join(" -> ")}`,
  });
}

function addUnresolved(context: TraceContext, unresolved: TraceUnresolved): void {
  const key = `${unresolved.code}\0${unresolved.moduleId}\0${unresolved.field}\0${unresolved.message}`;
  if (context.unresolvedKeys.has(key)) return;
  context.unresolvedKeys.add(key);
  context.unresolved.push(unresolved);
}

function addGap(context: TraceContext, gap: TraceGap): void {
  const key = `${gap.code}\0${gap.moduleId}\0${gap.field}\0${gap.flowId ?? ""}\0${gap.message}`;
  if (context.gapKeys.has(key)) return;
  context.gapKeys.add(key);
  context.gaps.push(gap);
}

function addBoundary(context: TraceContext, boundary: TraceBoundary): void {
  const key = `${boundary.moduleId}\0${boundary.reason}\0${boundary.flowId}`;
  if (context.boundaryKeys.has(key)) return;
  context.boundaryKeys.add(key);
  context.boundaries.push(boundary);
}

function providerStub(
  context: TraceContext,
  field: string,
  candidate: FlowMatch,
  state: TraceProvider["state"],
): TraceProvider {
  const provider = resolvedProducer(context.loaded, candidate.flow);
  const consumerRef = moduleRef(context.loaded.index, flowConsumerId(context.loaded, candidate.flow));
  const entry = boundaryMapping(context.loaded, candidate.flow, "target");
  const exit = boundaryMapping(context.loaded, candidate.flow, "source");
  return {
    record: {
      consumer: { moduleId: consumerRef.id, moduleName: consumerRef.name },
      field,
      flow: { flowId: candidate.flow.flowId, flowName: candidate.flow.flowName },
      provider: { moduleId: provider.id, moduleName: provider.name },
      evidence: flowEvidence(context.loaded, candidate.flow),
    },
    provider,
    confidence: candidate.match.score,
    match: {
      kind: candidate.match.kind,
      score: candidate.match.score,
      data: candidate.match.data,
      payload: candidate.match.payload,
      component: candidate.match.component,
    },
    entry: entry.entries.length === 1 ? entry.entries[0]! : null,
    entryAmbiguous: entry.ambiguous,
    exit: exit.entries.length === 1 ? exit.entries[0]! : null,
    exitAmbiguous: exit.ambiguous,
    state,
    inputs: [],
  };
}

function resolvedProducer(loaded: LoadedModel, flow: FlowRecord): ModuleRef {
  const source = boundaryMapping(loaded, flow, "source");
  if (source.entries.length === 1) {
    return moduleRef(loaded.index, source.entries[0]!.moduleId);
  }
  return moduleRef(loaded.index, flowProducerId(loaded, flow));
}

function topCandidates(loaded: LoadedModel, candidates: FlowMatch[]): FlowMatch[] {
  const best = Math.max(...candidates.map((candidate) => candidate.match.score));
  return candidates
    .filter((candidate) => Math.abs(candidate.match.score - best) < 1e-9)
    .sort(
      (left, right) =>
        resolvedProducer(loaded, left.flow).id.localeCompare(resolvedProducer(loaded, right.flow).id) ||
        left.flow.flowId.localeCompare(right.flow.flowId) ||
        left.match.data.id.localeCompare(right.match.data.id),
    );
}

function makeProvider(
  context: TraceContext,
  field: string,
  flow: FlowRecord,
  match: FieldMatch,
  depth: number,
  stack: ModuleId[],
): TraceProvider {
  const provider = resolvedProducer(context.loaded, flow);
  const consumerRef = moduleRef(context.loaded.index, flowConsumerId(context.loaded, flow));
  const nextDepth = depth + 1;
  const entry = boundaryMapping(context.loaded, flow, "target");
  const exit = boundaryMapping(context.loaded, flow, "source");
  const node: TraceProvider = {
    record: {
      consumer: { moduleId: consumerRef.id, moduleName: consumerRef.name },
      field,
      flow: { flowId: flow.flowId, flowName: flow.flowName },
      provider: { moduleId: provider.id, moduleName: provider.name },
      evidence: flowEvidence(context.loaded, flow),
    },
    provider,
    confidence: match.score,
    match: {
      kind: match.kind,
      score: match.score,
      data: match.data,
      payload: match.payload,
      component: match.component,
    },
    entry: entry.entries.length === 1 ? entry.entries[0]! : null,
    entryAmbiguous: entry.ambiguous,
    exit: exit.entries.length === 1 ? exit.entries[0]! : null,
    exitAmbiguous: exit.ambiguous,
    state: "expanded",
    inputs: [],
  };

  if (entry.ambiguous) {
    node.state = "ambiguous-entry";
    addUnresolved(context, {
      code: "AMBIGUOUS_INTERNAL_ENTRY",
      moduleId: consumerRef.id,
      field,
      message: `boundary port ${flowTargetPort(context.loaded, flow)} maps to more than one internal entry`,
      candidates: entry.entries.map((item) => ({
        provider: { moduleId: item.moduleId, moduleName: item.moduleName },
        flowId: flow.flowId,
        data: match.data,
      })),
    });
    return node;
  }

  if (nextDepth > context.maxDepth) {
    node.state = "depth-limit";
    addGap(context, {
      code: "DEPTH_LIMIT",
      severity: "warning",
      moduleId: provider.id,
      field,
      flowId: flow.flowId,
      message: `provider ${provider.id} is beyond --depth ${context.maxDepth}`,
    });
    return node;
  }

  if (stack.includes(provider.id)) {
    node.state = "cycle";
    addCycle(context, {
      modules: [...stack, provider.id],
      moduleId: provider.id,
      field,
      flowId: flow.flowId,
    });
    return node;
  }

  if (isExternalInputFlow(context.loaded, flow) || provider.id.startsWith("external:")) {
    node.state = "external-boundary";
    addBoundary(context, {
      moduleId: provider.id,
      moduleName: provider.name,
      reason: isExternalInputFlow(context.loaded, flow)
        ? "external-input-flow"
        : "external-module",
      flowId: flow.flowId,
    });
    return node;
  }

  if (context.visited.has(provider.id)) {
    node.state = "visited";
    addGap(context, {
      code: "VISITED",
      severity: "info",
      moduleId: provider.id,
      field,
      flowId: flow.flowId,
      message: `provider ${provider.id} was already expanded; branch stops here`,
    });
    return node;
  }

  const inputs = incomingFlows(context.loaded, provider.id);
  if (inputs.length === 0) {
    node.state = "leaf";
    addGap(context, {
      code: "NO_INCOMING_FLOW",
      severity: "info",
      moduleId: provider.id,
      field,
      flowId: flow.flowId,
      message: `provider ${provider.id} has no incoming boundary flow; treat as a leaf or confirm an external source`,
    });
    return node;
  }

  context.visited.add(provider.id);
  stack.push(provider.id);
  const groups = new Map<string, FlowRecord[]>();
  for (const input of inputs) {
    groups.set(input.dataId, [...(groups.get(input.dataId) ?? []), input]);
  }
  for (const [dataId, group] of [...groups.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    const inputField = dataRef(context.loaded.index, dataId).path;
    const groupProviders = new Set(group.map((input) => resolvedProducer(context.loaded, input).id));
    if (groupProviders.size > 1) {
      const candidates = group.map((input) => ({
        provider: {
          moduleId: resolvedProducer(context.loaded, input).id,
          moduleName:
            resolvedProducer(context.loaded, input).name,
        },
        flowId: input.flowId,
        data: dataRef(context.loaded.index, input.dataId),
      }));
      const message = `required input "${inputField}" matches ${groupProviders.size} providers`;
      addUnresolved(context, {
        code: "AMBIGUOUS_PROVIDER",
        moduleId: provider.id,
        field: inputField,
        message,
        candidates,
      });
      addGap(context, {
        code: "AMBIGUOUS_PROVIDER",
        severity: "warning",
        moduleId: provider.id,
        field: inputField,
        flowId: null,
        message,
      });
      for (const input of group) {
        const inputMatch =
          matchFlowField(context.loaded.index, input, inputField) ?? selfMatch(context.loaded, input);
        node.inputs.push(
          providerStub(context, inputField, { flow: input, match: inputMatch }, "ambiguous-provider"),
        );
      }
      continue;
    }
    for (const input of group) {
      const inputMatch = matchFlowField(context.loaded.index, input, inputField) ?? selfMatch(context.loaded, input);
      node.inputs.push(makeProvider(context, inputField, input, inputMatch, nextDepth, stack));
    }
  }
  stack.pop();
  return node;
}

function flowTargetPort(loaded: LoadedModel, flow: FlowRecord): string {
  const target = flowTarget(loaded, flow);
  return `${target.moduleId}/${target.portId}`;
}

function isExternalInputFlow(loaded: LoadedModel, flow: FlowRecord): boolean {
  const connection = loaded.model.connections[flow.connectionIndex]!;
  return connection.flow?.kind === "external-input";
}

function countProviders(node: TraceProvider): number {
  return 1 + node.inputs.reduce((total, input) => total + countProviders(input), 0);
}

function countInputs(node: TraceProvider): number {
  return node.inputs.length + node.inputs.reduce((total, input) => total + countInputs(input), 0);
}

function compareGaps(left: TraceGap, right: TraceGap): number {
  return (
    left.code.localeCompare(right.code) ||
    left.moduleId.localeCompare(right.moduleId) ||
    left.field.localeCompare(right.field) ||
    (left.flowId ?? "").localeCompare(right.flowId ?? "") ||
    left.message.localeCompare(right.message)
  );
}

function compareUnresolved(left: TraceUnresolved, right: TraceUnresolved): number {
  return (
    left.code.localeCompare(right.code) ||
    left.moduleId.localeCompare(right.moduleId) ||
    left.field.localeCompare(right.field) ||
    left.message.localeCompare(right.message)
  );
}

export async function traceModel(options: TraceOptions): Promise<TraceResult> {
  const loaded = await loadQueryModel(options.modelPath);
  if (!loaded.index.modules.has(options.moduleId)) {
    throw new ModelInputError(`unknown module id ${options.moduleId}`);
  }
  const field = options.field.trim();
  if (field.length === 0) throw new ModelInputError("--field must not be empty");
  const maxDepth = options.depth ?? 3;
  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new ModelInputError("--depth must be an integer greater than or equal to 1");
  }

  const context: TraceContext = {
    loaded,
    maxDepth,
    visited: new Set([options.moduleId]),
    cycles: [],
    unresolved: [],
    gaps: [],
    boundaries: [],
    cycleKeys: new Set(),
    unresolvedKeys: new Set(),
    gapKeys: new Set(),
    boundaryKeys: new Set(),
  };
  const root = moduleRef(loaded.index, options.moduleId);
  const incoming = incomingFlows(loaded, options.moduleId);
  const matches: FlowMatch[] = [];
  for (const flow of incoming) {
    const match = matchFlowField(loaded.index, flow, field);
    if (match !== undefined) matches.push({ flow, match });
  }

  const tree: TraceTree = {
    module: root,
    field,
    depth: 0,
    match: {
      score: matches.length === 0 ? null : Math.max(...matches.map((item) => item.match.score)),
      candidates: matches
        .sort(
          (left, right) =>
            right.match.score - left.match.score ||
            left.flow.flowId.localeCompare(right.flow.flowId),
        )
        .map((item) => ({
          flowId: item.flow.flowId,
          kind: item.match.kind,
          data: item.match.data,
          payload: item.match.payload,
          component: item.match.component,
        })),
    },
    providers: [],
  };

  if (matches.length === 0) {
    const message = incoming.length === 0
      ? `module ${options.moduleId} has no incoming boundary flow`
      : `no incoming data identity matches field "${field}"`;
    addUnresolved(context, {
      code: "FIELD_NOT_FOUND",
      moduleId: root.id,
      field,
      message,
      candidates: [],
    });
    addGap(context, {
      code: "FIELD_NOT_FOUND",
      severity: "warning",
      moduleId: root.id,
      field,
      flowId: null,
      message,
    });
  } else {
    const top = topCandidates(loaded, matches);
    const providers = new Set(top.map((item) => flowProducerId(loaded, item.flow)));
    const dataIds = new Set(top.map((item) => item.match.data.id));
    if (providers.size > 1) {
      const message = `field "${field}" matches ${providers.size} providers at score ${top[0]!.match.score}`;
      addUnresolved(context, {
        code: "AMBIGUOUS_PROVIDER",
        moduleId: root.id,
        field,
        message,
        candidates: top.map((item) => ({
          provider: {
            moduleId: flowProducerId(loaded, item.flow),
            moduleName:
              loaded.index.modules.get(flowProducerId(loaded, item.flow))?.name ??
              flowProducerId(loaded, item.flow),
          },
          flowId: item.flow.flowId,
          data: item.match.data,
        })),
      });
      addGap(context, {
        code: "AMBIGUOUS_PROVIDER",
        severity: "warning",
        moduleId: root.id,
        field,
        flowId: null,
        message,
      });
      tree.providers = top.map((item) => providerStub(context, field, item, "ambiguous-provider"));
    } else if (dataIds.size > 1) {
      const message = `field "${field}" matches ${dataIds.size} data identities at score ${top[0]!.match.score}`;
      addUnresolved(context, {
        code: "AMBIGUOUS_ENTRY",
        moduleId: root.id,
        field,
        message,
        candidates: top.map((item) => ({
          provider: {
            moduleId: flowProducerId(loaded, item.flow),
            moduleName:
              loaded.index.modules.get(flowProducerId(loaded, item.flow))?.name ??
              flowProducerId(loaded, item.flow),
          },
          flowId: item.flow.flowId,
          data: item.match.data,
        })),
      });
      addGap(context, {
        code: "AMBIGUOUS_ENTRY",
        severity: "warning",
        moduleId: root.id,
        field,
        flowId: null,
        message,
      });
      tree.providers = top.map((item) => providerStub(context, field, item, "ambiguous-entry"));
    } else {
      tree.providers = top.map((item) =>
        makeProvider(context, field, item.flow, item.match, 0, [options.moduleId]),
      );
    }
  }

  context.cycles.sort(
    (left, right) =>
      left.moduleId.localeCompare(right.moduleId) ||
      left.flowId.localeCompare(right.flowId) ||
      left.field.localeCompare(right.field),
  );
  context.unresolved.sort(compareUnresolved);
  context.gaps.sort(compareGaps);
  context.boundaries.sort(
    (left, right) =>
      left.moduleId.localeCompare(right.moduleId) ||
      left.flowId.localeCompare(right.flowId) ||
      left.reason.localeCompare(right.reason),
  );

  const providerCount = tree.providers.reduce((total, provider) => total + countProviders(provider), 0);
  const inputCount = tree.providers.reduce((total, provider) => total + countInputs(provider), 0);
  return {
    schemaVersion: 1,
    command: "trace",
    model: loaded.summary,
    input: {
      moduleId: root.id,
      moduleName: root.name,
      field,
      depth: maxDepth,
    },
    status: context.unresolved.length > 0 ? "partial" : "resolved",
    summary: {
      providers: providerCount,
      inputs: inputCount,
      cycles: context.cycles.length,
      unresolved: context.unresolved.length,
      gaps: context.gaps.length,
      boundaries: context.boundaries.length,
    },
    tree,
    cycles: context.cycles,
    unresolved: context.unresolved,
    gaps: context.gaps,
    boundaries: context.boundaries,
  };
}

function formatMatch(match: TraceProvider["match"]): string {
  return `${match.kind} score=${match.score} data=${match.data.path} (${match.data.id})`;
}

function formatEvidence(evidence: Record<string, unknown>): string {
  return JSON.stringify(evidence);
}

export function formatTraceText(result: TraceResult): string {
  const lines: string[] = [];
  lines.push(
    `status: ${result.status}  module: ${result.input.moduleName} [${result.input.moduleId}]  field: ${result.input.field}  depth: ${result.input.depth}`,
  );
  lines.push(
    `providers: ${result.summary.providers}  inputs: ${result.summary.inputs}  cycles: ${result.summary.cycles}  unresolved: ${result.summary.unresolved}  gaps: ${result.summary.gaps}`,
  );
  if (result.tree.match.score !== null) {
    lines.push(`match: score=${result.tree.match.score} candidates=${result.tree.match.candidates.length}`);
    for (const candidate of result.tree.match.candidates) {
      lines.push(
        `  ${candidate.flowId}: ${candidate.kind} data=${candidate.data.path} (${candidate.data.id}) payload=${candidate.payload.path} (${candidate.payload.id})`,
      );
    }
  } else {
    lines.push("match: none");
  }
  lines.push("");

  const renderProvider = (provider: TraceProvider, indent: string): void => {
    lines.push(
      `${indent}- provider ${provider.provider.name} [${provider.provider.id}] via ${provider.record.flow.flowId} (${provider.state}, confidence ${provider.confidence})`,
    );
    lines.push(
      `${indent}  tuple: consumer=${provider.record.consumer.moduleName} [${provider.record.consumer.moduleId}] field=${provider.record.field} flow=${provider.record.flow.flowId} provider=${provider.record.provider.moduleName} [${provider.record.provider.moduleId}]`,
    );
    lines.push(`${indent}  match: ${formatMatch(provider.match)}`);
    if (provider.entry !== null) {
      lines.push(
        `${indent}  internal entry: ${provider.entry.moduleName} [${provider.entry.moduleId}] port=${provider.entry.portId}`,
      );
    }
    if (provider.exit !== null) {
      lines.push(
        `${indent}  internal exit: ${provider.exit.moduleName} [${provider.exit.moduleId}] port=${provider.exit.portId}`,
      );
    }
    lines.push(`${indent}  evidence: ${formatEvidence(provider.record.evidence)}`);
    for (const input of provider.inputs) renderProvider(input, `${indent}  `);
  };

  for (const provider of result.tree.providers) renderProvider(provider, "");
  if (result.tree.providers.length === 0) lines.push("(no provider)");

  const section = (title: string, items: string[]): void => {
    if (items.length === 0) return;
    lines.push("");
    lines.push(`${title}:`);
    for (const item of items) lines.push(`- ${item}`);
  };
  section("cycles", result.cycles.map((cycle) => `${cycle.modules.join(" -> ")} field=${cycle.field} flow=${cycle.flowId}`));
  section(
    "unresolved",
    result.unresolved.map(
      (item) => `${item.code} ${item.moduleId} field=${item.field}: ${item.message}`,
    ),
  );
  section(
    "gaps",
    result.gaps.map(
      (gap) => `${gap.code} (${gap.severity}) ${gap.moduleId} field=${gap.field}: ${gap.message}`,
    ),
  );
  section(
    "boundaries",
    result.boundaries.map(
      (boundary) => `${boundary.moduleName} [${boundary.moduleId}] ${boundary.reason} via ${boundary.flowId}`,
    ),
  );
  return `${lines.join("\n")}\n`;
}
