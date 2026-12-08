import { MarkerType, type Viewport } from "@xyflow/react";
import type { AuthoredModel, Endpoint, ModelIndex } from "../model.js";
import { flowEdgeKey, type QueryHighlight } from "../query.js";
import type { RoutePoint } from "./edge-routing.js";
import type {
  Scene,
  SceneEndpoint,
  SceneModule,
  SceneRoute,
  Selection,
} from "../view.js";
import type {
  BoundaryPort,
  EdgeVariant,
  FlowEdge,
  HandleSide,
  HandleSpec,
  ModuleFlowNode,
  RouteSegmentKind,
  ViewerFlowNode,
} from "./types.js";

const accent = "#176d86";
const flowPalette = {
  "external-input": { color: "#b45309", dash: undefined },
  "internal-transfer": { color: "#176d86", dash: undefined },
  "external-output": { color: "#1f7a4d", dash: undefined },
  "side-effect": { color: "#7c3aed", dash: "5 4" },
} as const;

function flowColor(kind: string | undefined) {
  return kind && kind in flowPalette
    ? flowPalette[kind as keyof typeof flowPalette].color
    : accent;
}

function flowDash(kind: string | undefined) {
  return kind && kind in flowPalette
    ? flowPalette[kind as keyof typeof flowPalette].dash
    : undefined;
}

function markerFor(color: string) {
  return {
    type: MarkerType.ArrowClosed,
    width: 17,
    height: 17,
    color,
  } as const;
}

export function moduleNodeId(moduleId: string) {
  return `module:${moduleId}`;
}

export function outHandleId(
  endpoint: SceneEndpoint,
  side: HandleSide = "right",
) {
  return `out:${side}:${endpoint.portId ?? endpoint.scopeId}:${endpoint.scopeId}`;
}

export function inHandleId(
  endpoint: SceneEndpoint,
  side: HandleSide = "left",
) {
  return `in:${side}:${endpoint.portId ?? endpoint.scopeId}:${endpoint.scopeId}`;
}

export interface ModuleRect {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  baseX?: number;
  baseY?: number;
}

export type NodeOffsets = Readonly<Record<string, { x: number; y: number }>>;
const emptyOffsets: NodeOffsets = Object.freeze({});

const scenePositionsCache = new WeakMap<
  Scene,
  WeakMap<NodeOffsets, Map<string, { x: number; y: number }>>
>();
const routeLayoutCache = new WeakMap<
  Scene,
  WeakMap<ModelIndex, WeakMap<NodeOffsets, RouteLayout>>
>();

export interface RouteSegment {
  id: string;
  routeIndex: number;
  kind: RouteSegmentKind;
  source: SceneEndpoint;
  target: SceneEndpoint;
}

export interface EndpointSides {
  source: HandleSide;
  target: HandleSide;
}

export interface SegmentBoundary {
  sourceSide?: HandleSide;
  targetSide?: HandleSide;
  sourceBoundary?: BoundaryPort;
  targetBoundary?: BoundaryPort;
}

export interface RouteLayout {
  rects: Map<string, ModuleRect>;
  segments: RouteSegment[];
  sides: Map<string, EndpointSides>;
  boundaries: Map<string, SegmentBoundary>;
  uses: Map<string, EndpointUse[]>;
  handles: Map<string, HandleSpec[]>;
}

const handleOffset = 11;
const sideNormals: Record<HandleSide, { x: number; y: number }> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

export function edgeHandleSides(
  source: ModuleRect,
  target: ModuleRect,
  sourceEndpoint?: SceneEndpoint,
  targetEndpoint?: SceneEndpoint,
  modules?: Iterable<ModuleRect>,
): { source: HandleSide; target: HandleSide } {
  const overlapX =
    Math.min(source.x + source.width, target.x + target.width) -
    Math.max(source.x, target.x);
  const overlapY =
    Math.min(source.y + source.height, target.y + target.height) -
    Math.max(source.y, target.y);
  const sameColumn =
    overlapX > Math.min(source.width, target.width) * 0.25;
  const sameRow = overlapY > Math.min(source.height, target.height) * 0.25;
  const dx =
    target.x + target.width / 2 - (source.x + source.width / 2);
  const dy =
    target.y + target.height / 2 - (source.y + source.height / 2);
  const verticalThreshold = Math.max(
    18,
    Math.min(source.height, target.height) * 0.35,
  );
  let sides: { source: HandleSide; target: HandleSide };
  if (
    sameColumn &&
    Math.abs(dy) > verticalThreshold &&
    (!sameRow || Math.abs(dy) >= Math.abs(dx) * 0.8)
  ) {
    sides = dy >= 0
      ? { source: "bottom", target: "top" }
      : { source: "top", target: "bottom" };
  } else {
    sides = dx >= 0
      ? { source: "right", target: "left" }
      : { source: "left", target: "right" };
  }
  if (modules) {
    const rects = [...modules];
    const sourceBlocked = endpointBlocked(
      source,
      sourceEndpoint,
      sides.source,
      rects,
    );
    const targetBlocked = endpointBlocked(
      target,
      targetEndpoint,
      sides.target,
      rects,
    );
    if (sourceBlocked) sides.source = oppositeSide(sides.source);
    if (targetBlocked) sides.target = oppositeSide(sides.target);
  }
  return sides;
}

function oppositeSide(side: HandleSide): HandleSide {
  return side === "top"
    ? "bottom"
    : side === "bottom"
      ? "top"
      : side === "left"
        ? "right"
        : "left";
}

