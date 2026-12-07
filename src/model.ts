import { z } from "zod";

const Id = z.string().min(1);
const Endpoint = z.tuple([Id, Id]);

const PortSchema = z.object({
  id: Id,
  direction: z.enum(["in", "out"]),
  data: Id,
  bind: z.array(Endpoint).min(1).optional(),
}).strict();

const ChangeSchema = z.object({ on: Id, target: Id, text: z.string() }).strict();
const LineageSchema = z.object({ from: Id, to: Id }).strict();

const ModuleSchema = z.object({
  id: Id,
  name: z.string().min(1),
  description: z.string().optional(),
  get children() { return z.array(ModuleSchema).optional(); },
  ports: z.array(PortSchema).optional(),
  changes: z.array(ChangeSchema).optional(),
  lineage: z.array(LineageSchema).optional(),
}).strict();

const DataElementSchema = z.object({
  id: Id,
  // A data identity may be authored without a display name. Rendering keeps the
  // edge and omits its label; identity comes from the stable id.
  name: z.string(),
  description: z.string().optional(),
  get components() { return z.array(DataElementSchema).optional(); },
}).strict();

const ConnectionSchema = z.object({
  data: Id,
  from: Endpoint,
  to: z.array(Endpoint).min(1),
  flow: z
    .object({
      id: Id,
      chains: z
        .array(
          z
            .object({
              id: Id,
              step: z.number().int().positive(),
            })
            .strict(),
        )
        .min(1),
      kind: z.enum([
        "external-input",
        "internal-transfer",
        "external-output",
        "side-effect",
      ]),
      direction: z.enum(["request", "response", "internal", "effect"]),
      producer: Id,
      consumer: Id,
      payload: Id,
      trigger: z.string().min(1).optional(),
      postcondition: z.string().min(1).optional(),
    })
    .strict()
    .refine((flow) => Boolean(flow.trigger || flow.postcondition), {
      message: "A flow needs an explicit trigger or postcondition",
    })
    .optional(),
}).strict();

const FlowChainSchema = z
  .object({
    id: Id,
    name: z.string().min(1),
    description: z.string().optional(),
    // Optional single data identity for chains that must not change dataId at
    // any layer boundary (for example the AuthoredModel payload pipeline).
    data: Id.optional(),
  })
  .strict();

const AuthoredModelSchema = z.object({
  id: Id,
  root: ModuleSchema,
  data: z.array(DataElementSchema),
  connections: z.array(ConnectionSchema),
  chains: z.array(FlowChainSchema).optional(),
}).strict();

export type Module = z.infer<typeof ModuleSchema>;
export type DataElement = z.infer<typeof DataElementSchema>;
export type Connection = z.infer<typeof ConnectionSchema>;
export type ConnectionFlow = NonNullable<Connection["flow"]>;
export type FlowChain = z.infer<typeof FlowChainSchema>;
export type AuthoredModel = z.infer<typeof AuthoredModelSchema>;
export type Endpoint = z.infer<typeof Endpoint>;
export type DataElementId = string;
export type ModuleId = string;

export interface FlowStep {
  chainId: string;
  step: number;
  connectionIndex: number;
  connection: Connection;
  flow: ConnectionFlow;
}

export interface FlowDeclaration {
  connectionIndex: number;
  connection: Connection;
  flow: ConnectionFlow;
}

export interface FlowChainIndex extends FlowChain {
  steps: FlowStep[];
  connected: boolean;
}

export interface ModelIssue {
  path: (string | number)[];
  message: string;
}

export interface ModelIndex {
  modules: Map<ModuleId, Module>;
  parents: Map<ModuleId, ModuleId>;
  ancestors: Map<ModuleId, ModuleId[]>;
  dataElements: Map<DataElementId, { element: DataElement; parentId?: DataElementId }>;
  dataScopes: Map<DataElementId, Set<DataElementId>>;
  topLevelData: Map<string, DataElement>;
  ports: Map<string, { moduleId: ModuleId; port: NonNullable<Module["ports"]>[number] }>;
  bindings: Map<string, Endpoint>;
  bindingPaths: Map<string, Endpoint[]>;
  moduleAccess: Map<ModuleId, { inputs: Set<DataElementId>; outputs: Set<DataElementId> }>;
  flows: Map<string, FlowDeclaration>;
  flowChains: Map<string, FlowChainIndex>;
}

