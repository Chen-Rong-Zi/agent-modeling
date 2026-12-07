import type {
  AuthoredModel,
  Connection,
  DataElementId,
  ModelIndex,
  ModuleId,
} from "./model.js";
import type { Scene, ViewState } from "./view.js";

export interface FlowRecord {
  key: string;
  connectionIndex: number;
  targetIndex: number;
  flowId: string;
  flowName: string;
  dataId: DataElementId;
  dataName: string;
  chainIds: string[];
  sourceModuleId: ModuleId;
  targetModuleId: ModuleId;
  modulePath: ModuleId[];
  pathKeys: string[];
  trigger?: string;
  postcondition?: string;
}

export interface ModelMatch {
  kind: "module" | "data";
  id: string;
  name: string;
  path: string;
}

export type ModelQueryReason =
  | "empty-query"
  | "no-match"
  | "unconnected-data"
  | "no-linked-flows";

export interface ModelQueryResult {
  query: string;
  flows: FlowRecord[];
  matchedModules: ModelMatch[];
  matchedData: ModelMatch[];
  reason?: ModelQueryReason;
}

export type FlowQueryReason = "no-match" | "no-flows";

export interface FlowQueryResult {
  query: string;
  flows: FlowRecord[];
  reason?: FlowQueryReason;
}

export interface ModuleStep {
  moduleId: ModuleId;
  name: string;
  role: "start" | "via" | "end";
}

export interface QueryHighlight {
  moduleIds: ReadonlySet<ModuleId>;
  edgeKeys: ReadonlySet<string>;
}

interface EdgeRecord {
  key: string;
  connectionIndex: number;
  targetIndex: number;
  sourceModuleId: ModuleId;
  targetModuleId: ModuleId;
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("zh-CN");
}

function includes(value: string, query: string): boolean {
  return normalize(value).includes(normalize(query));
}

export function dataPath(index: ModelIndex, id: DataElementId): string {
  const names: string[] = [];
  let current: string | undefined = id;
  const seen = new Set<string>();
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    const entry = index.dataElements.get(current);
    if (!entry) break;
    names.unshift(entry.element.name);
    current = entry.parentId;
  }
  return names.join(".") || id;
}

export function flowEdgeKey(connectionIndex: number, targetIndex: number): string {
  return `${connectionIndex}:${targetIndex}`;
}

function chainName(
  model: AuthoredModel,
  connection: Connection,
  index: ModelIndex,
): { name: string; ids: string[] } {
  const chainById = new Map((model.chains ?? []).map((chain) => [chain.id, chain]));
  const ids = connection.flow?.chains.map((reference) => reference.id) ?? [];
  const names = ids
    .map((id) => chainById.get(id)?.name)
    .filter((name): name is string => Boolean(name));
  return {
    name: [...new Set(names)].join(" / ") || `${dataPath(index, connection.data)} 数据流`,
    ids,
  };
}

function flowId(connection: Connection, connectionIndex: number): string {
  return connection.flow?.id ?? `FLOW-${connectionIndex + 1}`;
}

export function buildFlowCatalog(
  model: AuthoredModel,
  index: ModelIndex,
): FlowRecord[] {
  const flows: FlowRecord[] = [];
  const edges: EdgeRecord[] = [];
  for (const [connectionIndex, connection] of model.connections.entries()) {
    const name = chainName(model, connection, index);
    connection.to.forEach((target, targetIndex) => {
      const key = flowEdgeKey(connectionIndex, targetIndex);
      const sourceModuleId = connection.from[0];
      const targetModuleId = target[0];
      const record: FlowRecord = {
        key,
        connectionIndex,
        targetIndex,
        flowId: flowId(connection, connectionIndex),
        flowName: name.name,
        dataId: connection.data,
        dataName: dataPath(index, connection.data),
        chainIds: name.ids,
        sourceModuleId,
        targetModuleId,
        modulePath: [sourceModuleId, targetModuleId],
        pathKeys: [key],
        ...(connection.flow?.trigger === undefined ? {} : { trigger: connection.flow.trigger }),
        ...(connection.flow?.postcondition === undefined ? {} : { postcondition: connection.flow.postcondition }),
      };
      flows.push(record);
      edges.push({
        key,
        connectionIndex,
        targetIndex,
        sourceModuleId,
        targetModuleId,
      });
    });
  }

  for (const flow of flows) {
    const used = new Set<string>([flow.key]);
    const path = [flow.sourceModuleId, flow.targetModuleId];

    let first = path[0]!;
    while (true) {
      const predecessors = edges.filter(
        (edge) =>
          edge.sourceModuleId !== edge.targetModuleId &&
          edge.targetModuleId === first &&
          !used.has(edge.key) &&
          flows.find((candidate) => candidate.key === edge.key)?.dataId === flow.dataId,
      );
      if (predecessors.length !== 1) break;
      const predecessor = predecessors[0]!;
      used.add(predecessor.key);
      path.unshift(predecessor.sourceModuleId);
      first = predecessor.sourceModuleId;
      if (used.size > edges.length) break;
    }

    let last = path.at(-1)!;
    while (true) {
      const successors = edges.filter(
        (edge) =>
          edge.sourceModuleId !== edge.targetModuleId &&
          edge.sourceModuleId === last &&
          !used.has(edge.key) &&
          flows.find((candidate) => candidate.key === edge.key)?.dataId === flow.dataId,
      );
      if (successors.length !== 1) break;
      const successor = successors[0]!;
      used.add(successor.key);
      path.push(successor.targetModuleId);
      last = successor.targetModuleId;
      if (used.size > edges.length) break;
    }

    flow.modulePath = path.filter((id, position) => position === 0 || id !== path[position - 1]);
    flow.pathKeys = [...used];
  }
  return flows;
}

