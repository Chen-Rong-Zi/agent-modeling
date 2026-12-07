import { paint } from "./paint.js";
import { routeScene, type RouteGeometry } from "./routing.js";
import type {
  AuthoredModel,
  ConnectionFlow,
  DataElementId,
  Endpoint,
  ModuleId,
} from "./model.js";
import type { DataElement } from "./model.js";

export type Selection =
  | { kind: "module"; id: ModuleId }
  | {
      kind: "data";
      id: DataElementId;
      endpoint?: Endpoint;
      flowId?: string;
    };

export interface ViewState {
  expandedModules: Set<ModuleId>;
  expandedData: Set<DataElementId>;
  focus?: ModuleId;
  dataFocus?: DataElementId;
  notice?: string;
  selection?: Selection;
}

export type ViewAction =
  | { type: "refine-module"; id: ModuleId }
  | { type: "abstract-module"; id: ModuleId }
  | { type: "refine-data"; id: DataElementId }
  | { type: "abstract-data"; id: DataElementId }
  | { type: "focus"; id: ModuleId }
  | { type: "overview" }
  | { type: "select"; selection?: Selection };

export interface SceneModule {
  id: ModuleId;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  children: SceneModule[];
}

export interface SceneDataBand {
  occurrence: string;
  routeIndex?: number;
  id: DataElementId;
  name: string;
  parentId?: DataElementId;
  x: number;
  y: number;
  width: number;
  height: number;
  expanded: boolean;
  children: SceneDataBand[];
}

export interface SceneEndpoint {
  point?: { x: number; y: number; dockX: number; internalX: number; output: boolean };
  moduleId: ModuleId;
  portId?: string;
  scopeId: DataElementId;
  original: Endpoint;
  unresolved?: boolean;
  branches: SceneEndpoint[];
}

export interface SceneRoute {
  flowId: string;
  flow?: ConnectionFlow;
  connectionIndex: number;
  targetIndexes: number[];
  regionId: string;
  fromChain: SceneEndpoint[];
  toChains: SceneEndpoint[][];
  dataId: DataElementId;
  from: SceneEndpoint;
  to: SceneEndpoint[];
  band?: SceneDataBand;
}

export interface Scene {
  geometry?: RouteGeometry;
  modules: SceneModule[];
  data: SceneDataBand[];
  routes: SceneRoute[];
  breadcrumbs: { id: string; name: string; kind?: "module" | "data" }[];
  selection?: Selection;
}

export interface DeriveSceneOptions {
  dataBands?: boolean;
  geometry?: boolean;
}

export interface ReconcileViewStateOptions {
  fallback?: "ancestor" | "overview";
}

const moduleGap = 24;
const moduleWidth = 220;
const moduleHeader = 84;
const dataInset = 16;
const dataHeader = 42;

export function initialViewState(): ViewState {
  return { expandedModules: new Set(), expandedData: new Set() };
}

export function reduceView(state: ViewState, action: ViewAction, model?: AuthoredModel): ViewState {
  const next: ViewState = {
    expandedModules: new Set(state.expandedModules),
    expandedData: new Set(state.expandedData),
    ...(state.focus === undefined ? {} : { focus: state.focus }),
    ...(state.dataFocus === undefined ? {} : { dataFocus: state.dataFocus }),
    ...(state.selection === undefined ? {} : { selection: state.selection }),
  };
  switch (action.type) {
    case "refine-module": next.expandedModules.add(action.id); next.focus = action.id; next.dataFocus = undefined; break;
    case "abstract-module":
      next.expandedModules.delete(action.id);
      next.dataFocus = undefined;
      next.focus = model ? findModuleParent(model, action.id) : undefined;
      break;
    case "refine-data": next.expandedData.add(action.id); next.dataFocus = action.id; break;
    case "abstract-data": next.expandedData.delete(action.id); next.dataFocus = model ? findDataParent(model, action.id) : undefined; next.focus = undefined; break;
    case "focus": next.focus = action.id; next.dataFocus = undefined; break;
    case "overview": next.focus = undefined; next.dataFocus = undefined; break;
    case "select": next.selection = action.selection; break;
  }
  return next;
}

