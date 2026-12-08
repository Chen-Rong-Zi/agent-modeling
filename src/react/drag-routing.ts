import {
  collisionCount,
  routeEdge,
  type RoutePoint,
  type RouteRect,
} from "./edge-routing.js";
import type { FlowEdge, HandleSide } from "./types.js";

export interface DragDelta {
  x: number;
  y: number;
}

export interface DragObstacle extends RouteRect {
  id?: string;
}

export interface DragRoute {
  path: string;
  labelX: number;
  labelY: number;
}

const modulePrefix = "module:";
const validationStep = 6;
const endpointInset = 2;
const collisionMargin = 4;

export function moduleIdForNode(nodeId: string) {
  return nodeId.startsWith(modulePrefix)
    ? nodeId.slice(modulePrefix.length)
    : nodeId;
}

function translatePoint(point: RoutePoint, delta: DragDelta): RoutePoint {
  return { x: point.x + delta.x, y: point.y + delta.y };
}

function translateRect(rect: RouteRect, delta: DragDelta): RouteRect {
  return {
    x: rect.x + delta.x,
    y: rect.y + delta.y,
    width: rect.width,
    height: rect.height,
  };
}

function densify(points: RoutePoint[]): RoutePoint[] {
  if (points.length < 2) return points;
  const result: RoutePoint[] = [points[0]!];
  let budget = 420;
  for (let index = 1; index < points.length && budget > 0; index++) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    const length = Math.hypot(current.x - previous.x, current.y - previous.y);
    const steps = Math.max(
      1,
      Math.min(budget, Math.ceil(length / validationStep)),
    );
    for (let step = 1; step <= steps; step++) {
      const ratio = step / steps;
      result.push({
        x: previous.x + (current.x - previous.x) * ratio,
        y: previous.y + (current.y - previous.y) * ratio,
      });
    }
    budget -= steps;
  }
  return result;
}

function intrudesEndpoint(
  samples: RoutePoint[],
  rect: RouteRect | undefined,
) {
  if (!rect) return false;
  for (let index = 1; index < samples.length - 1; index++) {
    const sample = samples[index]!;
    if (
      sample.x > rect.x + endpointInset &&
      sample.x < rect.x + rect.width - endpointInset &&
      sample.y > rect.y + endpointInset &&
      sample.y < rect.y + rect.height - endpointInset
    ) {
      return true;
    }
  }
  return false;
}

function containsRect(outer: RouteRect, inner: RouteRect) {
  return (
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1
  );
}

function pathFromPoints(points: RoutePoint[]) {
  if (!points.length) return "";
  const simplified = simplifyForPath(points);
  const [first, ...rest] = simplified;
  let path = `M ${first!.x.toFixed(2)} ${first!.y.toFixed(2)}`;
  for (const point of rest) {
    path += ` L ${point.x.toFixed(2)} ${point.y.toFixed(2)}`;
  }
  return path;
}

function simplifyForPath(points: RoutePoint[]) {
  if (points.length <= 2) return points;
  const tolerance = 1.5;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    const a = points[start]!;
    const b = points[end]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    let furthest = -1;
    let furthestDistance = tolerance * tolerance;
    for (let index = start + 1; index < end; index++) {
      const point = points[index]!;
      let distance: number;
      if (lengthSquared === 0) {
        distance = (point.x - a.x) ** 2 + (point.y - a.y) ** 2;
      } else {
        const ratio = Math.max(
          0,
          Math.min(
            1,
            ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared,
          ),
        );
        const x = a.x + dx * ratio;
        const y = a.y + dy * ratio;
        distance = (point.x - x) ** 2 + (point.y - y) ** 2;
      }
      if (distance > furthestDistance) {
        furthestDistance = distance;
        furthest = index;
      }
    }
    if (furthest >= 0) {
      keep[furthest] = 1;
      stack.push([start, furthest], [furthest, end]);
    }
  }
  return points.filter((_, index) => keep[index]);
}

function pointAtFraction(points: RoutePoint[], fraction: number) {
  if (!points.length) return { x: 0, y: 0 };
  let total = 0;
  for (let index = 1; index < points.length; index++) {
    total += Math.hypot(
      points[index]!.x - points[index - 1]!.x,
      points[index]!.y - points[index - 1]!.y,
    );
  }
  if (total <= 0) return points[0]!;
  let remaining = total * fraction;
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    const length = Math.hypot(current.x - previous.x, current.y - previous.y);
    if (remaining <= length) {
      const ratio = length === 0 ? 0 : remaining / length;
      return {
        x: previous.x + (current.x - previous.x) * ratio,
        y: previous.y + (current.y - previous.y) * ratio,
      };
    }
    remaining -= length;
  }
  return points.at(-1)!;
}

function translated(
  points: RoutePoint[],
  delta: DragDelta,
  prefix: number,
  suffix: number,
) {
  const last = points.length - 1;
  return points.map((point, index) =>
    index <= prefix || (suffix > 0 && index >= last - suffix)
      ? translatePoint(point, delta)
      : point,
  );
}