function moduleMatches(index: ModelIndex, query: string): ModelMatch[] {
  const matches: ModelMatch[] = [];
  for (const module of index.modules.values()) {
    if ([module.id, module.name].some((value) => includes(value, query))) {
      matches.push({
        kind: "module",
        id: module.id,
        name: module.name,
        path: module.name,
      });
    }
  }
  return matches;
}

function dataMatches(index: ModelIndex, query: string): ModelMatch[] {
  const matches: ModelMatch[] = [];
  for (const [id, entry] of index.dataElements) {
    const path = dataPath(index, id);
    if ([id, entry.element.name, path].some((value) => includes(value, query))) {
      matches.push({
        kind: "data",
        id,
        name: entry.element.name,
        path,
      });
    }
  }
  return matches;
}

function dataWithin(
  candidate: DataElementId,
  ancestor: DataElementId,
  index: ModelIndex,
): boolean {
  let current: DataElementId | undefined = candidate;
  const seen = new Set<DataElementId>();
  while (current !== undefined && !seen.has(current)) {
    if (current === ancestor) return true;
    seen.add(current);
    current = index.dataElements.get(current)?.parentId;
  }
  return false;
}

function moduleWithin(
  candidate: ModuleId,
  ancestor: ModuleId,
  index: ModelIndex,
): boolean {
  return candidate === ancestor || (index.ancestors.get(candidate) ?? []).includes(ancestor);
}

function uniqueFlows(flows: FlowRecord[]): FlowRecord[] {
  const seen = new Set<string>();
  return flows.filter((flow) => {
    if (seen.has(flow.key)) return false;
    seen.add(flow.key);
    return true;
  });
}

export function queryFlowsByModel(
  model: AuthoredModel,
  index: ModelIndex,
  query: string,
  catalog: FlowRecord[] = buildFlowCatalog(model, index),
): ModelQueryResult {
  const value = query.trim();
  if (!value) {
    return {
      query: value,
      flows: [],
      matchedModules: [],
      matchedData: [],
      reason: "empty-query",
    };
  }

  const matchedModules = moduleMatches(index, value);
  const matchedData = dataMatches(index, value);
  if (matchedModules.length === 0 && matchedData.length === 0) {
    return {
      query: value,
      flows: [],
      matchedModules,
      matchedData,
      reason: "no-match",
    };
  }

  const flows = uniqueFlows(
    catalog.filter(
      (flow) =>
        [flow.sourceModuleId, flow.targetModuleId].some((moduleId) =>
          matchedModules.some((match) => moduleWithin(moduleId, match.id, index)),
        ) ||
        matchedData.some(
          (match) =>
            dataWithin(flow.dataId, match.id, index) ||
            dataWithin(match.id, flow.dataId, index),
        ),
    ),
  );

  return {
    query: value,
    flows,
    matchedModules,
    matchedData,
    ...(flows.length > 0
      ? {}
      : {
          reason:
            matchedData.length > 0
              ? ("unconnected-data" as const)
              : ("no-linked-flows" as const),
        }),
  };
}