export type ParseModelResult =
  | { ok: true; model: AuthoredModel; index: ModelIndex }
  | { ok: false; issues: ModelIssue[] };

const endpointKey = ([moduleId, portId]: Endpoint) => `${moduleId}\0${portId}`;
const dataScope = (id: DataElementId, elements: Map<DataElementId, { element: DataElement }>) => {
  const scope = new Set<DataElementId>();
  const add = (elementId: DataElementId) => {
    scope.add(elementId);
    for (const child of elements.get(elementId)?.element.components ?? []) add(child.id);
  };
  add(id);
  return scope;
};

export function parseModel(text: string): ParseModelResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, issues: [{ path: [], message: error instanceof Error ? error.message : "Invalid JSON" }] };
  }
  const shape = AuthoredModelSchema.safeParse(raw);
  if (!shape.success) return { ok: false, issues: shape.error.issues.map(({ path, message }) => ({ path: path.filter((part): part is string | number => typeof part === "string" || typeof part === "number"), message })) };
  const model = shape.data;
  const issues: ModelIssue[] = [];
  const addIssue = (path: (string | number)[], message: string) => issues.push({ path, message });
  const modules = new Map<ModuleId, Module>();
  const parents = new Map<ModuleId, ModuleId>();
  const ancestors = new Map<ModuleId, ModuleId[]>();
  const dataElements = new Map<DataElementId, { element: DataElement; parentId?: DataElementId }>();
  const topLevelData = new Map<string, DataElement>();
  const ports = new Map<string, { moduleId: ModuleId; port: NonNullable<Module["ports"]>[number] }>();
  const portPaths = new Map<string, (string | number)[]>();
  const bindings = new Map<string, Endpoint>();
  const modulePaths = new Map<ModuleId, (string | number)[]>();
  const chainDefinitions = new Map<string, FlowChain>();
  const flows = new Map<string, FlowDeclaration>();

  for (const [index, chain] of (model.chains ?? []).entries()) {
    if (chainDefinitions.has(chain.id)) {
      addIssue(["chains", index, "id"], `Duplicate chain ID ${chain.id}`);
    } else {
      chainDefinitions.set(chain.id, chain);
    }
  }

  const visitModule = (module: Module, parentId: ModuleId | undefined, lineage: ModuleId[], path: (string | number)[]) => {
    if (modules.has(module.id)) addIssue([...path, "id"], `Duplicate module ID ${module.id}`);
    else {
      modules.set(module.id, module);
      modulePaths.set(module.id, path);
      if (parentId !== undefined) parents.set(module.id, parentId);
      ancestors.set(module.id, lineage);
    }
    const localPorts = new Set<string>();
    for (const [index, port] of (module.ports ?? []).entries()) {
      const portPath = [...path, "ports", index];
      if (localPorts.has(port.id)) addIssue([...portPath, "id"], `Duplicate port ID ${port.id} in module ${module.id}`);
      localPorts.add(port.id);
      const key = endpointKey([module.id, port.id]);
      ports.set(key, { moduleId: module.id, port });
      portPaths.set(key, portPath);
    }
    for (const [index, child] of (module.children ?? []).entries()) visitModule(child, module.id, [...lineage, module.id], [...path, "children", index]);
  };
  visitModule(model.root, undefined, [], ["root"]);

  const visitData = (element: DataElement, parentId: DataElementId | undefined, path: (string | number)[]) => {
    if (dataElements.has(element.id)) addIssue([...path, "id"], `Duplicate data element ID ${element.id}`);
    else {
      dataElements.set(element.id, { element, ...(parentId === undefined ? {} : { parentId }) });
    }
    for (const [index, child] of (element.components ?? []).entries()) visitData(child, element.id, [...path, "components", index]);
  };
  for (const [index, element] of model.data.entries()) {
    topLevelData.set(element.id, element);
    visitData(element, undefined, ["data", index]);
  }
  for (const [key, { port }] of ports) {
    if (!dataElements.has(port.data)) addIssue([...(portPaths.get(key) ?? []), "data"], `Unknown data element ${port.data}`);
  }

  for (const [key, { moduleId, port }] of ports) {
    if (!dataElements.has(port.data)) continue;
    for (const [index, target] of (port.bind ?? []).entries()) {
      const path = [...(portPaths.get(key) ?? []), "bind", index];
      const targetPort = ports.get(endpointKey(target));
      if (!targetPort) {
        addIssue(path, `Unknown binding endpoint ${target.join("/")}`);
        continue;
      }
      if (ancestors.get(target[0])?.at(-1) !== moduleId) {
        addIssue(path, `Binding target ${target[0]} is not a direct child of ${moduleId}`);
        continue;
      }
      if (targetPort.port.direction !== port.direction) addIssue(path, "Binding directions must match");
      if (bindings.has(endpointKey(target))) addIssue(path, `Interface ${target.join("/")} has more than one parent binding`);
      else bindings.set(endpointKey(target), [moduleId, port.id]);
      if (port.direction === "in") {
        if (!isWithin(targetPort.port.data, port.data, dataElements)) addIssue(path, `Input binding widens or changes data from ${port.data} to ${targetPort.port.data}`);
      } else if (port.data !== targetPort.port.data) {
        addIssue(path, `Output binding must preserve data identity ${port.data}`);
      }
    }
  }

  const boundChildren = new Map<string, string[]>();
  for (const [childKey, parent] of bindings) {
    const parentKey = endpointKey(parent);
    boundChildren.set(parentKey, [
      ...(boundChildren.get(parentKey) ?? []),
      childKey,
    ]);
  }

  const moduleAccess = new Map<ModuleId, { inputs: Set<DataElementId>; outputs: Set<DataElementId> }>();
  for (const moduleId of modules.keys()) moduleAccess.set(moduleId, { inputs: new Set(), outputs: new Set() });
  const receivedPorts = new Set<string>();
  for (const [index, connection] of model.connections.entries()) {
    const path = ["connections", index];
    if (!dataElements.has(connection.data)) addIssue([...path, "data"], `Unknown data element ${connection.data}`);
    const source = ports.get(endpointKey(connection.from));
    if (!source) addIssue([...path, "from"], `Unknown source endpoint ${connection.from.join("/")}`);
    else if (source.port.direction !== "out") addIssue([...path, "from"], "Connection source must be an output");
    else if (source.port.data !== connection.data) addIssue([...path, "from"], "Connection data does not match source interface");
    const seenTargets = new Set<string>();
    for (const [targetIndex, endpoint] of connection.to.entries()) {
      const targetKey = endpointKey(endpoint);
      if (seenTargets.has(targetKey)) addIssue([...path, "to", targetIndex], "Duplicate connection target");
      seenTargets.add(targetKey);
      const target = ports.get(targetKey);
      if (!target) addIssue([...path, "to", targetIndex], `Unknown target endpoint ${endpoint.join("/")}`);
      else if (target.port.direction !== "in") addIssue([...path, "to", targetIndex], "Connection target must be an input");
      else if (target.port.data !== connection.data) addIssue([...path, "to", targetIndex], "Connection data does not match target interface");
      else receivedPorts.add(targetKey);
      if (source && target && !pathToCommonAncestor(connection.from, endpoint, ancestors, bindings)) addIssue([...path, "to", targetIndex], "Cross-boundary connection is missing an explicit binding path");
    }
    if (connection.flow) {
      const flowPath = [...path, "flow"];
      const flow = connection.flow;
      if (flows.has(flow.id)) {
        addIssue([...flowPath, "id"], `Duplicate flow ID ${flow.id}`);
      }
      const seenChains = new Set<string>();
      for (const [chainIndex, membership] of flow.chains.entries()) {
        if (seenChains.has(membership.id)) {
          addIssue(
            [...flowPath, "chains", chainIndex, "id"],
            `Duplicate chain membership ${membership.id}`,
          );
        }
        seenChains.add(membership.id);
        if (!chainDefinitions.has(membership.id)) {
          addIssue(
            [...flowPath, "chains", chainIndex, "id"],
            `Unknown flow chain ${membership.id}; declare it in chains[]`,
          );
        }
      }
      if (flow.payload !== connection.data) {
        addIssue(
          [...flowPath, "payload"],
          `Flow payload ${flow.payload} must equal connection data ${connection.data}`,
        );
      }
      if (!modules.has(flow.producer)) {
        addIssue([...flowPath, "producer"], `Unknown producer module ${flow.producer}`);
      } else if (!isSelfOrDescendant(flow.producer, connection.from[0], parents)) {
        addIssue(
          [...flowPath, "producer"],
          `Producer ${flow.producer} is outside source boundary ${connection.from[0]}`,
        );
      }
      if (!modules.has(flow.consumer)) {
        addIssue([...flowPath, "consumer"], `Unknown consumer module ${flow.consumer}`);
      } else if (
        !connection.to.some(([moduleId]) =>
          isSelfOrDescendant(flow.consumer, moduleId, parents),
        )
      ) {
        addIssue(
          [...flowPath, "consumer"],
          `Consumer ${flow.consumer} is outside every target boundary`,
        );
      }
      if (!flows.has(flow.id)) {
        flows.set(flow.id, { connectionIndex: index, connection, flow });
      }
    }
  }

  // Path-level identity validation. A module with internal children must
  // expose a real flow from an internal producer to an external consumer, and
  // the data identity must not change when the flow crosses the container
  // boundary. A container-boundary edge is only accepted when an internal
  // connection feeds the same boundary port with the same dataId.
  const modulesWithChildren = [...modules.values()].filter(
    (module) =>
      module.id !== model.root.id && (module.children?.length ?? 0) > 0,
  );
  if (modulesWithChildren.length > 0) {
    let modelHasInternalOrigin = false;
    for (const parent of modulesWithChildren) {
      const parentId = parent.id;
      const external = model.connections.filter((connection) => {
        const sourceInside =
          connection.from[0] === parentId
            ? true
            : isSelfOrDescendant(connection.from[0], parentId, parents);
        if (!sourceInside) return false;
        return connection.to.some(
          ([targetModule]) =>
            !isSelfOrDescendant(targetModule, parentId, parents),
        );
      });
      if (!external.length) continue;
      for (const connection of external) {
        const connectionIndex = model.connections.indexOf(connection);
        if (connection.from[0] !== parentId) {
          // The external edge is produced by a module inside the container.
          modelHasInternalOrigin = true;
          continue;
        }
        const boundaryKey = endpointKey(connection.from);
        const internalSources = boundChildren.get(boundaryKey) ?? [];
        if (!internalSources.length) {
          addIssue(
            ["connections", connectionIndex],
            `Module ${parentId} exposes external flow ${connection.data} from its boundary without an internal producer of the same data identity`,
          );
          continue;
        }
        const mismatch = internalSources
          .map((key) => ports.get(key))
          .find(
            (internal) =>
              internal !== undefined && internal.port.data !== connection.data,
          );
        if (mismatch) {
          addIssue(
            ["connections", connectionIndex],
            `External flow ${connection.data} from ${parentId} does not match internal source data ${mismatch.port.data}`,
          );
          continue;
        }
        modelHasInternalOrigin = true;
      }
    }
    if (!modelHasInternalOrigin) {
      addIssue(
        ["connections"],
        "Model with internal modules must declare at least one flow from an internal descendant to an external consumer",
      );
    }
  }

  let propagated = true;
  while (propagated) {
    propagated = false;
    for (const [childKey, parentEndpoint] of bindings) {
      const parentKey = endpointKey(parentEndpoint);
      const parent = ports.get(parentKey);
      const child = ports.get(childKey);
      if (parent?.port.direction === "in" && child?.port.direction === "in" && receivedPorts.has(parentKey) && !receivedPorts.has(childKey)) {
        receivedPorts.add(childKey);
        propagated = true;
      }
    }
  }

  for (const [key, { moduleId, port }] of ports) {
    const access = moduleAccess.get(moduleId)!;
    for (const id of dataScope(port.data, dataElements)) {
      if (port.direction === "out") access.outputs.add(id);
      else if (receivedPorts.has(key)) access.inputs.add(id);
    }
  }

  for (const [moduleId, module] of modules) {
    const access = moduleAccess.get(moduleId)!;
    const modulePath = modulePaths.get(moduleId) ?? [];
    for (const [index, change] of (module.changes ?? []).entries()) {
      const path = [...modulePath, "changes", index];
      if (!access.inputs.has(change.on)) addIssue([...path, "on"], `Change trigger ${change.on} is not an actual input`);
      if (!access.inputs.has(change.target) && !access.outputs.has(change.target)) addIssue([...path, "target"], `Change target ${change.target} is not an input or declared output`);
    }
    for (const [index, item] of (module.lineage ?? []).entries()) {
      const path = [...modulePath, "lineage", index];
      if (!access.inputs.has(item.from) && !access.outputs.has(item.from)) addIssue([...path, "from"], `Lineage source ${item.from} is not an input or declared output`);
      if (!access.inputs.has(item.to) && !access.outputs.has(item.to)) addIssue([...path, "to"], `Lineage target ${item.to} is not an input or declared output`);
    }
  }

  if (issues.length) return { ok: false, issues };
  const flowChains = new Map<string, FlowChainIndex>();
  for (const [chainId, definition] of chainDefinitions) {
    const steps = [...flows.values()]
      .flatMap((declaration) => {
        const membership = declaration.flow.chains.find(
          (candidate) => candidate.id === chainId,
        );
        return membership
          ? [
              {
                ...declaration,
                chainId,
                step: membership.step,
              },
            ]
          : [];
      })
      .sort(
        (left, right) =>
          left.step - right.step ||
          left.connectionIndex - right.connectionIndex,
      );
    if (!steps.length) {
      addIssue(
        ["chains", definition.id],
        `Flow chain ${definition.id} has no declared steps`,
      );
      continue;
    }
    const byStep = new Map<number, FlowStep[]>();
    for (const step of steps) {
      byStep.set(step.step, [...(byStep.get(step.step) ?? []), step]);
    }
    const stepNumbers = [...byStep.keys()].sort((left, right) => left - right);
    let connected = true;
    for (let index = 1; index < stepNumbers.length; index++) {
      const previous = byStep.get(stepNumbers[index - 1]!) ?? [];
      const current = byStep.get(stepNumbers[index]!) ?? [];
      for (const step of current) {
        if (!previous.some((candidate) => candidate.flow.consumer === step.flow.producer)) {
          connected = false;
          addIssue(
            ["connections", step.connectionIndex, "flow"],
            `Flow ${step.flow.id} step ${step.step} is not joined to the previous step: producer ${step.flow.producer} is not a previous consumer`,
          );
        }
      }
    }
    if (definition.data !== undefined) {
      for (const step of steps) {
        if (step.connection.data !== definition.data) {
          addIssue(
            ["connections", step.connectionIndex, "flow", "payload"],
            `Flow chain ${definition.id} changes data identity: step ${step.step} carries ${step.connection.data} but the chain declares ${definition.data}`,
          );
        }
      }
    }
    flowChains.set(chainId, { ...definition, steps, connected });
  }
  if (issues.length) return { ok: false, issues };
  const bindingPaths = new Map<string, Endpoint[]>();
  for (const key of ports.keys()) {
    const path: Endpoint[] = [];
    let currentKey = key;
    while (bindings.has(currentKey)) {
      const parent = bindings.get(currentKey)!;
      path.push(parent);
      currentKey = endpointKey(parent);
    }
    if (path.length) bindingPaths.set(key, path);
  }
  const dataScopes = new Map([...dataElements.keys()].map((id) => [id, dataScope(id, dataElements)]));
  return {
    ok: true,
    model,
    index: { modules, parents, ancestors, dataElements, dataScopes, topLevelData, ports, bindings, bindingPaths, moduleAccess, flows, flowChains },
  };
}

