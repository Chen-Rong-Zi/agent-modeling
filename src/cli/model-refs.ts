import type {
  AuthoredModel,
  Connection,
  DataElementId,
  ModelIndex,
  ModuleId,
} from "../model.js";
import { flowModules, type FlowRecord } from "../query.js";

export interface DataRef {
  id: DataElementId;
  name: string;
  path: string;
  idPath: string;
}

export interface ModuleRef {
  id: ModuleId;
  name: string;
  parentId: ModuleId | null;
  path: ModuleId[];
  pathNames: string[];
}

export interface EndpointRef {
  moduleId: ModuleId;
  moduleName: string;
  modulePath: ModuleId[];
  portId: string;
}

export interface BoundaryEndpointRef extends EndpointRef {
  path: Array<{ moduleId: ModuleId; portId: string }>;
}

export type MatchKind =
  | "exact-id"
  | "exact-name"
  | "exact-path"
  | "exact-id-path"
  | "component-id"
  | "component-name"
  | "component-path"
  | "component-id-path"
  | "partial-id"
  | "partial-name"
  | "partial-path"
  | "partial-id-path"
  | "partial-component-id"
  | "partial-component-name"
  | "partial-component-path"
  | "partial-component-id-path";

export interface FieldMatch {
  kind: MatchKind;
  score: number;
  data: DataRef;
  payload: DataRef;
  component: boolean;
}

export function normalizeMatchText(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("zh-CN");
}

export function dataRef(index: ModelIndex, id: DataElementId): DataRef {
  const names: string[] = [];
  const ids: string[] = [];
  let current: DataElementId | undefined = id;
  const seen = new Set<string>();
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    const entry = index.dataElements.get(current);
    if (!entry) break;
    names.unshift(entry.element.name);
    ids.unshift(entry.element.id);
    current = entry.parentId;
  }
  return {
    id,
    name: index.dataElements.get(id)?.element.name ?? id,
    path: names.filter((name) => name.length > 0).join(".") || id,
    idPath: ids.join(".") || id,
  };
}

export function moduleRef(index: ModelIndex, id: ModuleId): ModuleRef {
  const module = index.modules.get(id);
  const ancestors = index.ancestors.get(id) ?? [];
  return {
    id,
    name: module?.name ?? id,
    parentId: index.parents.get(id) ?? null,
    path: [...ancestors, id],
    pathNames: [...ancestors, id].map((moduleId) => index.modules.get(moduleId)?.name ?? moduleId),
  };
}

export function isWithinModule(index: ModelIndex, candidate: ModuleId, ancestor: ModuleId): boolean {
  return candidate === ancestor || (index.ancestors.get(candidate) ?? []).includes(ancestor);
}

export function incomingFlows(loaded: {
  index: ModelIndex;
  catalog: FlowRecord[];
}, moduleId: ModuleId): FlowRecord[] {
  return loaded.catalog
    .filter(
      (flow) =>
        isWithinModule(loaded.index, flow.targetModuleId, moduleId) &&
        !isWithinModule(loaded.index, flow.sourceModuleId, moduleId),
    )
    .sort(compareFlows);
}

export function outgoingFlows(loaded: {
  index: ModelIndex;
  catalog: FlowRecord[];
}, moduleId: ModuleId): FlowRecord[] {
  return loaded.catalog
    .filter(
      (flow) =>
        isWithinModule(loaded.index, flow.sourceModuleId, moduleId) &&
        !isWithinModule(loaded.index, flow.targetModuleId, moduleId),
    )
    .sort(compareFlows);
}

export function internalFlows(loaded: {
  index: ModelIndex;
  catalog: FlowRecord[];
}, moduleId: ModuleId): FlowRecord[] {
  return loaded.catalog
    .filter(
      (flow) =>
        isWithinModule(loaded.index, flow.sourceModuleId, moduleId) &&
        isWithinModule(loaded.index, flow.targetModuleId, moduleId),
    )
    .sort(compareFlows);
}

function compareFlows(left: FlowRecord, right: FlowRecord): number {
  return (
    left.flowId.localeCompare(right.flowId) ||
    left.sourceModuleId.localeCompare(right.sourceModuleId) ||
    left.targetModuleId.localeCompare(right.targetModuleId) ||
    left.key.localeCompare(right.key)
  );
}

export function flowConnection(model: AuthoredModel, flow: FlowRecord): Connection {
  return model.connections[flow.connectionIndex]!;
}

export function flowProducerId(loaded: {
  model: AuthoredModel;
}, flow: FlowRecord): ModuleId {
  return flowConnection(loaded.model, flow).flow?.producer ?? flow.sourceModuleId;
}