function flowAliases(flow: FlowRecord, index: ModelIndex): string[] {
  const source = index.modules.get(flow.sourceModuleId)?.name ?? flow.sourceModuleId;
  const target = index.modules.get(flow.targetModuleId)?.name ?? flow.targetModuleId;
  const pathNames = flow.modulePath.map(
    (moduleId) => index.modules.get(moduleId)?.name ?? moduleId,
  );
  return [
    flow.flowId,
    flow.flowName,
    flow.dataId,
    flow.dataName,
    dataPath(index, flow.dataId),
    source,
    target,
    flow.sourceModuleId,
    flow.targetModuleId,
    ...flow.chainIds,
    ...pathNames,
    ...(flow.trigger === undefined ? [] : [flow.trigger]),
    ...(flow.postcondition === undefined ? [] : [flow.postcondition]),
  ];
}

export function queryFlowRecords(
  index: ModelIndex,
  query: string,
  catalog: FlowRecord[],
): FlowQueryResult {
  const value = query.trim();
  if (catalog.length === 0) {
    return { query: value, flows: [], reason: "no-flows" };
  }
  if (!value) return { query: value, flows: catalog };
  const flows = catalog.filter((flow) =>
    flowAliases(flow, index).some((alias) => includes(alias, value)),
  );
  return {
    query: value,
    flows,
    ...(flows.length === 0 ? { reason: "no-match" as const } : {}),
  };
}

export function flowModules(
  flow: FlowRecord,
  index: ModelIndex,
): ModuleStep[] {
  const path = flow.modulePath.filter(
    (moduleId, position) =>
      position === 0 || moduleId !== flow.modulePath[position - 1],
  );
  return path.map((moduleId, position) => ({
    moduleId,
    name: index.modules.get(moduleId)?.name ?? moduleId,
    role:
      path.length === 1
        ? "start"
        : position === 0
          ? "start"
          : position === path.length - 1
            ? "end"
            : "via",
  }));
}

export function highlightForFlow(flow: FlowRecord): QueryHighlight {
  return {
    moduleIds: new Set(flow.modulePath),
    edgeKeys: new Set(flow.pathKeys),
  };
}

export function highlightForModule(
  moduleId: ModuleId,
  flow: FlowRecord,
): QueryHighlight {
  return {
    moduleIds: new Set([moduleId]),
    edgeKeys: new Set(flow.pathKeys),
  };
}

export function revealModules(
  state: ViewState,
  index: ModelIndex,
  moduleIds: readonly ModuleId[],
): ViewState {
  const expandedModules = new Set(state.expandedModules);
  for (const moduleId of moduleIds) {
    for (const ancestor of index.ancestors.get(moduleId) ?? []) {
      if (index.parents.has(ancestor)) expandedModules.add(ancestor);
    }
  }
  return { ...state, expandedModules };
}

function sceneModules(scene: Scene) {
  const result: Array<{ id: ModuleId; x: number; y: number; width: number; height: number }> = [];
  const visit = (modules: Scene["modules"]) => {
    for (const module of modules) {
      result.push(module);
      visit(module.children);
    }
  };
  visit(scene.modules);
  return result;
}

export function cameraBoxForFlow(
  scene: Scene,
  flow: FlowRecord,
): string | undefined {
  const points: Array<{ x: number; y: number }> = [];
  const moduleIds = new Set(flow.modulePath);
  for (const module of sceneModules(scene)) {
    if (!moduleIds.has(module.id)) continue;
    points.push(
      { x: module.x, y: module.y },
      { x: module.x + module.width, y: module.y },
      { x: module.x, y: module.y + module.height },
      { x: module.x + module.width, y: module.y + module.height },
    );
  }
  const connectionIndexes = new Set(
    flow.pathKeys.map((key) => Number(key.split(":")[0])),
  );
  const routeIndexes = new Set(
    scene.routes.flatMap((route, routeIndex) =>
      connectionIndexes.has(route.connectionIndex) ? [routeIndex] : [],
    ),
  );
  for (const edge of scene.geometry?.edges ?? []) {
    if (!edge.references.some((reference) => routeIndexes.has(reference.routeIndex))) continue;
    points.push(edge.a, edge.b);
  }
  if (points.length === 0) return undefined;

  const padding = 72;
  const minWidth = 360;
  const minHeight = 240;
  const left = Math.min(...points.map((point) => point.x)) - padding;
  const top = Math.min(...points.map((point) => point.y)) - padding;
  const right = Math.max(...points.map((point) => point.x)) + padding;
  const bottom = Math.max(...points.map((point) => point.y)) + padding;
  const width = Math.max(minWidth, right - left);
  const height = Math.max(minHeight, bottom - top);
  return `${left} ${top} ${width} ${height}`;
}