function liveObstacles(
  obstacles: DragObstacle[],
  movedModuleIds: Set<string>,
  delta: DragDelta,
) {
  return obstacles.map((obstacle) =>
    obstacle.id !== undefined && movedModuleIds.has(obstacle.id)
      ? { ...obstacle, ...translateRect(obstacle, delta) }
      : obstacle,
  );
}

export function routeDraggedEdge(options: {
  base: RoutePoint[];
  sourceMoved: boolean;
  targetMoved: boolean;
  delta: DragDelta;
  obstacles: DragObstacle[];
  movedModuleIds: Set<string>;
  sourceRect?: RouteRect;
  targetRect?: RouteRect;
  sourceSide?: HandleSide;
  targetSide?: HandleSide;
}): DragRoute | undefined {
  const {
    base,
    sourceMoved,
    targetMoved,
    delta,
    movedModuleIds,
    sourceRect,
    targetRect,
  } = options;
  if (base.length < 2) return undefined;
  const obstacles = liveObstacles(
    options.obstacles,
    movedModuleIds,
    delta,
  );
  const liveSource = sourceMoved && sourceRect
    ? translateRect(sourceRect, delta)
    : sourceRect;
  const liveTarget = targetMoved && targetRect
    ? translateRect(targetRect, delta)
    : targetRect;
  const checkedSource =
    liveSource && liveTarget && containsRect(liveSource, liveTarget)
      ? undefined
      : liveSource;
  const checkedTarget =
    liveSource && liveTarget && containsRect(liveTarget, liveSource)
      ? undefined
      : liveTarget;
  const stats = (
    globalThis as unknown as {
      __dragRouteStats?: {
        ok: number;
        fail: number;
        exact?: number;
        best?: number;
        bestScore?: number;
        rejections: {
          id?: string;
          collisions: number;
          sourceIntrusion: boolean;
          targetIntrusion: boolean;
          sourceMoved: boolean;
          targetMoved: boolean;
          points: number;
          obstacles: number;
          base: number;
        }[];
      };
    }
  ).__dragRouteStats;
  const last = base.length - 1;
  const dragLabel = pointAtFraction(base, 0.5);
  const candidates: RoutePoint[][] = [];
  if (sourceMoved && targetMoved) {
    candidates.push(base.map((point) => translatePoint(point, delta)));
  } else {
    const movingSource = sourceMoved;
    const reaches = new Set<number>();
    if (last - 1 > 0) reaches.add(last - 1);
    for (const reach of [1, 2, 3, 4, 6, 8]) {
      if (reach > 0 && reach < last) reaches.add(reach);
    }
    for (const fraction of [0.25, 0.5, 0.75]) {
      reaches.add(
        Math.max(1, Math.min(last - 1, Math.round(last * fraction))),
      );
    }
    for (const reach of [...reaches].sort((left, right) => right - left)) {
      candidates.push(
        movingSource
          ? translated(base, delta, reach, -1)
          : translated(base, delta, -1, reach),
      );
    }
    // Keep the whole path rigid as a last resort. It preserves the avoided
    // corridor while the fixed endpoint catches up on the next drag frame.
    candidates.push(base.map((point) => translatePoint(point, delta)));
  }
  let best: { route: DragRoute; score: number } | undefined;
  for (const candidate of candidates) {
    const samples = densify(candidate);
    const collisions = collisionCount(samples, obstacles, collisionMargin);
    const sourceIntrusion = intrudesEndpoint(samples, checkedSource);
    const targetIntrusion = intrudesEndpoint(samples, checkedTarget);
    const route = {
      path: pathFromPoints(candidate),
      labelX: dragLabel.x,
      labelY: dragLabel.y,
    };
    if (collisions === 0 && !sourceIntrusion && !targetIntrusion) {
      if (stats) stats.ok++;
      return route;
    }
    const score =
      collisions +
      (sourceIntrusion ? 1000 : 0) +
      (targetIntrusion ? 1000 : 0);
    if (!best || score < best.score) {
      best = { route, score };
    }
    if (stats && stats.rejections.length < 40) {
      stats.rejections.push({
        collisions,
        sourceIntrusion,
        targetIntrusion,
        sourceMoved,
        targetMoved,
        points: samples.length,
        obstacles: obstacles.length,
        base: base.length,
      });
    }
  }
  if (best && best.score === 0) {
    if (stats) {
      stats.best = (stats.best ?? 0) + 1;
      stats.bestScore = Math.min(stats.bestScore ?? best.score, best.score);
    }
    return best.route;
  }
  const sourcePoint = sourceMoved
    ? translatePoint(base[0]!, delta)
    : base[0]!;
  const targetPoint = targetMoved
    ? translatePoint(base[last]!, delta)
    : base[last]!;
  const exact = routeEdge({
    source: sourcePoint,
    target: targetPoint,
    sourceSide: options.sourceSide ?? "right",
    targetSide: options.targetSide ?? "left",
    obstacles,
    ...(liveSource ? { sourceRect: liveSource } : {}),
    ...(liveTarget ? { targetRect: liveTarget } : {}),
  });
  if (exact.collisions === 0 && exact.endpointIntrusions === 0) {
    if (stats) {
      stats.ok++;
      stats.exact = (stats.exact ?? 0) + 1;
    }
    return {
      path: exact.path,
      labelX: exact.labelX,
      labelY: exact.labelY,
    };
  }
  if (best) {
    if (stats) {
      stats.best = (stats.best ?? 0) + 1;
      stats.bestScore = Math.min(stats.bestScore ?? best.score, best.score);
    }
    return best.route;
  }
  if (stats) {
    stats.fail++;
  }
  return undefined;
}