export function flowConsumerId(loaded: {
  model: AuthoredModel;
}, flow: FlowRecord): ModuleId {
  return flowConnection(loaded.model, flow).flow?.consumer ?? flow.targetModuleId;
}

export function flowSource(loaded: {
  model: AuthoredModel;
  index: ModelIndex;
}, flow: FlowRecord): EndpointRef {
  return endpointRef(loaded, flow, "source");
}

export function flowTarget(loaded: {
  model: AuthoredModel;
  index: ModelIndex;
}, flow: FlowRecord): EndpointRef {
  return endpointRef(loaded, flow, "target");
}

function endpointRef(loaded: {
  model: AuthoredModel;
  index: ModelIndex;
}, flow: FlowRecord, side: "source" | "target"): EndpointRef {
  const connection = flowConnection(loaded.model, flow);
  const endpoint = side === "source" ? connection.from : connection.to[flow.targetIndex]!;
  const module = moduleRef(loaded.index, endpoint[0]);
  return {
    moduleId: module.id,
    moduleName: module.name,
    modulePath: module.path,
    portId: endpoint[1],
  };
}

export function boundaryMapping(loaded: {
  model: AuthoredModel;
  index: ModelIndex;
}, flow: FlowRecord, side: "source" | "target"): {
  boundary: EndpointRef;
  bound: boolean;
  ambiguous: boolean;
  entries: BoundaryEndpointRef[];
} {
  const boundary = side === "source" ? flowSource(loaded, flow) : flowTarget(loaded, flow);
  const resolved = resolveInternalEndpoints(loaded.index, boundary.moduleId, boundary.portId);
  return {
    boundary,
    bound: resolved.entries.length > 0,
    ambiguous: resolved.ambiguous,
    entries: resolved.entries,
  };
}

export function boundChildren(
  index: ModelIndex,
  moduleId: ModuleId,
  portId: string,
): Array<[ModuleId, string]> {
  const children: Array<[ModuleId, string]> = [];
  for (const [childKey, parent] of index.bindings) {
    if (parent[0] !== moduleId || parent[1] !== portId) continue;
    const separator = childKey.indexOf("\0");
    if (separator < 0) continue;
    children.push([childKey.slice(0, separator), childKey.slice(separator + 1)]);
  }
  return children.sort(
    (left, right) => left[0].localeCompare(right[0]) || left[1].localeCompare(right[1]),
  );
}

export function resolveInternalEndpoints(
  index: ModelIndex,
  moduleId: ModuleId,
  portId: string,
): { entries: BoundaryEndpointRef[]; ambiguous: boolean } {
  const first = boundChildren(index, moduleId, portId);
  if (first.length === 0) return { entries: [], ambiguous: false };

  let ambiguous = false;
  const entries: BoundaryEndpointRef[] = [];
  const collect = (
    currentModule: ModuleId,
    currentPort: string,
    trail: Array<{ moduleId: ModuleId; portId: string }>,
  ): void => {
    const children = boundChildren(index, currentModule, currentPort);
    if (children.length === 0) {
      const ref = moduleRef(index, currentModule);
      entries.push({
        moduleId: currentModule,
        moduleName: ref.name,
        modulePath: ref.path,
        portId: currentPort,
        path: [...trail, { moduleId: currentModule, portId: currentPort }],
      });
      return;
    }
    if (children.length > 1) ambiguous = true;
    for (const [childModule, childPort] of children) {
      collect(childModule, childPort, [...trail, { moduleId: currentModule, portId: currentPort }]);
    }
  };

  if (first.length > 1) ambiguous = true;
  for (const [childModule, childPort] of first) {
    collect(childModule, childPort, [{ moduleId, portId }]);
  }
  entries.sort(
    (left, right) =>
      left.moduleId.localeCompare(right.moduleId) ||
      left.portId.localeCompare(right.portId),
  );
  return { entries, ambiguous };
}

export function dataFields(index: ModelIndex, id: DataElementId): DataRef[] {
  const result: DataRef[] = [];
  const visit = (elementId: DataElementId): void => {
    result.push(dataRef(index, elementId));
    for (const child of index.dataElements.get(elementId)?.element.components ?? []) {
      visit(child.id);
    }
  };
  visit(id);
  return result.sort((left, right) => left.path.localeCompare(right.path) || left.id.localeCompare(right.id));
}

interface CandidateMatch {
  kind: MatchKind;
  score: number;
  value: string;
}

