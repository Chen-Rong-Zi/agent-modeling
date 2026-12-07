import { MarkerType, type Viewport } from "@xyflow/react";
import type { AuthoredModel, Endpoint, ModelIndex } from "../model.js";
import type {
  Scene,
  SceneEndpoint,
  SceneModule,
  SceneRoute,
  Selection,
} from "../view.js";
import type {
  EdgeVariant,
  FlowEdge,
  HandleSpec,
  ModuleFlowNode,
  ViewerFlowNode,
} from "./types.js";

const accent = "#176d86";
const marker = {
  type: MarkerType.ArrowClosed,
  width: 17,
  height: 17,
  color: accent,
} as const;

export function moduleNodeId(moduleId: string) {
  return `module:${moduleId}`;
}

export function outHandleId(endpoint: SceneEndpoint) {
  return `out:${endpoint.portId ?? endpoint.scopeId}:${endpoint.scopeId}`;
}

export function inHandleId(endpoint: SceneEndpoint) {
  return `in:${endpoint.portId ?? endpoint.scopeId}:${endpoint.scopeId}`;
}

function dataPath(index: ModelIndex, id: string): string {
  const names: string[] = [];
  let current: string | undefined = id;
  while (current !== undefined) {
    const entry = index.dataElements.get(current);
    if (!entry) break;
    names.unshift(entry.element.name);
    current = entry.parentId;
  }
  return names.join(".") || id;
}