function dragClassName(
  edge: FlowEdge,
  activeChainId: string | undefined,
  queryActive: boolean,
) {
  const data = edge.data;
  const chainHighlighted =
    activeChainId !== undefined &&
    Boolean(
      data?.flowChains?.some(
        (membership) => membership.id === activeChainId,
      ),
    );
  const queryHighlighted = Boolean(data?.queryHighlighted);
  const highlighted = true;
  const dimmed = queryActive
    ? !queryHighlighted
    : activeChainId !== undefined
      ? !chainHighlighted
      : false;
  const variant = data?.variant ?? "bezier";
  const flowKind = data?.flowKind;
  return {
    highlighted,
    dimmed,
    className: `flow-edge variant-${variant}${flowKind ? ` flow-kind-${flowKind}` : ""}${highlighted ? " highlighted" : dimmed ? " dimmed" : ""}${queryHighlighted ? " flow-edge-highlighted" : ""}`,
  };
}

export function applyDragEdgeClasses(
  container: HTMLElement | null,
  affectedEdgeIds: Set<string>,
) {
  if (!container) return;
  const groups = container.querySelectorAll<SVGGElement>(".react-flow__edge");
  for (const group of groups) {
    const id = group.dataset.id;
    const affected = id !== undefined && affectedEdgeIds.has(id);
    if (affected) {
      group.classList.add("highlighted");
      group.classList.remove("dimmed");
    } else if (!group.classList.contains("highlighted")) {
      group.classList.add("dimmed");
    }
  }
}

export function restoreDragEdgeClasses(
  container: HTMLElement | null,
  edges: FlowEdge[],
) {
  if (!container) return;
  const byId = new Map(edges.map((edge) => [edge.id, edge]));
  const groups = container.querySelectorAll<SVGGElement>(".react-flow__edge");
  for (const group of groups) {
    const edge = group.dataset.id ? byId.get(group.dataset.id) : undefined;
    if (!edge) continue;
    group.classList.toggle("highlighted", Boolean(edge.data?.highlighted));
    group.classList.toggle("dimmed", Boolean(edge.data?.dimmed));
    group.classList.toggle(
      "flow-edge-highlighted",
      Boolean(edge.data?.queryHighlighted),
    );
  }
}

export function buildDragEdges(options: {
  baseEdges: FlowEdge[];
  affectedEdgeIds: Set<string>;
  movedModuleIds: Set<string>;
  delta: DragDelta;
  baseGeometry: Map<string, RoutePoint[]>;
  activeChainId: string | undefined;
  queryActive: boolean;
}): FlowEdge[] {
  const {
    baseEdges,
    affectedEdgeIds,
    movedModuleIds,
    delta,
    baseGeometry,
    activeChainId,
    queryActive,
  } = options;
  const next = baseEdges.slice();
  for (let index = 0; index < baseEdges.length; index++) {
    const edge = baseEdges[index]!;
    if (!affectedEdgeIds.has(edge.id)) continue;
    const data = edge.data;
    if (!data) continue;
    const sourceMoved = movedModuleIds.has(moduleIdForNode(edge.source));
    const targetMoved = movedModuleIds.has(moduleIdForNode(edge.target));
    const base = baseGeometry.get(edge.id);
    const route = base
      ? routeDraggedEdge({
          base,
          sourceMoved,
          targetMoved,
          delta,
          obstacles: data.obstacles,
          movedModuleIds,
          sourceRect: data.sourceRect,
          targetRect: data.targetRect,
          sourceSide: data.sourceSide,
          targetSide: data.targetSide,
        })
      : undefined;
    if (!route) {
      if (!base) continue;
      // No candidate at all: keep the unchanged polyline rather than
      // recomputing the exact router inside a drag frame.
      const label = pointAtFraction(base, 0.5);
      const fallback = {
        path: pathFromPoints(base),
        labelX: label.x,
        labelY: label.y,
      };
      const appearance = dragClassName(edge, activeChainId, queryActive);
      next[index] = {
        ...edge,
        className: appearance.className,
        data: {
          ...data,
          highlighted: appearance.highlighted,
          dimmed: appearance.dimmed,
          dragPath: fallback.path,
          dragLabelX: fallback.labelX,
          dragLabelY: fallback.labelY,
        },
      };
      continue;
    }
    const appearance = dragClassName(edge, activeChainId, queryActive);
    next[index] = {
      ...edge,
      className: appearance.className,
      data: {
        ...data,
        highlighted: appearance.highlighted,
        dimmed: appearance.dimmed,
        dragPath: route.path,
        dragLabelX: route.labelX,
        dragLabelY: route.labelY,
      },
    };
  }
  return next;
}