export function reconcileViewState(
  state: ViewState,
  previous: AuthoredModel,
  current: AuthoredModel,
  options: ReconcileViewStateOptions = {},
): ViewState {
  const fallback = options.fallback ?? "ancestor";
  const moduleIds = new Set<ModuleId>();
  const dataIds = new Set<DataElementId>();
  const parents = new Map<ModuleId, ModuleId>();
  const dataParents = new Map<DataElementId, DataElementId>();
  const visitModule = (module: AuthoredModel["root"], parent?: ModuleId) => {
    moduleIds.add(module.id);
    if (parent !== undefined) parents.set(module.id, parent);
    for (const child of module.children ?? []) visitModule(child, module.id);
  };
  const visitData = (item: DataElement, parent?: DataElementId) => {
    dataIds.add(item.id);
    if (parent !== undefined) dataParents.set(item.id, parent);
    for (const child of item.components ?? []) visitData(child, item.id);
  };
  visitModule(current.root);
  current.data.forEach((item) => visitData(item));
  const next: ViewState = {
    expandedModules: new Set([...state.expandedModules].filter((id) => moduleIds.has(id))),
    expandedData: new Set([...state.expandedData].filter((id) => dataIds.has(id))),
    ...(state.focus === undefined ? {} : { focus: state.focus }),
    ...(state.dataFocus === undefined ? {} : { dataFocus: state.dataFocus }),
    ...(state.selection === undefined ? {} : { selection: state.selection }),
  };
  if (next.focus !== undefined && !moduleIds.has(next.focus)) {
    if (fallback === "overview") {
      next.focus = undefined;
    } else {
      let parent = findModuleParent(previous, next.focus);
      while (parent !== undefined && !moduleIds.has(parent)) parent = findModuleParent(previous, parent);
      next.focus = parent;
    }
  }
  if (next.dataFocus !== undefined && !dataIds.has(next.dataFocus)) {
    next.dataFocus = undefined;
  }
  if (next.selection && !(next.selection.kind === "module" ? moduleIds.has(next.selection.id) : dataIds.has(next.selection.id))) {
    const { kind, id } = next.selection;
    if (fallback === "overview") {
      next.notice = `选择已失效：${id} 已删除，已回到总览。`;
      next.selection = undefined;
      next.focus = undefined;
      next.dataFocus = undefined;
    } else if (kind === "module") {
      next.notice = `选择已失效：${id} 已删除，已回退到仍存在的祖先。`;
      let parent = findModuleParent(previous, id);
      while (parent !== undefined && !moduleIds.has(parent)) parent = findModuleParent(previous, parent);
      next.selection = { kind: "module", id: parent ?? current.root.id };
      let ancestor = parents.get(next.selection.id);
      while (ancestor !== undefined) {
        next.expandedModules.add(ancestor);
        ancestor = parents.get(ancestor);
      }
    } else {
      next.notice = `选择已失效：${id} 已删除，已回退到仍存在的祖先。`;
      let parent = findDataParent(previous, id);
      while (parent !== undefined && !dataIds.has(parent)) parent = findDataParent(previous, parent);
      next.selection = parent === undefined ? { kind: "module", id: current.root.id } : { kind: "data", id: parent };
      let ancestor = dataParents.get(parent ?? "");
      while (ancestor !== undefined) {
        next.expandedData.add(ancestor);
        ancestor = dataParents.get(ancestor);
      }
    }
  }
  if (next.selection) {
    const selected = next.selection;
    const parentMap = selected.kind === "module" ? parents : dataParents;
    const expanded = selected.kind === "module" ? next.expandedModules : next.expandedData;
    let ancestor = parentMap.get(selected.id);
    while (ancestor !== undefined) {
      expanded.add(ancestor);
      ancestor = parentMap.get(ancestor);
    }
    if (selected.kind === "module") { next.focus = selected.id; next.dataFocus = undefined; }
    else next.dataFocus = selected.id;
  }
  return next;
}