function endpointHandlePoint(
  rect: ModuleRect,
  endpoint: SceneEndpoint | undefined,
  side: HandleSide,
) {
  const x = Math.max(
    24,
    Math.min(
      rect.width - 24,
      endpoint?.point?.x === undefined || rect.baseX === undefined
        ? (endpoint?.point?.x ?? rect.width / 2)
        : endpoint.point.x - rect.baseX,
    ),
  );
  const y = Math.max(
    46,
    Math.min(
      rect.height - 24,
      endpoint?.point?.y === undefined || rect.baseY === undefined
        ? (endpoint?.point?.y ?? 56)
        : endpoint.point.y - rect.baseY,
    ),
  );
  if (side === "left") return { x: rect.x, y: rect.y + y };
  if (side === "right") return { x: rect.x + rect.width, y: rect.y + y };
  if (side === "top") return { x: rect.x + x, y: rect.y };
  return { x: rect.x + x, y: rect.y + rect.height };
}

function endpointBlocked(
  rect: ModuleRect,
  endpoint: SceneEndpoint | undefined,
  side: HandleSide,
  rects: ModuleRect[],
) {
  const point = endpointHandlePoint(rect, endpoint, side);
  const normal =
    side === "left"
      ? { x: -1, y: 0 }
      : side === "right"
        ? { x: 1, y: 0 }
        : side === "top"
          ? { x: 0, y: -1 }
          : { x: 0, y: 1 };
  return rects.some(
    (other) =>
      other.id !== rect.id &&
      !containsRect(other, rect) &&
      [0, 4, 8, 12, 16, 20].some((distance) => {
        const x = point.x + normal.x * distance;
        const y = point.y + normal.y * distance;
        return (
          x > other.x + 2 &&
          x < other.x + other.width - 2 &&
          y > other.y + 2 &&
          y < other.y + other.height - 2
        );
      }),
  );
}

function sceneRects(
  scene: Scene,
  offsets: NodeOffsets,
  applyOffsets = true,
): Map<string, ModuleRect> {
  const result = new Map<string, ModuleRect>();
  const visit = (
    modules: SceneModule[],
    inherited: { x: number; y: number },
  ) => {
    for (const module of modules) {
      const local = applyOffsets
        ? offsetFor(offsets, module.id)
        : { x: 0, y: 0 };
      const offset = {
        x: inherited.x + local.x,
        y: inherited.y + local.y,
      };
      result.set(module.id, {
        id: module.id,
        x: module.x + offset.x,
        y: module.y + offset.y,
        width: module.width,
        height: module.height,
        baseX: module.x,
        baseY: module.y,
      });
      visit(module.children, offset);
    }
  };
  visit(scene.modules, { x: 0, y: 0 });
  return result;
}

function offsetFor(
  offsets: NodeOffsets,
  moduleId: string,
): { x: number; y: number } {
  return offsets[moduleNodeId(moduleId)] ?? { x: 0, y: 0 };
}

export function sceneModulePositions(
  scene: Scene,
  offsets: NodeOffsets = emptyOffsets,
): Map<string, { x: number; y: number }> {
  let byOffsets = scenePositionsCache.get(scene);
  if (!byOffsets) {
    byOffsets = new WeakMap();
    scenePositionsCache.set(scene, byOffsets);
  }
  const cached = byOffsets.get(offsets);
  if (cached) return cached;
  const result = new Map<string, { x: number; y: number }>();
  const visit = (
    modules: SceneModule[],
    inherited: { x: number; y: number },
  ) => {
    for (const module of modules) {
      const local = offsetFor(offsets, module.id);
      const offset = {
        x: inherited.x + local.x,
        y: inherited.y + local.y,
      };
      result.set(module.id, {
        x: module.x + offset.x,
        y: module.y + offset.y,
      });
      visit(module.children, offset);
    }
  };
  visit(scene.modules, { x: 0, y: 0 });
  byOffsets.set(offsets, result);
  return result;
}

export function descendantModuleIds(
  scene: Scene,
  moduleId: string,
): string[] {
  const result: string[] = [];
  const visit = (module: SceneModule, inside: boolean) => {
    const found = inside || module.id === moduleId;
    if (found) result.push(module.id);
    for (const child of module.children) visit(child, found);
  };
  for (const module of scene.modules) visit(module, false);
  return result;
}

export function moveModuleSubtree(
  scene: Scene,
  offsets: NodeOffsets,
  moduleId: string,
  nextPosition: { x: number; y: number },
  positions = sceneModulePositions(scene, offsets),
): NodeOffsets {
  const current = positions.get(moduleId);
  if (!current) return offsets;
  const dx = nextPosition.x - current.x;
  const dy = nextPosition.y - current.y;
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return offsets;
  const next: Record<string, { x: number; y: number }> = { ...offsets };
  const currentOffset = offsetFor(offsets, moduleId);
  next[moduleNodeId(moduleId)] = {
    x: currentOffset.x + dx,
    y: currentOffset.y + dy,
  };
  return next;
}

function dataPath(index: ModelIndex, id: string): string {
  const names: string[] = [];
  let current: string | undefined = id;
  while (current !== undefined) {
    const entry = index.dataElements.get(current);
    if (!entry) break;
    if (entry.element.name.trim()) names.unshift(entry.element.name);
    current = entry.parentId;
  }
  return names.join(".");
}

