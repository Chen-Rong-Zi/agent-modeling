import type { FlowRecord } from "../query.js";
import { ModelInputError, loadQueryModel, type LoadedModel } from "./model-input.js";
import {
  boundaryMapping,
  chainRefs,
  dataFields,
  dataRef,
  flowEvidence,
  flowSource,
  flowSummary,
  flowTarget,
  incomingFlows,
  internalFlows,
  isWithinModule,
  moduleRef,
  normalizeMatchText,
  outgoingFlows,
} from "./model-refs.js";

export interface QueryModuleOptions {
  modelPath: string;
  id?: string;
  name?: string;
}

export interface QueryFlowOptions {
  modelPath: string;
  id: string;
}

function moduleCandidates(loaded: LoadedModel, name: string): string[] {
  return [...loaded.index.modules.values()]
    .filter((module) => normalizeMatchText(module.name) === normalizeMatchText(name))
    .map((module) => module.id)
    .sort();
}

export function resolveModuleSelector(
  loaded: LoadedModel,
  selector: { id?: string; name?: string },
): { kind: "id" | "name"; value: string; moduleId: string } {
  if (selector.id !== undefined && selector.name !== undefined) {
    throw new ModelInputError("query module accepts exactly one of --id or --name");
  }
  if (selector.id === undefined && selector.name === undefined) {
    throw new ModelInputError("query module requires --id or --name");
  }
  if (selector.id !== undefined) {
    if (!loaded.index.modules.has(selector.id)) {
      throw new ModelInputError(`unknown module id ${selector.id}`);
    }
    return { kind: "id", value: selector.id, moduleId: selector.id };
  }

  const value = selector.name!.trim();
  const exact = moduleCandidates(loaded, value);
  if (exact.length === 1) return { kind: "name", value, moduleId: exact[0]! };
  if (exact.length > 1) {
    throw new ModelInputError(`module name ${value} is ambiguous: ${exact.join(", ")}`);
  }

  const query = normalizeMatchText(value);
  const partial = [...loaded.index.modules.values()]
    .filter((module) => normalizeMatchText(module.name).includes(query))
    .map((module) => module.id)
    .sort();
  if (partial.length === 1) return { kind: "name", value, moduleId: partial[0]! };
  if (partial.length > 1) {
    throw new ModelInputError(`module name ${value} is ambiguous: ${partial.join(", ")}`);
  }
  throw new ModelInputError(`unknown module name ${value}`);
}

export async function queryModule(options: QueryModuleOptions): Promise<Record<string, unknown>> {
  const loaded = await loadQueryModel(options.modelPath);
  const selector = resolveModuleSelector(loaded, { id: options.id, name: options.name });
  const module = loaded.index.modules.get(selector.moduleId)!;
  const ref = moduleRef(loaded.index, selector.moduleId);
  const access = loaded.index.moduleAccess.get(selector.moduleId);
  const incoming = incomingFlows(loaded, selector.moduleId);
  const outgoing = outgoingFlows(loaded, selector.moduleId);

  return {
    schemaVersion: 1,
    command: "query module",
    model: loaded.summary,
    selector: { kind: selector.kind, value: selector.value },
    module: {
      id: module.id,
      name: module.name,
      description: module.description ?? null,
      parentId: ref.parentId,
      path: ref.path,
      pathNames: ref.pathNames,
      ancestors: loaded.index.ancestors.get(module.id) ?? [],
      children: (module.children ?? []).map((child) => ({
        id: child.id,
        name: child.name,
      })),
      ports: (module.ports ?? []).map((port) => ({
        id: port.id,
        direction: port.direction,
        data: dataRef(loaded.index, port.data),
        receivedInput: port.direction === "in" && (access?.inputs.has(port.data) ?? false),
        declaredOutput: port.direction === "out" && (access?.outputs.has(port.data) ?? false),
        bind: (port.bind ?? []).map(([moduleId, portId]) => ({ moduleId, portId })),
        boundChildren: boundChildrenFor(loaded, module.id, port.id),
      })),
    },
    incoming: incoming.map((flow) => flowSummary(loaded, flow)),
    outgoing: outgoing.map((flow) => flowSummary(loaded, flow)),
    internal: internalFlows(loaded, selector.moduleId).map((flow) => flowSummary(loaded, flow)),
    internalBoundaries: {
      incoming: incoming.map((flow) => ({
        flowId: flow.flowId,
        endpoint: flowTarget(loaded, flow),
        internal: boundaryMapping(loaded, flow, "target"),
      })),
      outgoing: outgoing.map((flow) => ({
        flowId: flow.flowId,
        endpoint: flowSource(loaded, flow),
        internal: boundaryMapping(loaded, flow, "source"),
      })),
    },
  };
}