function candidateMatches(
  field: string,
  data: DataRef,
  component: boolean,
): CandidateMatch[] {
  const query = normalizeMatchText(field);
  if (query.length === 0) return [];
  const values: Array<{ kind: MatchKind; value: string; score: number }> = component
    ? [
        { kind: "component-id", value: data.id, score: 0.92 },
        { kind: "component-name", value: data.name, score: 0.9 },
        { kind: "component-path", value: data.path, score: 0.88 },
        { kind: "component-id-path", value: data.idPath, score: 0.86 },
      ]
    : [
        { kind: "exact-id", value: data.id, score: 1 },
        { kind: "exact-name", value: data.name, score: 0.98 },
        { kind: "exact-path", value: data.path, score: 0.96 },
        { kind: "exact-id-path", value: data.idPath, score: 0.94 },
      ];

  const matches: CandidateMatch[] = [];
  for (const value of values) {
    if (normalizeMatchText(value.value) === query) matches.push(value);
  }
  if (matches.length > 0) return matches;
  if (query.length < 2) return [];

  const partials: Array<{ kind: MatchKind; value: string; score: number }> = component
    ? [
        { kind: "partial-component-id", value: data.id, score: 0.5 },
        { kind: "partial-component-name", value: data.name, score: 0.48 },
        { kind: "partial-component-path", value: data.path, score: 0.46 },
        { kind: "partial-component-id-path", value: data.idPath, score: 0.44 },
      ]
    : [
        { kind: "partial-id", value: data.id, score: 0.6 },
        { kind: "partial-name", value: data.name, score: 0.58 },
        { kind: "partial-path", value: data.path, score: 0.56 },
        { kind: "partial-id-path", value: data.idPath, score: 0.54 },
      ];
  for (const value of partials) {
    const normalized = normalizeMatchText(value.value);
    if (normalized.length < 2) continue;
    if (normalized.includes(query) || query.includes(normalized)) matches.push(value);
  }
  return matches;
}

export function matchFlowField(
  index: ModelIndex,
  flow: FlowRecord,
  field: string,
): FieldMatch | undefined {
  const payload = dataRef(index, flow.dataId);
  const candidates: FieldMatch[] = [];
  const consider = (data: DataRef, component: boolean): void => {
    for (const candidate of candidateMatches(field, data, component)) {
      candidates.push({
        kind: candidate.kind,
        score: candidate.score,
        data,
        payload,
        component,
      });
    }
  };

  consider(payload, false);
  for (const data of dataFields(index, flow.dataId).slice(1)) consider(data, true);
  if (candidates.length === 0) return undefined;
  candidates.sort(
    (left, right) =>
      right.score - left.score ||
      left.data.id.localeCompare(right.data.id) ||
      left.kind.localeCompare(right.kind),
  );
  return candidates[0]!;
}

export function chainRefs(index: ModelIndex, flow: FlowRecord): Array<{
  moduleId: ModuleId;
  name: string;
  role: "start" | "via" | "end";
}> {
  return flowModules(flow, index).map((step) => ({
    moduleId: step.moduleId,
    name: step.name,
    role: step.role,
  }));
}

export function flowEvidence(loaded: {
  model: AuthoredModel;
  index: ModelIndex;
}, flow: FlowRecord): Record<string, unknown> {
  const connection = flowConnection(loaded.model, flow);
  const authored = connection.flow;
  return {
    flowId: flow.flowId,
    flowName: flow.flowName,
    kind: authored?.kind ?? null,
    direction: authored?.direction ?? null,
    trigger: authored?.trigger ?? null,
    postcondition: authored?.postcondition ?? null,
    chains: (authored?.chains ?? [])
      .map((chain) => ({ id: chain.id, step: chain.step }))
      .sort((left, right) => left.step - right.step || left.id.localeCompare(right.id)),
    source: flowSource(loaded, flow),
    target: flowTarget(loaded, flow),
  };
}

export function flowSummary(loaded: {
  model: AuthoredModel;
  index: ModelIndex;
}, flow: FlowRecord): Record<string, unknown> {
  const connection = flowConnection(loaded.model, flow);
  return {
    id: flow.flowId,
    name: flow.flowName,
    kind: connection.flow?.kind ?? null,
    direction: connection.flow?.direction ?? null,
    data: dataRef(loaded.index, flow.dataId),
    from: flowSource(loaded, flow),
    to: flowTarget(loaded, flow),
    chain: chainRefs(loaded.index, flow),
    trigger: connection.flow?.trigger ?? null,
    postcondition: connection.flow?.postcondition ?? null,
  };
}