function shortLabel(value: string, limit = 18) {
  if (!value) return "";
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

interface EndpointUse {
  endpoint: SceneEndpoint;
  role: "source" | "target";
  side: HandleSide;
  boundary?: BoundaryPort;
}

function collectEndpointUses(
  segments: RouteSegment[],
  sides: Map<string, EndpointSides>,
  boundaries: Map<string, SegmentBoundary> = new Map(),
) {
  const uses = new Map<string, EndpointUse[]>();
  const add = (
    endpoint: SceneEndpoint,
    role: "source" | "target",
    side: HandleSide,
    boundary?: BoundaryPort,
  ) => {
    const list = uses.get(endpoint.moduleId) ?? [];
    list.push({ endpoint, role, side, ...(boundary ? { boundary } : {}) });
    uses.set(endpoint.moduleId, list);
  };
  for (const segment of segments) {
    const pair = sides.get(segment.id);
    if (!pair) continue;
    const boundary = boundaries.get(segment.id);
    add(
      segment.source,
      "source",
      boundary?.sourceBoundary?.side ?? boundary?.sourceSide ?? pair.source,
      boundary?.sourceBoundary,
    );
    add(
      segment.target,
      "target",
      boundary?.targetBoundary?.side ?? boundary?.targetSide ?? pair.target,
      boundary?.targetBoundary,
    );
  }
  return uses;
}

function handleSpecs(
  module: SceneModule,
  rect: ModuleRect,
  uses: EndpointUse[],
  index?: ModelIndex,
): HandleSpec[] {
  const unique = new Map<string, EndpointUse>();
  for (const use of uses) {
    const id =
      use.role === "source"
        ? outHandleId(use.endpoint, use.side)
        : inHandleId(use.endpoint, use.side);
    if (!unique.has(id)) unique.set(id, use);
  }
  const specs = [...unique.entries()].map(([id, use]) => {
    const pointY = use.endpoint.point?.y;
    const pointX = use.endpoint.point?.x;
    const top =
      use.boundary?.y ?? (pointY === undefined ? 56 : pointY - module.y);
    const left =
      use.boundary?.x ??
      (pointX === undefined ? module.width / 2 : pointX - module.x);
    const fullLabel = index
      ? `${dataPath(index, use.endpoint.scopeId)} · ${use.endpoint.original.join("/")}`
      : use.endpoint.original.join("/");
    return {
      id,
      role: use.role,
      side: use.side,
      top,
      left,
      fullLabel,
      label: index
        ? shortLabel(dataPath(index, use.endpoint.scopeId))
        : fullLabel,
      scopeId: use.endpoint.scopeId,
      ...(use.endpoint.portId === undefined
        ? {}
        : { portId: use.endpoint.portId }),
      unresolved: Boolean(use.endpoint.unresolved),
      ...(use.boundary ? { boundary: use.boundary } : {}),
    };
  });
  const groups = new Map<string, HandleSpec[]>();
  for (const spec of specs) {
    const key = `${spec.role}:${spec.side}`;
    groups.set(key, [...(groups.get(key) ?? []), spec]);
  }
  for (const [key, group] of groups) {
    group.sort((a, b) => {
      const aValue =
        key.endsWith(":top") || key.endsWith(":bottom") ? a.left : a.top;
      const bValue =
        key.endsWith(":top") || key.endsWith(":bottom") ? b.left : b.top;
      return aValue - bValue || a.id.localeCompare(b.id);
    });
    const horizontal = key.endsWith(":top") || key.endsWith(":bottom");
    const extent = horizontal ? module.width : module.height;
    const min = horizontal ? 24 : 46;
    const max = Math.max(min, extent - 24);
    const spacing = horizontal ? 30 : 16;
    group.forEach((spec, index) => {
      const fallback = min + index * spacing;
      const value = horizontal ? spec.left : spec.top;
      const clamped = Math.max(
        min,
        Math.min(max, Number.isFinite(value) ? value : fallback),
      );
      if (horizontal) spec.left = clamped;
      else spec.top = clamped;
    });
    for (let index = 1; index < group.length; index++) {
      const previous = horizontal ? group[index - 1]!.left : group[index - 1]!.top;
      const current = horizontal ? group[index]!.left : group[index]!.top;
      const next = Math.max(current, previous + spacing);
      if (horizontal) group[index]!.left = Math.min(max, next);
      else group[index]!.top = Math.min(max, next);
    }
    for (let index = group.length - 2; index >= 0; index--) {
      const next = horizontal ? group[index + 1]!.left : group[index + 1]!.top;
      const current = horizontal ? group[index]!.left : group[index]!.top;
      const previous = Math.min(current, next - spacing);
      if (horizontal) group[index]!.left = Math.max(min, previous);
      else group[index]!.top = Math.max(min, previous);
    }
  }
  // A boundary anchor is the shared, stable connection point between the
  // internal binding segment and the external trunk segment. Spacing must not
  // move it away from the corner/edge it was derived from.
  for (const spec of specs) {
    if (!spec.boundary) continue;
    spec.left = spec.boundary.x;
    spec.top = spec.boundary.y;
  }
  void rect;
  return specs.sort(
    (a, b) =>
      a.side.localeCompare(b.side) ||
      a.top - b.top ||
      a.left - b.left ||
      a.id.localeCompare(b.id),
  );
}

function moduleNodes(
  modules: SceneModule[],
  parentId: string,
  depth: number,
  selected: Selection | undefined,
  handles: Map<string, HandleSpec[]>,
  index: ModelIndex,
  offsets: NodeOffsets,
  highlight: QueryHighlight | undefined,
  result: ModuleFlowNode[],
) {
  return visitModules(
    modules,
    parentId,
    depth,
    selected,
    handles,
    index,
    offsets,
    highlight,
    result,
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  );
}

function visitModules(
  modules: SceneModule[],
  parentId: string,
  depth: number,
  selected: Selection | undefined,
  handles: Map<string, HandleSpec[]>,
  index: ModelIndex,
  offsets: NodeOffsets,
  highlight: QueryHighlight | undefined,
  result: ModuleFlowNode[],
  inherited: { x: number; y: number },
  parentPosition: { x: number; y: number },
) {
  for (const module of modules) {
    const moduleHandles = handles.get(module.id) ?? [];
    const local = offsetFor(offsets, module.id);
    const offset = {
      x: inherited.x + local.x,
      y: inherited.y + local.y,
    };
    const flowPosition = {
      x: module.x + offset.x,
      y: module.y + offset.y,
    };
    const position =
      parentId === "root"
        ? flowPosition
        : {
            x: flowPosition.x - parentPosition.x,
            y: flowPosition.y - parentPosition.y,
          };
    result.push({
      id: moduleNodeId(module.id),
      type: "module",
      ...(parentId === "root"
        ? {}
        : {
            parentId: moduleNodeId(parentId),
          }),
      className: "module-flow-node",
      position,
      width: module.width,
      height: module.height,
      style: { width: module.width, height: module.height },
      zIndex: 1 + depth,
      draggable: true,
      selectable: false,
      connectable: false,
      focusable: false,
      data: {
        kind: "module",
        module,
        parentId,
        selected: selected?.kind === "module" && selected.id === module.id,
        highlighted: highlight?.moduleIds.has(module.id) ?? false,
        depth,
        handles: moduleHandles,
        unresolved: moduleHandles.some((handle) => handle.unresolved),
      },
      ariaLabel: `${module.name} 模块`,
    });
    visitModules(
      module.children,
      module.id,
      depth + 1,
      selected,
      handles,
      index,
      offsets,
      highlight,
      result,
      offset,
      flowPosition,
    );
  }
}

export function makeNodes(
  scene: Scene,
  index: ModelIndex,
  offsets: NodeOffsets = emptyOffsets,
  highlight?: QueryHighlight,
): ViewerFlowNode[] {
  const layout = cachedRouteLayout(scene, index, offsets);
  const modules: ModuleFlowNode[] = [];
  moduleNodes(
    scene.modules,
    "root",
    0,
    scene.selection,
    layout.handles,
    index,
    offsets,
    highlight,
    modules,
  );
  return modules;
}

function collectEndpointModules(endpoint: SceneEndpoint, result: Set<string>) {
  result.add(endpoint.moduleId);
  result.add(endpoint.original[0]);
  endpoint.branches.forEach((child) => collectEndpointModules(child, result));
}

function routeModules(route: SceneRoute): Set<string> {
  const result = new Set<string>();
  result.add(route.regionId);
  [...route.fromChain, ...route.toChains.flat()].forEach((endpoint) =>
    collectEndpointModules(endpoint, result),
  );
  collectEndpointModules(route.from, result);
  route.to.forEach((endpoint) => collectEndpointModules(endpoint, result));
  return result;
}

function addRouteSegment(
  segments: RouteSegment[],
  seen: Set<string>,
  routeIndex: number,
  kind: RouteSegmentKind,
  source: SceneEndpoint,
  target: SceneEndpoint,
) {
  if (source.moduleId === target.moduleId) return;
  const sourceKey = `${source.moduleId}\0${source.portId ?? ""}\0${source.scopeId}\0${source.original.join("/")}`;
  const targetKey = `${target.moduleId}\0${target.portId ?? ""}\0${target.scopeId}\0${target.original.join("/")}`;
  const key = `${routeIndex}\0${kind}\0${sourceKey}\0${targetKey}`;
  if (seen.has(key)) return;
  seen.add(key);
  segments.push({
    id: `flow:${routeIndex}:${kind}:${segments.length}`,
    routeIndex,
    kind,
    source,
    target,
  });
}

function addBranchSegments(
  segments: RouteSegment[],
  seen: Set<string>,
  routeIndex: number,
  endpoint: SceneEndpoint,
  side: "source" | "target",
) {
  for (const child of endpoint.branches) {
    if (side === "source") {
      addRouteSegment(
        segments,
        seen,
        routeIndex,
        "source-binding",
        child,
        endpoint,
      );
    } else {
      addRouteSegment(
        segments,
        seen,
        routeIndex,
        "target-binding",
        endpoint,
        child,
      );
    }
    addBranchSegments(segments, seen, routeIndex, child, side);
  }
}

export function routeSegments(routes: readonly SceneRoute[]): RouteSegment[] {
  const segments: RouteSegment[] = [];
  const seen = new Set<string>();
  routes.forEach((route, routeIndex) => {
    const sourceTop = route.fromChain[0] ?? route.from;
    for (const [targetIndex, chain] of route.toChains.entries()) {
      const target = route.to[targetIndex];
      if (!target) continue;
      const targetTop = chain[0] ?? target;
      addRouteSegment(
        segments,
        seen,
        routeIndex,
        "trunk",
        sourceTop,
        targetTop,
      );
      for (let index = 1; index < chain.length; index++) {
        addRouteSegment(
          segments,
          seen,
          routeIndex,
          "target-binding",
          chain[index - 1]!,
          chain[index]!,
        );
      }
    }
    for (let index = 1; index < route.fromChain.length; index++) {
      addRouteSegment(
        segments,
        seen,
        routeIndex,
        "source-binding",
        route.fromChain[index]!,
        route.fromChain[index - 1]!,
      );
    }
    addBranchSegments(segments, seen, routeIndex, route.from, "source");
    for (const target of route.to) {
      addBranchSegments(segments, seen, routeIndex, target, "target");
    }
  });
  return segments;
}

function layoutHandles(
  scene: Scene,
  rects: Map<string, ModuleRect>,
  uses: Map<string, EndpointUse[]>,
  index?: ModelIndex,
) {
  const result = new Map<string, HandleSpec[]>();
  const visit = (modules: SceneModule[]) => {
    for (const module of modules) {
      const rect = rects.get(module.id);
      if (rect) {
        result.set(
          module.id,
          handleSpecs(module, rect, uses.get(module.id) ?? [], index),
        );
      }
      visit(module.children);
    }
  };
  visit(scene.modules);
  return result;
}

function handleAnchor(rect: ModuleRect, spec: HandleSpec): RoutePoint {
  if (spec.boundary) {
    return {
      x: rect.x + spec.boundary.x,
      y: rect.y + spec.boundary.y,
    };
  }
  const normal = sideNormals[spec.side];
  const x =
    spec.side === "left"
      ? rect.x
      : spec.side === "right"
        ? rect.x + rect.width
        : rect.x + spec.left;
  const y =
    spec.side === "top"
      ? rect.y
      : spec.side === "bottom"
        ? rect.y + rect.height
        : rect.y + spec.top;
  return {
    x: x + normal.x * handleOffset,
    y: y + normal.y * handleOffset,
  };
}

export function renderedHandleAnchor(
  rect: ModuleRect,
  spec: HandleSpec,
): RoutePoint {
  if (spec.boundary) {
    return {
      x: rect.x + spec.boundary.x,
      y: rect.y + spec.boundary.y,
    };
  }
  return {
    x:
      spec.side === "left"
        ? rect.x
        : spec.side === "right"
          ? rect.x + rect.width
          : rect.x + spec.left,
    y:
      spec.side === "top"
        ? rect.y
        : spec.side === "bottom"
          ? rect.y + rect.height
          : rect.y + spec.top,
  };
}

function anchorInside(point: RoutePoint, rect: ModuleRect, margin = 0.5) {
  return (
    point.x > rect.x - margin &&
    point.x < rect.x + rect.width + margin &&
    point.y > rect.y - margin &&
    point.y < rect.y + rect.height + margin
  );
}

function anchorBlocked(
  point: RoutePoint,
  own: ModuleRect,
  rects: Map<string, ModuleRect>,
) {
  for (const rect of rects.values()) {
    if (rect.id === own.id || containsRect(rect, own)) continue;
    // A handle that sits on (or within one handle radius of) a sibling must
    // move to another side before routing, otherwise the path starts inside
    // the sibling and no detour can be constructed.
    if (anchorInside(point, rect, 6)) return true;
  }
  return false;
}

function portKey(endpoint: SceneEndpoint): string {
  return `${endpoint.moduleId}\0${endpoint.portId ?? endpoint.scopeId}\0${endpoint.scopeId}`;
}

interface PortUsage {
  segment: RouteSegment;
  role: "source" | "target";
  side: HandleSide;
  kind: RouteSegmentKind;
  moduleId: string;
}

function computeBoundaryPorts(
  segments: RouteSegment[],
  sides: Map<string, EndpointSides>,
  rects: Map<string, ModuleRect>,
): Map<string, SegmentBoundary> {
  const usages = new Map<string, PortUsage[]>();
  const add = (key: string, usage: PortUsage) => {
    const list = usages.get(key) ?? [];
    list.push(usage);
    usages.set(key, list);
  };
  for (const segment of segments) {
    const pair = sides.get(segment.id);
    if (!pair) continue;
    add(portKey(segment.source), {
      segment,
      role: "source",
      side: pair.source,
      kind: segment.kind,
      moduleId: segment.source.moduleId,
    });
    add(portKey(segment.target), {
      segment,
      role: "target",
      side: pair.target,
      kind: segment.kind,
      moduleId: segment.target.moduleId,
    });
  }
  const result = new Map<string, SegmentBoundary>();
  for (const segment of segments) {
    if (!sides.has(segment.id)) continue;
    result.set(segment.id, {});
  }
  const horizontal = (side: HandleSide) =>
    side === "left" || side === "right";
  for (const [key, list] of usages) {
    const trunk = list.find((usage) => usage.kind === "trunk");
    const binding = list.find(
      (usage) =>
        usage.kind === "source-binding" || usage.kind === "target-binding",
    );
    if (!trunk || !binding) continue;
    const rect = rects.get(trunk.moduleId);
    if (!rect) continue;
    const externalSide = trunk.side;
    const internalSide = binding.side;
    if (externalSide === internalSide) continue;
    const entry = result.get(binding.segment.id)!;
    if (horizontal(externalSide) === horizontal(internalSide)) {
      // Opposite sides: the data passes through the container. Both segments
      // use the external side so the boundary anchor is a single point.
      const point =
        (binding.role === "source"
          ? binding.segment.source
          : binding.segment.target
        ).point;
      const alongX = Math.max(
        24,
        Math.min(
          rect.width - 24,
          (point?.x ?? rect.x + rect.width / 2) - rect.x,
        ),
      );
      const alongY = Math.max(
        46,
        Math.min(
          rect.height - 24,
          (point?.y ?? rect.y + rect.height / 2) - rect.y,
        ),
      );
      const anchor: BoundaryPort = {
        id: key,
        side: externalSide,
        x: horizontal(externalSide) ? (externalSide === "left" ? 0 : rect.width) : alongX,
        y: horizontal(externalSide) ? alongY : externalSide === "top" ? 0 : rect.height,
      };
      if (binding.role === "source") {
        entry.sourceSide = externalSide;
        entry.sourceBoundary = anchor;
      } else {
        entry.targetSide = externalSide;
        entry.targetBoundary = anchor;
      }
      const trunkEntry = result.get(trunk.segment.id)!;
      if (trunk.role === "source") trunkEntry.sourceBoundary = anchor;
      else trunkEntry.targetBoundary = anchor;
      continue;
    }
    // Adjacent sides: both segments meet at the container corner. The corner
    // is the intersection of the horizontal and vertical sides.
    const horizontalSide = horizontal(externalSide)
      ? externalSide
      : internalSide;
    const verticalSide = horizontal(externalSide) ? internalSide : externalSide;
    const x = horizontalSide === "left" ? 0 : rect.width;
    const y = verticalSide === "top" ? 0 : rect.height;
    const trunkBoundary: BoundaryPort = {
      id: key,
      side: externalSide,
      x,
      y,
    };
    const bindingBoundary: BoundaryPort = {
      id: key,
      side: internalSide,
      x,
      y,
    };
    const trunkEntry = result.get(trunk.segment.id)!;
    if (trunk.role === "source") trunkEntry.sourceBoundary = trunkBoundary;
    else trunkEntry.targetBoundary = trunkBoundary;
    if (binding.role === "source") entry.sourceBoundary = bindingBoundary;
    else entry.targetBoundary = bindingBoundary;
  }
  return result;
}

function computeRouteLayout(
  scene: Scene,
  index: ModelIndex | undefined,
  offsets: NodeOffsets,
): RouteLayout {
  const rects = sceneRects(scene, offsets);
  const baseRects = sceneRects(scene, offsets, false);
  const segments = routeSegments(scene.routes);
  const sides = new Map<string, EndpointSides>();
  const baseSides = new Map<string, EndpointSides>();
  for (const segment of segments) {
    const source = rects.get(segment.source.moduleId);
    const target = rects.get(segment.target.moduleId);
    sides.set(
      segment.id,
      source && target
        ? edgeHandleSides(source, target, segment.source, segment.target)
        : { source: "right", target: "left" },
    );
    const baseSource = baseRects.get(segment.source.moduleId);
    const baseTarget = baseRects.get(segment.target.moduleId);
    baseSides.set(
      segment.id,
      baseSource && baseTarget
        ? edgeHandleSides(
            baseSource,
            baseTarget,
            segment.source,
            segment.target,
          )
        : { source: "right", target: "left" },
    );
  }
  const stableBoundaries = computeBoundaryPorts(
    segments,
    baseSides,
    baseRects,
  );
  let best:
    | {
        sides: Map<string, EndpointSides>;
        boundaries: Map<string, SegmentBoundary>;
        uses: Map<string, EndpointUse[]>;
        handles: Map<string, HandleSpec[]>;
        blocked: number;
      }
    | undefined;
  const seen = new Set<string>();
  for (let pass = 0; pass < 6; pass++) {
    const boundaries = stableBoundaries;
    const uses = collectEndpointUses(segments, sides, boundaries);
    const handles = layoutHandles(scene, rects, uses, index);
    const flips: { segment: RouteSegment; source: boolean; target: boolean }[] =
      [];
    let blocked = 0;
    for (const segment of segments) {
      const pair = sides.get(segment.id);
      const sourceRect = rects.get(segment.source.moduleId);
      const targetRect = rects.get(segment.target.moduleId);
      if (!pair || !sourceRect || !targetRect) continue;
      const boundary = boundaries.get(segment.id);
      const sourceSide =
        boundary?.sourceBoundary?.side ?? boundary?.sourceSide ?? pair.source;
      const targetSide =
        boundary?.targetBoundary?.side ?? boundary?.targetSide ?? pair.target;
      const sourceSpec = handles
        .get(segment.source.moduleId)
        ?.find((spec) => spec.id === outHandleId(segment.source, sourceSide));
      const targetSpec = handles
        .get(segment.target.moduleId)
        ?.find((spec) => spec.id === inHandleId(segment.target, targetSide));
      const sourceBlocked = Boolean(
        sourceSpec &&
          anchorBlocked(handleAnchor(sourceRect, sourceSpec), sourceRect, rects),
      );
      const targetBlocked = Boolean(
        targetSpec &&
          anchorBlocked(handleAnchor(targetRect, targetSpec), targetRect, rects),
      );
      if (sourceBlocked) blocked++;
      if (targetBlocked) blocked++;
      if (sourceBlocked || targetBlocked) {
        const canFlipSource = !boundary?.sourceBoundary;
        const canFlipTarget = !boundary?.targetBoundary;
        if (
          (sourceBlocked && canFlipSource) ||
          (targetBlocked && canFlipTarget)
        ) {
          flips.push({
            segment,
            source: sourceBlocked && canFlipSource,
            target: targetBlocked && canFlipTarget,
          });
        }
      }
    }
    if (
      !best ||
      blocked < best.blocked ||
      (blocked === best.blocked && pass === 0)
    ) {
      best = {
        sides: new Map(
          [...sides].map(([id, pair]) => [id, { ...pair }]),
        ),
        boundaries,
        uses,
        handles,
        blocked,
      };
    }
    if (blocked === 0) break;
    const state = segments
      .map((segment) => {
        const pair = sides.get(segment.id)!;
        return `${segment.id}:${pair.source}/${pair.target}`;
      })
      .join("|");
    if (seen.has(state)) break;
    seen.add(state);
    let changed = false;
    for (const flip of flips) {
      const pair = sides.get(flip.segment.id)!;
      const next = {
        source: flip.source ? oppositeSide(pair.source) : pair.source,
        target: flip.target ? oppositeSide(pair.target) : pair.target,
      };
      if (next.source !== pair.source || next.target !== pair.target) {
        sides.set(flip.segment.id, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  if (best) {
    return {
      rects,
      segments,
      sides: best.sides,
      boundaries: best.boundaries,
      uses: best.uses,
      handles: best.handles,
    };
  }
  const boundaries = stableBoundaries;
  const uses = collectEndpointUses(segments, sides, boundaries);
  return {
    rects,
    segments,
    sides,
    boundaries,
    uses,
    handles: layoutHandles(scene, rects, uses, index),
  };
}

export function routeHandleLayout(scene: Scene): RouteLayout {
  return computeRouteLayout(scene, undefined, emptyOffsets);
}

function cachedRouteLayout(
  scene: Scene,
  index: ModelIndex,
  offsets: NodeOffsets,
): RouteLayout {
  let byIndex = routeLayoutCache.get(scene);
  if (!byIndex) {
    byIndex = new WeakMap();
    routeLayoutCache.set(scene, byIndex);
  }
  let byOffsets = byIndex.get(index);
  if (!byOffsets) {
    byOffsets = new WeakMap();
    byIndex.set(index, byOffsets);
  }
  const cached = byOffsets.get(offsets);
  if (cached) return cached;
  const layout = computeRouteLayout(scene, index, offsets);
  byOffsets.set(offsets, layout);
  return layout;
}

function containsRect(outer: ModuleRect, inner: ModuleRect) {
  return (
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1
  );
}

function obstaclesForEdge(
  rects: Map<string, ModuleRect>,
  sourceId: string,
  targetId: string,
  ancestorIds: Set<string>,
) {
  const source = rects.get(sourceId);
  const target = rects.get(targetId);
  return [...rects.values()]
    .filter(
      (rect) =>
        rect.id !== sourceId &&
        rect.id !== targetId &&
        !ancestorIds.has(rect.id),
    )
    .filter(
      (rect) =>
        !(source && containsRect(rect, source)) &&
        !(target && containsRect(rect, target)),
    )
    .map((rect) => ({
      id: rect.id,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    }));
}

function flowEdge(
  id: string,
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string,
  route: SceneRoute,
  routeIndex: number,
  sourceEndpoint: SceneEndpoint,
  targetEndpoint: SceneEndpoint,
  segmentKind: RouteSegmentKind,
  role: "source" | "via" | "target",
  ariaLabel: string,
  dataLabel: string | undefined,
  variant: EdgeVariant,
  highlighted: boolean,
  dimmed: boolean,
  queryHighlighted: boolean,
  connectionIndex: number,
  targetIndex: number,
  labelOffset: { x: number; y: number },
  sourceSide: HandleSide,
  targetSide: HandleSide,
  sourceBoundary: BoundaryPort | undefined,
  targetBoundary: BoundaryPort | undefined,
  obstacles: { x: number; y: number; width: number; height: number }[],
  sourceRect: { x: number; y: number; width: number; height: number },
  targetRect: { x: number; y: number; width: number; height: number },
): FlowEdge {
  const flow = route.flow;
  const stroke = flowColor(flow?.kind);
  const dash = flowDash(flow?.kind);
  const flowKindLabel =
    flow?.kind === "external-input"
      ? "外部触发输入"
      : flow?.kind === "internal-transfer"
        ? "内部产生与传递"
        : flow?.kind === "external-output"
          ? "外部响应"
          : flow?.kind === "side-effect"
            ? "副作用"
            : undefined;
  const chainSummary = flow?.chains
    .map((membership) => `${membership.id}#${membership.step}`)
    .join(",");
  const semanticLabel = flow
    ? `；${flowKindLabel} ${flow.direction}；生产者 ${flow.producer}；消费者 ${flow.consumer}；载荷 ${flow.payload}；链路 ${chainSummary}${flow.trigger ? `；触发 ${flow.trigger}` : ""}${flow.postcondition ? `；后置 ${flow.postcondition}` : ""}`
    : "";
  return {
    id,
    type: edgeType(variant),
    className: `flow-edge variant-${variant}${flow ? ` flow-kind-${flow.kind}` : ""}${highlighted ? " highlighted" : dimmed ? " dimmed" : ""}${queryHighlighted ? " flow-edge-highlighted" : ""}`,
    source,
    sourceHandle,
    target,
    targetHandle,
    markerEnd: markerFor(stroke),
    selectable: false,
    focusable: false,
    interactionWidth: 18,
    style: {
      stroke,
      strokeWidth: 2.4,
      ...(dash ? { strokeDasharray: dash } : {}),
    },
    ...(dataLabel
      ? {
          label: dataLabel,
          labelShowBg: true,
          labelBgPadding: [4, 2] as [number, number],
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
        }
      : {}),
    ariaLabel: `${ariaLabel}${semanticLabel}`,
    data: {
      kind: "flow",
      routeIndex,
      segmentKind,
      dataId: route.dataId,
      scopeId: targetEndpoint.scopeId,
      endpoint: targetEndpoint.original,
      role,
      flowId: route.flowId,
      ...(flow
        ? {
            flow,
            flowKind: flow.kind,
            flowDirection: flow.direction,
            flowChains: flow.chains,
            flowProducer: flow.producer,
            flowConsumer: flow.consumer,
            flowPayload: flow.payload,
            ...(flow.trigger ? { flowTrigger: flow.trigger } : {}),
            ...(flow.postcondition
              ? { flowPostcondition: flow.postcondition }
              : {}),
          }
        : {}),
      variant,
      labelOffset,
      sourceSide,
      targetSide,
      obstacles,
      sourceRect,
      targetRect,
      highlighted,
      dimmed,
      queryHighlighted,
      connectionIndex,
      targetIndex,
      labelVisible: dataLabel !== undefined,
      sourceHandle,
      targetHandle,
      ...(sourceBoundary
        ? {
            sourceBoundaryPort: sourceBoundary.id,
            sourceBoundaryAnchor: {
              x: sourceRect.x + sourceBoundary.x,
              y: sourceRect.y + sourceBoundary.y,
            },
          }
        : {}),
      ...(targetBoundary
        ? {
            targetBoundaryPort: targetBoundary.id,
            targetBoundaryAnchor: {
              x: targetRect.x + targetBoundary.x,
              y: targetRect.y + targetBoundary.y,
            },
          }
        : {}),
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
  highlightedModuleId?: string,
  labelsVisible = true,
  offsets: NodeOffsets = emptyOffsets,
  activeChainId?: string,
  queryHighlight?: QueryHighlight,
): FlowEdge[] {
  const edges: FlowEdge[] = [];
  const layout = cachedRouteLayout(scene, index, offsets);
  const rects = layout.rects;
  const labelOffsets = [
    { x: 0, y: -26 },
    { x: 0, y: 26 },
    { x: 24, y: 0 },
    { x: -24, y: 0 },
    { x: 18, y: -38 },
    { x: -18, y: 38 },
    { x: 38, y: -18 },
    { x: -38, y: 18 },
    { x: 0, y: -52 },
    { x: 0, y: 52 },
  ];
  for (const segment of layout.segments) {
    const route = scene.routes[segment.routeIndex];
    if (!route) continue;
    const source = moduleNodeId(segment.source.moduleId);
    const target = moduleNodeId(segment.target.moduleId);
    const path = dataPath(index, route.dataId);
    const dataLabel = labelsVisible ? shortLabel(path, 16) : "";
    const modules = routeModules(route);
    const chainHighlighted =
      activeChainId !== undefined &&
      Boolean(
        route.flow?.chains.some(
          (membership) => membership.id === activeChainId,
        ),
      );
    const moduleHighlighted =
      highlightedModuleId !== undefined && modules.has(highlightedModuleId);
    const targetIndex = route.targetIndexes.findIndex(
      (index, position) =>
        route.to[position] === segment.target ||
        route.toChains[position]?.some(
          (endpoint) =>
            endpoint.moduleId === segment.target.moduleId &&
            endpoint.portId === segment.target.portId,
        ),
    );
    const queryHighlighted =
      queryHighlight !== undefined &&
      targetIndex !== -1 &&
      queryHighlight.edgeKeys.has(
        flowEdgeKey(route.connectionIndex, targetIndex),
      );
    const highlighted = chainHighlighted || moduleHighlighted || queryHighlighted;
    const dimmed = queryHighlight !== undefined
      ? !queryHighlighted
      : activeChainId !== undefined
        ? !chainHighlighted
        : highlightedModuleId !== undefined && !highlighted;
    const targetPath = dataPath(index, segment.target.scopeId);
    const targetLabel = targetPath || path || segment.target.scopeId;
    const sourceRect = rects.get(segment.source.moduleId);
    const targetRect = rects.get(segment.target.moduleId);
    if (!sourceRect || !targetRect) continue;
    const sides =
      layout.sides.get(segment.id) ??
      edgeHandleSides(
        sourceRect,
        targetRect,
        segment.source,
        segment.target,
      );
    const boundary = layout.boundaries.get(segment.id);
    const sourceSide =
      boundary?.sourceBoundary?.side ?? boundary?.sourceSide ?? sides.source;
    const targetSide =
      boundary?.targetBoundary?.side ?? boundary?.targetSide ?? sides.target;
    edges.push(
      flowEdge(
        segment.id,
        source,
        outHandleId(segment.source, sourceSide),
        target,
        inHandleId(segment.target, targetSide),
        route,
        segment.routeIndex,
        segment.source,
        segment.target,
        segment.kind,
        "target",
        `${targetLabel}：${segment.source.moduleId} → ${segment.target.moduleId}`,
        dataLabel || undefined,
        variant,
        highlighted,
        dimmed,
        queryHighlighted,
        route.connectionIndex,
        targetIndex,
        labelOffsets[
          (segment.routeIndex + edges.length * 3) % labelOffsets.length
        ]!,
        sourceSide,
        targetSide,
        boundary?.sourceBoundary,
        boundary?.targetBoundary,
        obstaclesForEdge(
          rects,
          segment.source.moduleId,
          segment.target.moduleId,
          new Set([
            ...(index.ancestors.get(segment.source.moduleId) ?? []),
            ...(index.ancestors.get(segment.target.moduleId) ?? []),
          ]),
        ),
        sourceRect,
        targetRect,
      ),
    );
  }
  return edges;
}

export function viewportForBox(
  box: string,
  width: number,
  height: number,
  minZoom = 0,
  topInset = 0,
): Viewport | undefined {
  const [x, y, boxWidth, boxHeight] = box.split(" ").map(Number);
  if (
    ![x, y, boxWidth, boxHeight].every(Number.isFinite) ||
    boxWidth <= 0 ||
    boxHeight <= 0
  ) {
    return undefined;
  }
  const inset = Math.min(Math.max(0, topInset), Math.max(0, height - 1));
  const usableHeight = Math.max(1, height - inset);
  const fitZoom = Math.min(width / boxWidth, usableHeight / boxHeight);
  const zoom = Math.max(minZoom, fitZoom);
  if (zoom > fitZoom) {
    // The focused region cannot fit at the readable minimum. Anchor its
    // top-left with a small padding so the selected module title stays
    // visible; pan and zoom remain available for the rest of the region.
    const padding = Math.min(24, Math.max(8, Math.min(width, height) * 0.06));
    return {
      x: padding - x * zoom,
      y: inset + padding - y * zoom,
      zoom,
    };
  }
  return {
    x: width / 2 - (x + boxWidth / 2) * zoom,
    y: inset + usableHeight / 2 - (y + boxHeight / 2) * zoom,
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
    ...(edge.data.flowChains?.length ? { flowId: edge.data.flowId } : {}),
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