function findModuleParent(model: AuthoredModel, id: ModuleId): ModuleId | undefined {
  const visit = (module: AuthoredModel["root"]): ModuleId | undefined => {
    for (const child of module.children ?? []) {
      if (child.id === id) return module.id;
      const found = visit(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return visit(model.root);
}

function findDataParent(model: AuthoredModel, id: DataElementId): DataElementId | undefined {
  const visit = (item: DataElement): DataElementId | undefined => {
    for (const child of item.components ?? []) {
      if (child.id === id) return item.id;
      const found = visit(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  for (const item of model.data) {
    const found = visit(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function formatReference(model: AuthoredModel, selection: Selection): string {
  if (selection.kind === "module") {
    const module = findModule(model.root, selection.id);
    return `model:${model.id}/module:${selection.id} ${module?.name ?? selection.id}`;
  }
  const data = findData(model.data, selection.id);
  return `model:${model.id}/data:${selection.id} ${data?.name ?? selection.id}`;
}

function findModule(module: AuthoredModel["root"], id: ModuleId): AuthoredModel["root"] | undefined {
  if (module.id === id) return module;
  for (const child of module.children ?? []) {
    const found = findModule(child, id);
    if (found) return found;
  }
  return undefined;
}

function findData(items: DataElement[], id: DataElementId): DataElement | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const found = findData(item.components ?? [], id);
    if (found) return found;
  }
  return undefined;
}

export function deriveScene(
  model: AuthoredModel,
  state: ViewState,
  options: DeriveSceneOptions = {},
): Scene {
  const showDataBands = options.dataBands !== false;
  const bandWidth = (item: DataElement): number => state.expandedData.has(item.id) && item.components?.length
    ? Math.max(280, ...item.components.map(child => bandWidth(child) + dataInset * 2))
    : Math.max(220, item.name.length * 14 + 80);
  const portCount = (module: AuthoredModel["root"]): number => Math.max(module.ports?.length ?? 0, ...(module.children ?? []).map(portCount));
  let gutter = 32 + portCount(model.root) * 12;
  const regionRoutes = new Map<string, SceneRoute[]>();
  const regionBandY = new Map<string, number>();
  const bandHeight = (item: DataElement): number => state.expandedData.has(item.id) && item.components?.length
    ? 60 + item.components.reduce((sum, child) => sum + bandHeight(child), 0) + (item.components.length - 1) * 12 + dataInset : dataHeader;
  const visible = new Map<ModuleId, SceneModule>();
  const channels = new Map<string, string[]>();
  const channelKey = (portId: string | undefined, dataId: string) => `${portId}\0${dataId}`;
  const layoutModule = (module: AuthoredModel["root"], x: number, y: number): SceneModule => {
    const children: SceneModule[] = [];
    const count = channels.get(module.id)?.length ?? module.ports?.length ?? 0;
    const inset = 52 + count * paint.lanePitch;
    if (state.expandedModules.has(module.id) || module.id === model.root.id) {
      let childY = y + Math.max(moduleHeader, 48 + count * paint.lanePitch);
      for (const child of module.children ?? []) {
        const sceneChild = layoutModule(child, x + inset, childY);
        children.push(sceneChild);
        childY += sceneChild.height + moduleGap;
      }
    }
    const labelWidth = [...module.name].reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 18 : 10), 40);
    const ownRoutes = showDataBands ? regionRoutes.get(module.id) ?? [] : [];
    const ownBands = ownRoutes.flatMap(route => { const item = findData(model.data, route.dataId); return item ? [item] : []; });
    const width = Math.max(moduleWidth, labelWidth + (children.length ? inset * 2 : 0), ...children.map(child => child.width + inset * 2), ...ownBands.map(item => bandWidth(item) + inset * 2));
    let height = children.length ? children.at(-1)!.y + children.at(-1)!.height - y + 24 : Math.max(moduleHeader, 52 + count * paint.lanePitch);
    if (showDataBands && ownBands.length) {
      regionBandY.set(module.id, y + 48 + height + 24);
      height += ownBands.reduce((sum, item) => sum + bandHeight(item) + 64, 0) + 24;
    }
    const result = { id: module.id, name: module.name, x, y, width, height, children };
    visible.set(module.id, result);
    return result;
  };
  const layoutModules = () => {
    let moduleX = gutter;
    return model.root.ports?.length || !model.root.children?.length ? [layoutModule(model.root, moduleX, 0)] : model.root.children.map((module) => {
      const sceneModule = layoutModule(module, moduleX, 0);
      moduleX += sceneModule.width + (showDataBands
        ? Math.max(100, ...model.data.map(item => bandWidth(item) + 40 + gutter * 2))
        : 180);
      return sceneModule;
    });
  };
  let modules = layoutModules();
  const dataBand = (item: DataElement, parentId: DataElementId | undefined, x: number, y: number, width: number, occurrence: string): SceneDataBand => {
    const expanded = state.expandedData.has(item.id) && Boolean(item.components?.length);
    const children: SceneDataBand[] = [];
    if (expanded) {
      let childY = y + dataHeader + 18;
      for (const child of item.components ?? []) {
        const sceneChild = dataBand(child, item.id, x + dataInset, childY, width - dataInset * 2, `${occurrence}/${child.id}`);
        children.push(sceneChild);
        childY += sceneChild.height + 12;
      }
    }
    const height = children.length ? children.at(-1)!.y + children.at(-1)!.height - y + dataInset : dataHeader;
    return { id: item.id, name: item.name, occurrence, ...(parentId === undefined ? {} : { parentId }), x, y, width, height, expanded, children };
  };
  const endpointKey = (endpoint: Endpoint) => `${endpoint[0]}\0${endpoint[1]}`;
  const ports = modelPorts(model);
  const bindings = modelIndexBindings(model);
  const project = (original: Endpoint, rootScope: DataElementId): SceneEndpoint => {
    let current: Endpoint = original;
    while (!visible.has(current[0])) {
      const parentEndpoint = bindings.get(endpointKey(current));
      if (!parentEndpoint) {
        const boundary = visibleAncestor(model, visible, current[0]);
        return { moduleId: boundary ?? current[0], scopeId: rootScope, original, unresolved: true, branches: [] };
      }
      current = parentEndpoint;
    }
    const port = ports.get(endpointKey(current));
    const lifted = endpointKey(current) !== endpointKey(original);
    const expanded = !lifted && (state.expandedModules.has(current[0]) || current[0] === model.root.id) && Boolean(findModule(model.root, current[0])?.children?.length);
    const scopeId = ports.get(endpointKey(original))?.data ?? rootScope;
    const branches = expanded ? (port?.bind ?? []).map((child) => project(child, scopeId)) : [];
    return {
      moduleId: current[0], portId: current[1], scopeId, original,
      ...(expanded && !port?.bind?.length ? { unresolved: true } : {}), branches,
    };
  };
  const routes: SceneRoute[] = [];
  for (const [connectionIndex, connection] of model.connections.entries()) {
    const from = project(connection.from, connection.data);
    const targets = connection.to.flatMap((target, targetIndex) =>
      sameCollapsedBoundary(model, visible, state, connection.from, target)
        ? []
        : [{ target, targetIndex }],
    );
    const to = targets.map(({ target }) => project(target, connection.data));
    if (to.length) {
      const parents = (id: string): string[] => { const parent = findModuleParent(model, id); return parent ? [...parents(parent), parent] : []; };
      const common = [from, ...to].map(endpoint => parents(endpoint.moduleId));
      const regionId = common[0]!.filter(id => common.every(list => list.includes(id))).at(-1) ?? model.root.id;
      const chain = (endpoint: SceneEndpoint): SceneEndpoint[] => {
        const result = [endpoint];
        let current = endpoint;
        while (findModuleParent(model, current.moduleId) !== regionId && current.moduleId !== regionId) {
          const parent = bindings.get(endpointKey([current.moduleId, current.portId ?? ""]));
          if (!parent || !visible.has(parent[0])) break;
          current = { moduleId: parent[0], portId: parent[1], scopeId: endpoint.scopeId, original: endpoint.original, branches: [] };
          result.unshift(current);
        }
        return result;
      };
      let source = connection.from;
      while (bindings.has(endpointKey(source))) source = bindings.get(endpointKey(source))!;
      const route = {
        dataId: connection.data,
        from,
        to,
        connectionIndex,
        targetIndexes: targets.map(({ targetIndex }) => targetIndex),
        regionId,
        flowId: connection.flow?.id ?? JSON.stringify([connection.data, source]),
        ...(connection.flow ? { flow: connection.flow } : {}),
        fromChain: chain(from),
        toChains: to.map(chain),
      };
      routes.push(route);
      if (visible.has(regionId)) regionRoutes.set(regionId, [...(regionRoutes.get(regionId) ?? []), route]);
    }
  }
  const register = (endpoint: SceneEndpoint, dataId: string) => {
    const list = channels.get(endpoint.moduleId) ?? [];
    const key = channelKey(endpoint.portId, dataId);
    if (!list.includes(key)) list.push(key);
    channels.set(endpoint.moduleId, list);
    endpoint.branches.forEach(child => register(child, dataId));
  };
  routes.forEach(route => { [...route.fromChain, ...route.toChains.flat()].forEach(endpoint => register(endpoint, route.flowId)); });
  for (const [id, list] of channels) {
    const ports = findModule(model.root, id)?.ports ?? [];
    list.sort((a, b) => ports.findIndex(port => port.id === a.split("\0")[0]) - ports.findIndex(port => port.id === b.split("\0")[0]) || a.localeCompare(b));
  }
  gutter = Math.max(gutter, 32 + Math.max(0, ...[...channels.values()].map(list => list.length)) * 12);
  modules = layoutModules();
  const positionEndpoint = (endpoint: SceneEndpoint, dataId: string) => {
    const box = visible.get(endpoint.moduleId);
    const module = findModule(model.root, endpoint.moduleId);
    const portIndex = Math.max(0, module?.ports?.findIndex(port => port.id === endpoint.portId) ?? 0);
    const output = module?.ports?.[portIndex]?.direction === "out";
    const lane = Math.max(0, channels.get(endpoint.moduleId)?.indexOf(channelKey(endpoint.portId, dataId)) ?? 0);
    if (box) {
      const x = output ? box.x + box.width : box.x;
      endpoint.point = { x, y: box.y + (box.children.length ? 56 : 84) + lane * paint.lanePitch, dockX: x + (output ? 1 : -1) * (18 + lane * 12), internalX: x + (output ? -1 : 1) * (16 + lane * paint.lanePitch), output };
    }
    endpoint.branches.forEach(child => positionEndpoint(child, dataId));
  };
  routes.forEach(route => { [...route.fromChain, ...route.toChains.flat()].forEach(endpoint => positionEndpoint(endpoint, route.flowId)); });
  let laneY = Math.max(180, ...modules.map(item => item.y + item.height + 100));
  const data: SceneDataBand[] = [];
  if (showDataBands) {
    routes.forEach((route, routeIndex) => {
      const item = findData(model.data, route.dataId);
      if (!item) return;
      const points = [route.from, ...route.to].flatMap(endpoint => endpoint.point ? [endpoint.point.dockX] : []);
      const container = visible.get(route.regionId);
      const inset = 28 + (channels.get(route.regionId)?.length ?? 0) * 20;
      const x = container ? container.x + inset : Math.min(...points) + gutter;
      const span = container ? container.width - inset * 2 : Math.max(...points) - x - gutter;
      const bandY = container ? regionBandY.get(route.regionId)! : laneY;
      const band = dataBand(item, findDataParent(model, item.id), x, bandY, Math.max(bandWidth(item), span), `route:${routeIndex}`);
      band.routeIndex = routeIndex;
      route.band = band;
      data.push(band);
      if (container) regionBandY.set(route.regionId, bandY + band.height + 64);
      else laneY += band.height + 64;
    });
    // Unconnected identities remain inspectable, without implying transmission.
    for (const item of model.data) {
      if (routes.some(route => route.dataId === item.id)) continue;
      const band = dataBand(item, undefined, 24, laneY, bandWidth(item), `unconnected:${item.id}`);
      data.push(band);
      laneY += band.height + 32;
    }
  }
  const breadcrumbs: Scene["breadcrumbs"] = [];
  let focus = state.focus;
  while (focus !== undefined) {
    const module = findModule(model.root, focus);
    if (!module) break;
    breadcrumbs.unshift({ id: module.id, name: module.name });
    focus = findModuleParent(model, focus);
  }
  if (state.dataFocus) {
    breadcrumbs.length = 0;
    let dataId: string | undefined = state.dataFocus;
    while (dataId) {
      const item = findData(model.data, dataId);
      if (!item) break;
      breadcrumbs.unshift({ id: dataId, name: item.name, kind: "data" });
      dataId = findDataParent(model, dataId);
    }
    breadcrumbs.unshift({ id: model.root.id, name: model.root.name, kind: "module" });
  }
  if (!breadcrumbs.length) breadcrumbs.push({ id: model.root.id, name: model.root.name });
  const scene: Scene = { modules, data, routes, breadcrumbs, ...(state.selection === undefined ? {} : { selection: state.selection }) };
  if (options.geometry !== false) scene.geometry = routeScene(model, scene);
  return scene;
}

function modelPorts(model: AuthoredModel) {
  const ports = new Map<string, NonNullable<AuthoredModel["root"]["ports"]>[number]>();
  const visit = (module: AuthoredModel["root"]) => {
    for (const port of module.ports ?? []) ports.set(`${module.id}\0${port.id}`, port);
    for (const child of module.children ?? []) visit(child);
  };
  visit(model.root);
  return ports;
}

function modelIndexBindings(model: AuthoredModel) {
  const bindings = new Map<string, Endpoint>();
  const visit = (module: AuthoredModel["root"]) => {
    for (const port of module.ports ?? []) for (const child of port.bind ?? []) bindings.set(`${child[0]}\0${child[1]}`, [module.id, port.id]);
    for (const child of module.children ?? []) visit(child);
  };
  visit(model.root);
  return bindings;
}

function visibleAncestor(model: AuthoredModel, visible: Map<ModuleId, SceneModule>, id: ModuleId): ModuleId | undefined {
  let parent = findModuleParent(model, id);
  while (parent !== undefined && !visible.has(parent)) parent = findModuleParent(model, parent);
  return parent;
}

function sameCollapsedBoundary(
  model: AuthoredModel,
  visible: Map<ModuleId, SceneModule>,
  state: ViewState,
  from: Endpoint,
  to: Endpoint,
): boolean {
  const boundary = (id: ModuleId) => {
    if (!visible.has(id)) return visibleAncestor(model, visible, id);
    const module = findModule(model.root, id);
    return module?.children?.length && !state.expandedModules.has(id) ? id : undefined;
  };
  const fromBoundary = boundary(from[0]);
  return fromBoundary !== undefined && fromBoundary === boundary(to[0]);
}