function boundChildrenFor(
  loaded: LoadedModel,
  moduleId: string,
  portId: string,
): Array<{ moduleId: string; moduleName: string; portId: string }> {
  const children: Array<{ moduleId: string; moduleName: string; portId: string }> = [];
  for (const [childKey, parent] of loaded.index.bindings) {
    if (parent[0] !== moduleId || parent[1] !== portId) continue;
    const separator = childKey.indexOf("\0");
    if (separator < 0) continue;
    const childModule = childKey.slice(0, separator);
    const childPort = childKey.slice(separator + 1);
    children.push({
      moduleId: childModule,
      moduleName: loaded.index.modules.get(childModule)?.name ?? childModule,
      portId: childPort,
    });
  }
  return children.sort(
    (left, right) =>
      left.moduleId.localeCompare(right.moduleId) || left.portId.localeCompare(right.portId),
  );
}

function findFlowRecords(loaded: LoadedModel, id: string): FlowRecord[] {
  const exact = loaded.catalog.filter((flow) => flow.flowId === id);
  if (exact.length > 0) return exact.sort(compareRecords);
  const normalized = normalizeMatchText(id);
  return loaded.catalog
    .filter((flow) => normalizeMatchText(flow.flowId) === normalized)
    .sort(compareRecords);
}

function compareRecords(left: FlowRecord, right: FlowRecord): number {
  return (
    left.connectionIndex - right.connectionIndex ||
    left.targetIndex - right.targetIndex ||
    left.key.localeCompare(right.key)
  );
}

export async function queryFlow(options: QueryFlowOptions): Promise<Record<string, unknown>> {
  const loaded = await loadQueryModel(options.modelPath);
  const records = findFlowRecords(loaded, options.id);
  if (records.length === 0) {
    throw new ModelInputError(`unknown flow id ${options.id}`);
  }
  const first = records[0]!;
  const connection = loaded.model.connections[first.connectionIndex]!;
  const flow = connection.flow;
  if (flow === undefined) {
    throw new ModelInputError(`flow ${options.id} is not declared on its connection`);
  }
  const byKey = new Map(loaded.catalog.map((record) => [record.key, record]));
  const producer = moduleRef(
    loaded.index,
    flow.producer === first.sourceModuleId || isWithinModule(loaded.index, flow.producer, first.sourceModuleId)
      ? flow.producer
      : first.sourceModuleId,
  );
  const consumer = moduleRef(
    loaded.index,
    flow.consumer === first.targetModuleId || isWithinModule(loaded.index, flow.consumer, first.targetModuleId)
      ? flow.consumer
      : first.targetModuleId,
  );

  return {
    schemaVersion: 1,
    command: "query flow",
    model: loaded.summary,
    flow: {
      id: flow.id,
      name: first.flowName,
      kind: flow.kind,
      direction: flow.direction,
      producer,
      consumer,
      payload: dataRef(loaded.index, flow.payload),
      data: dataRef(loaded.index, first.dataId),
      trigger: flow.trigger ?? null,
      postcondition: flow.postcondition ?? null,
    },
    fields: dataFields(loaded.index, first.dataId).map((field, index) => ({
      ...field,
      role: index === 0 ? "payload" : "component",
    })),
    chains: records.map((record) => ({
      targetIndex: record.targetIndex,
      chain: chainRefs(loaded.index, record),
      edges: record.pathKeys
        .map((key) => byKey.get(key))
        .filter((edge): edge is FlowRecord => edge !== undefined)
        .map((edge) => ({
          connectionIndex: edge.connectionIndex,
          targetIndex: edge.targetIndex,
          flowId: edge.flowId,
          from: {
            ...flowSource(loaded, edge),
            internal: boundaryMapping(loaded, edge, "source"),
          },
          to: {
            ...flowTarget(loaded, edge),
            internal: boundaryMapping(loaded, edge, "target"),
          },
          data: dataRef(loaded.index, edge.dataId),
          kind: loaded.model.connections[edge.connectionIndex]!.flow?.kind ?? null,
          direction: loaded.model.connections[edge.connectionIndex]!.flow?.direction ?? null,
          trigger: loaded.model.connections[edge.connectionIndex]!.flow?.trigger ?? null,
          postcondition: loaded.model.connections[edge.connectionIndex]!.flow?.postcondition ?? null,
        })),
    })),
    evidence: flowEvidence(loaded, first),
  };
}