function isSelfOrDescendant(
  candidate: ModuleId,
  ancestor: ModuleId,
  parents: Map<ModuleId, ModuleId>,
) {
  let current: ModuleId | undefined = candidate;
  while (current !== undefined) {
    if (current === ancestor) return true;
    current = parents.get(current);
  }
  return false;
}

function isWithin(candidate: DataElementId, parent: DataElementId, elements: Map<DataElementId, { parentId?: DataElementId }>) {
  let current: DataElementId | undefined = candidate;
  while (current !== undefined) {
    if (current === parent) return true;
    current = elements.get(current)?.parentId;
  }
  return false;
}

function pathToCommonAncestor(
  from: Endpoint,
  to: Endpoint,
  ancestors: Map<ModuleId, ModuleId[]>,
  bindings: Map<string, Endpoint>,
) {
  const fromAncestors = ancestors.get(from[0]) ?? [];
  const toAncestors = ancestors.get(to[0]) ?? [];
  const common = fromAncestors.includes(to[0]) ? to[0] : toAncestors.includes(from[0]) ? from[0]
    : [...fromAncestors].reverse().find((id) => toAncestors.includes(id));
  if (common === undefined) return false;
  const complete = (endpoint: Endpoint) => {
    let current: Endpoint = endpoint;
    while (current[0] !== common) {
      if (ancestors.get(current[0])?.at(-1) === common) return true;
      const parent = bindings.get(endpointKey(current));
      if (!parent) return false;
      current = parent;
    }
    return true;
  };
  return complete(from) && complete(to);
}