function shortLabel(value: string, limit = 18) {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

interface EndpointUse {
  endpoint: SceneEndpoint;
  role: "source" | "target";
}

function collectEndpointUses(routes: SceneRoute[]) {
  const uses = new Map<string, EndpointUse[]>();
  const add = (endpoint: SceneEndpoint, role: "source" | "target") => {
    const list = uses.get(endpoint.moduleId) ?? [];
    list.push({ endpoint, role });
    uses.set(endpoint.moduleId, list);
  };
  for (const route of routes) {
    add(route.from, "source");
    route.to.forEach((endpoint) => add(endpoint, "target"));
  }
  return uses;
}

function handleSpecs(
  module: SceneModule,
  uses: EndpointUse[],
  index: ModelIndex,
): HandleSpec[] {
  const unique = new Map<string, EndpointUse>();
  for (const use of uses) {
    const id = use.role === "source" ? outHandleId(use.endpoint) : inHandleId(use.endpoint);
    if (!unique.has(id)) unique.set(id, use);
  }
  const specs = [...unique.entries()].map(([id, use]) => {
    const pointY = use.endpoint.point?.y;
    const requested = pointY === undefined ? module.y + 56 : pointY - module.y;
    return {
      id,
      role: use.role,
      side: use.role === "source" ? ("right" as const) : ("left" as const),
      top: requested,
      fullLabel: `${dataPath(index, use.endpoint.scopeId)} · ${use.endpoint.original.join("/")}`,
      label: shortLabel(dataPath(index, use.endpoint.scopeId)),
      scopeId: use.endpoint.scopeId,
      ...(use.endpoint.portId === undefined ? {} : { portId: use.endpoint.portId }),
      unresolved: Boolean(use.endpoint.unresolved),
    };
  });
  const ordered = specs.sort((a, b) => a.top - b.top || a.id.localeCompare(b.id));
  const minTop = 46;
  const maxTop = Math.max(minTop, module.height - 12);
  ordered.forEach((spec, index) => {
    const fallback = minTop + index * 14;
    spec.top = Math.max(minTop, Math.min(maxTop, Number.isFinite(spec.top) ? spec.top : fallback));
  });
  return ordered;
}

function moduleNodes(
  modules: SceneModule[],
  parentId: string,
  depth: number,
  selected: Selection | undefined,
  uses: Map<string, EndpointUse[]>,
  index: ModelIndex,
  result: ModuleFlowNode[],
) {
  for (const module of modules) {
    const handles = handleSpecs(module, uses.get(module.id) ?? [], index);
    result.push({
      id: moduleNodeId(module.id),
      type: "module",
      className: "nodrag nopan",
      position: { x: module.x, y: module.y },
      width: module.width,
      height: module.height,
      style: { width: module.width, height: module.height },
      zIndex: 1 + depth,
      draggable: false,
      selectable: false,
      connectable: false,
      focusable: false,
      data: {
        kind: "module",
        module,
        selected: selected?.kind === "module" && selected.id === module.id,
        depth,
        handles,
        unresolved: handles.some((handle) => handle.unresolved),
      },
      ariaLabel: `${module.name} 模块`,
    });
    moduleNodes(
      module.children,
      module.id,
      depth + 1,
      selected,
      uses,
      index,
      result,
    );
  }
}

export function makeNodes(
  scene: Scene,
  index: ModelIndex,
): ViewerFlowNode[] {
  const uses = collectEndpointUses(scene.routes);
  const modules: ModuleFlowNode[] = [];
  moduleNodes(scene.modules, "root", 0, scene.selection, uses, index, modules);
  return modules;
}

function flowEdge(
  id: string,
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string,
  route: SceneRoute,
  endpoint: SceneEndpoint,
  role: "source" | "via" | "target",
  label: string,
  dataLabel: string,
  variant: EdgeVariant,
): FlowEdge {
  return {
    id,
    type: edgeType(variant),
    source,
    sourceHandle,
    target,
    targetHandle,
    markerEnd: marker,
    selectable: false,
    focusable: false,
    interactionWidth: 18,
    className: "flow-edge",
    style: { stroke: accent, strokeWidth: 2.4 },
    label: dataLabel,
    labelShowBg: true,
    labelBgPadding: [4, 2],
    labelBgBorderRadius: 4,
    labelBgStyle: {
      fill: "#ffffff",
      fillOpacity: 0.94,
      stroke: "#b9d6d4",
      strokeWidth: 0.6,
    },
    labelStyle: {
      fill: "#0f5d72",
      fontSize: 12,
      fontWeight: 650,
      letterSpacing: 0.2,
    },
    ariaLabel: label,
    data: {
      kind: "flow",
      routeIndex: -1,
      dataId: route.dataId,
      scopeId: endpoint.scopeId,
      endpoint: endpoint.original,
      role,
      flowId: route.flowId,
      variant,
      labelOffset: 0,
    },
  };
}

function edgeType(variant: EdgeVariant) {
  void variant;
  return "dataFlow";
}

export function makeEdges(
  scene: Scene,
  index: ModelIndex,
  variant: EdgeVariant = "bezier",
): FlowEdge[] {
  const edges: FlowEdge[] = [];
  scene.routes.forEach((route, routeIndex) => {
    const source = moduleNodeId(route.from.moduleId);
    const sourceHandle = outHandleId(route.from);
    const dataLabel = shortLabel(dataPath(index, route.dataId), 16);
    const labelOffsets = [-18, -9, 9, 18, 0, 27, -27, 12, -12, 24];
    route.to.forEach((target, targetIndex) => {
      edges.push({
        ...flowEdge(
          `flow:${routeIndex}:direct:${targetIndex}`,
          source,
          sourceHandle,
          moduleNodeId(target.moduleId),
          inHandleId(target),
          route,
          target,
          "target",
          `${dataPath(index, route.dataId)}：${route.from.moduleId} → ${target.moduleId}`,
          dataLabel,
          variant,
        ),
        data: {
          kind: "flow",
          routeIndex,
          dataId: route.dataId,
          scopeId: target.scopeId,
          endpoint: target.original,
          role: "target",
          flowId: route.flowId,
          variant,
          labelOffset:
            labelOffsets[(routeIndex + targetIndex * 3) % labelOffsets.length]!,
        },
      });
    });
  });
  return edges;
}

export function viewportForBox(
  box: string,
  width: number,
  height: number,
): Viewport | undefined {
  const [x, y, boxWidth, boxHeight] = box.split(" ").map(Number);
  if (
    ![x, y, boxWidth, boxHeight].every(Number.isFinite) ||
    boxWidth <= 0 ||
    boxHeight <= 0
  ) {
    return undefined;
  }
  const zoom = Math.min(width / boxWidth, height / boxHeight);
  return {
    x: width / 2 - (x + boxWidth / 2) * zoom,
    y: height / 2 - (y + boxHeight / 2) * zoom,
    zoom,
  };
}

export function selectionForEdge(
  edge: FlowEdge,
  model: AuthoredModel,
): Selection | undefined {
  if (!edge.data) return undefined;
  const id = edge.data.scopeId || edge.data.dataId;
  if (!model.data.some((item) => containsData(item, id))) return undefined;
  return {
    kind: "data",
    id,
    endpoint: edge.data.endpoint as Endpoint,
  };
}

function containsData(
  item: AuthoredModel["data"][number],
  id: string,
): boolean {
  return (
    item.id === id ||
    (item.components ?? []).some((child) => containsData(child, id))
  );
}
