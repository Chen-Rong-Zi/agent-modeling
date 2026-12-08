import {
  collisionCount,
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
const normals: Record<HandleSide, RoutePoint> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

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

function containsCenter(outer: RouteRect, inner: RouteRect) {
  const x = inner.x + inner.width / 2;
  const y = inner.y + inner.height / 2;
  return (
    x >= outer.x &&
    x <= outer.x + outer.width &&
    y >= outer.y &&
    y <= outer.y + outer.height
  );
}

function nestedEndpoint(outer: RouteRect, inner: RouteRect) {
  return (
    outer.width * outer.height > inner.width * inner.height &&
    containsCenter(outer, inner)
  );
}

function strictlyInsideRect(point: RoutePoint, rect: RouteRect) {
  return (
    point.x > rect.x + endpointInset &&
    point.x < rect.x + rect.width - endpointInset &&
    point.y > rect.y + endpointInset &&
    point.y < rect.y + rect.height - endpointInset
  );
}

function addEndpointStub(
  points: RoutePoint[],
  rect: RouteRect,
  side: HandleSide,
  atStart: boolean,
  length: number,
) {
  const normal = normals[side];
  const withConnector = (
    stub: RoutePoint,
    prefix: RoutePoint[],
    endpoint: RoutePoint,
  ) => {
    return atStart
      ? [endpoint, stub, ...prefix]
      : [...prefix, stub, endpoint];
  };
  if (atStart) {
    const endpoint = points[0]!;
    const stub = {
      x: endpoint.x + normal.x * length,
      y: endpoint.y + normal.y * length,
    };
    let index = 1;
    while (
      index < points.length - 1 &&
      strictlyInsideRect(points[index]!, rect)
    ) {
      index++;
    }
    return withConnector(stub, points.slice(index), endpoint);
  }
  const endpoint = points.at(-1)!;
  const stub = {
    x: endpoint.x + normal.x * length,
    y: endpoint.y + normal.y * length,
  };
  let index = points.length - 2;
  while (index > 0 && strictlyInsideRect(points[index]!, rect)) {
    index--;
  }
  return withConnector(stub, points.slice(0, index + 1), endpoint);
}

function orthogonalGridPath(
  start: RoutePoint,
  end: RoutePoint,
  rects: RouteRect[],
) {
  const margin = collisionMargin + 2;
  const inflated = rects.map((rect) => ({
    x: rect.x - margin,
    y: rect.y - margin,
    width: rect.width + margin * 2,
    height: rect.height + margin * 2,
  }));
  const unique = (values: number[]) =>
    [...new Set(values)].sort((left, right) => left - right);
  const xs = unique([
    start.x,
    end.x,
    ...inflated.flatMap((rect) => [rect.x, rect.x + rect.width]),
  ]);
  const ys = unique([
    start.y,
    end.y,
    ...inflated.flatMap((rect) => [rect.y, rect.y + rect.height]),
  ]);
  const free = (x: number, y: number) =>
    !inflated.some(
      (rect) =>
        x > rect.x &&
        x < rect.x + rect.width &&
        y > rect.y &&
        y < rect.y + rect.height,
    );
  const index = (xi: number, yi: number) => xi * ys.length + yi;
  const points = new Map<number, RoutePoint>();
  for (let xi = 0; xi < xs.length; xi++) {
    for (let yi = 0; yi < ys.length; yi++) {
      if (free(xs[xi]!, ys[yi]!)) {
        points.set(index(xi, yi), { x: xs[xi]!, y: ys[yi]! });
      }
    }
  }
  const startIndex =
    xs.indexOf(start.x) * ys.length + ys.indexOf(start.y);
  const endIndex = xs.indexOf(end.x) * ys.length + ys.indexOf(end.y);
  if (!points.has(startIndex) || !points.has(endIndex)) return undefined;
  const distances = new Float64Array(xs.length * ys.length).fill(
    Number.POSITIVE_INFINITY,
  );
  const previous = new Int32Array(xs.length * ys.length).fill(-1);
  const visited = new Uint8Array(xs.length * ys.length);
  distances[startIndex] = 0;
  for (;;) {
    let current = -1;
    let cost = Number.POSITIVE_INFINITY;
    for (const candidate of points.keys()) {
      if (!visited[candidate] && distances[candidate]! < cost) {
        current = candidate;
        cost = distances[candidate]!;
      }
    }
    if (current < 0 || current === endIndex) break;
    visited[current] = 1;
    const xi = Math.floor(current / ys.length);
    const yi = current % ys.length;
    for (const [nextXi, nextYi] of [
      [xi - 1, yi],
      [xi + 1, yi],
      [xi, yi - 1],
      [xi, yi + 1],
    ] as const) {
      if (nextXi < 0 || nextXi >= xs.length) continue;
      if (nextYi < 0 || nextYi >= ys.length) continue;
      const next = index(nextXi, nextYi);
      if (!points.has(next)) continue;
      const point = points.get(next)!;
      const currentPoint = points.get(current)!;
      const crosses = inflated.some((rect) =>
        nextXi === xi
          ? currentPoint.x > rect.x &&
            currentPoint.x < rect.x + rect.width &&
            Math.max(currentPoint.y, point.y) > rect.y + 0.01 &&
            Math.min(currentPoint.y, point.y) <
              rect.y + rect.height - 0.01
          : currentPoint.y > rect.y &&
            currentPoint.y < rect.y + rect.height &&
            Math.max(currentPoint.x, point.x) > rect.x + 0.01 &&
            Math.min(currentPoint.x, point.x) <
              rect.x + rect.width - 0.01,
      );
      if (crosses) continue;
      const value =
        cost +
        Math.abs(point.x - currentPoint.x) +
        Math.abs(point.y - currentPoint.y);
      if (value < distances[next]!) {
        distances[next] = value;
        previous[next] = current;
      }
    }
  }
  if (!Number.isFinite(distances[endIndex]!)) return undefined;
  const result: RoutePoint[] = [];
  for (let current = endIndex; current >= 0; current = previous[current]!) {
    result.push(points.get(current)!);
    if (current === startIndex) break;
  }
  result.reverse();
  const simplified: RoutePoint[] = [];
  for (const point of result) {
    const last = simplified.at(-1);
    if (!last || last.x !== point.x || last.y !== point.y) {
      simplified.push(point);
    }
  }
  return simplified;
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
    liveSource && liveTarget && nestedEndpoint(liveSource, liveTarget)
      ? undefined
      : liveSource;
  const checkedTarget =
    liveSource && liveTarget && nestedEndpoint(liveTarget, liveSource)
      ? undefined
      : liveTarget;
  const stats = (
    globalThis as unknown as {
      __dragRouteStats?: {
        ok: number;
        fail: number;
        direct?: number;
        repaired?: number;
        best?: number;
        bestScore?: number;
        intrusionFallbacks?: number;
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
  }
  if (sourceMoved !== targetMoved) {
    const sourcePoint = sourceMoved
      ? translatePoint(base[0]!, delta)
      : base[0]!;
    const targetPoint = targetMoved
      ? translatePoint(base[last]!, delta)
      : base[last]!;
    const sourceNormal = normals[options.sourceSide ?? "right"];
    const targetNormal = normals[options.targetSide ?? "left"];
    const stub = 26;
    const sourceStub = {
      x: sourcePoint.x + sourceNormal.x * stub,
      y: sourcePoint.y + sourceNormal.y * stub,
    };
    const targetStub = {
      x: targetPoint.x + targetNormal.x * stub,
      y: targetPoint.y + targetNormal.y * stub,
    };
    const avoid = [checkedSource, checkedTarget].filter(
      (rect): rect is RouteRect => rect !== undefined,
    );
    const middle = avoid.length
      ? orthogonalGridPath(sourceStub, targetStub, avoid)
      : [sourceStub, targetStub];
    if (middle) candidates.push([sourcePoint, ...(middle ?? []), targetPoint]);
  }
  let best: { route: DragRoute; score: number } | undefined;
  const assess = (candidate: RoutePoint[]) => {
    const samples = densify(candidate);
    const collisions = collisionCount(samples, obstacles, collisionMargin);
    const sourceIntrusion = intrudesEndpoint(samples, checkedSource);
    const targetIntrusion = intrudesEndpoint(samples, checkedTarget);
    const route = {
      path: pathFromPoints(candidate),
      labelX: dragLabel.x,
      labelY: dragLabel.y,
    };
    const score =
      collisions +
      (sourceIntrusion ? 1000 : 0) +
      (targetIntrusion ? 1000 : 0);
    if (!best || score < best.score) {
      best = { route, score };
    }
    return {
      route:
        collisions === 0 && !sourceIntrusion && !targetIntrusion
          ? route
          : undefined,
      collisions,
      sourceIntrusion,
      targetIntrusion,
    };
  };
  for (const candidate of candidates) {
    const assessed = assess(candidate);
    if (assessed.route) {
      if (stats) {
        stats.ok++;
        stats.direct = (stats.direct ?? 0) + 1;
      }
      return assessed.route;
    }
    const lengths = [18, 30, 44];
    const variants: RoutePoint[][] = [];
    if ((assessed.sourceIntrusion || assessed.collisions > 0) && liveSource) {
      for (const length of lengths) {
        variants.push(
          addEndpointStub(
            candidate,
            liveSource,
            options.sourceSide ?? "right",
            true,
            length,
          ),
        );
      }
    }
    if ((assessed.targetIntrusion || assessed.collisions > 0) && liveTarget) {
      for (const length of lengths) {
        variants.push(
          addEndpointStub(
            candidate,
            liveTarget,
            options.targetSide ?? "left",
            false,
            length,
          ),
        );
      }
    }
    if (
      (assessed.sourceIntrusion || assessed.targetIntrusion) &&
      liveSource &&
      liveTarget
    ) {
      for (const length of lengths) {
        const sourceStub = addEndpointStub(
          candidate,
          liveSource,
          options.sourceSide ?? "right",
          true,
          length,
        );
        variants.push(
          addEndpointStub(
            sourceStub,
            liveTarget,
            options.targetSide ?? "left",
            false,
            length,
          ),
        );
      }
    }
    for (const variant of variants) {
      const repaired = assess(variant);
      if (repaired.route) {
        if (stats) {
          stats.ok++;
          stats.repaired = (stats.repaired ?? 0) + 1;
        }
        return repaired.route;
      }
    }
  }
  if (best && best.score === 0) {
    if (stats) {
      stats.best = (stats.best ?? 0) + 1;
      stats.bestScore = Math.min(stats.bestScore ?? best.score, best.score);
    }
    return best.route;
  }
  if (best) {
    if (stats) {
      stats.best = (stats.best ?? 0) + 1;
      stats.bestScore = Math.min(stats.bestScore ?? best.score, best.score);
      if (best.score >= 1000) {
        stats.intrusionFallbacks = (stats.intrusionFallbacks ?? 0) + 1;
      }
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
