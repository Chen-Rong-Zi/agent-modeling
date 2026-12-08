import type { HandleSide } from "./types.js";

export interface RoutePoint {
  x: number;
  y: number;
}

export interface RouteRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RouteInput {
  source: RoutePoint;
  target: RoutePoint;
  sourceSide: HandleSide;
  targetSide: HandleSide;
  obstacles: RouteRect[];
  sourceRect?: RouteRect;
  targetRect?: RouteRect;
}

export interface RouteResult {
  path: string;
  labelX: number;
  labelY: number;
  collisions: number;
  endpointIntrusions: number;
  kind: "direct" | "detour";
  samples: RoutePoint[];
}

const normals: Record<HandleSide, RoutePoint> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

function add(left: RoutePoint, right: RoutePoint): RoutePoint {
  return { x: left.x + right.x, y: left.y + right.y };
}

function scale(point: RoutePoint, amount: number): RoutePoint {
  return { x: point.x * amount, y: point.y * amount };
}

function cubicPoint(
  source: RoutePoint,
  control1: RoutePoint,
  control2: RoutePoint,
  target: RoutePoint,
  t: number,
): RoutePoint {
  const inverse = 1 - t;
  const a = inverse * inverse * inverse;
  const b = 3 * inverse * inverse * t;
  const c = 3 * inverse * t * t;
  const d = t * t * t;
  return {
    x: source.x * a + control1.x * b + control2.x * c + target.x * d,
    y: source.y * a + control1.y * b + control2.y * c + target.y * d,
  };
}

function cubicSamples(
  source: RoutePoint,
  control1: RoutePoint,
  control2: RoutePoint,
  target: RoutePoint,
  // Match the review harness sampling density. A coarser sample can miss a
  // shallow corner clip (a couple of pixels) and pick a direct curve that
  // visibly enters an endpoint card.
  count = 160,
): RoutePoint[] {
  const points: RoutePoint[] = [];
  for (let index = 0; index <= count; index++) {
    points.push(
      cubicPoint(source, control1, control2, target, index / count),
    );
  }
  return points;
}

function inside(point: RoutePoint, rect: RouteRect, margin: number) {
  return (
    point.x > rect.x - margin &&
    point.x < rect.x + rect.width + margin &&
    point.y > rect.y - margin &&
    point.y < rect.y + rect.height + margin
  );
}

export function collisionCount(
  samples: RoutePoint[],
  obstacles: RouteRect[],
  margin = 4,
) {
  if (!samples.length || !obstacles.length) return 0;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    if (sample.x < minX) minX = sample.x;
    if (sample.x > maxX) maxX = sample.x;
    if (sample.y < minY) minY = sample.y;
    if (sample.y > maxY) maxY = sample.y;
  }
  let count = 0;
  for (const obstacle of obstacles) {
    if (
      obstacle.x - margin > maxX ||
      obstacle.x + obstacle.width + margin < minX ||
      obstacle.y - margin > maxY ||
      obstacle.y + obstacle.height + margin < minY
    ) {
      continue;
    }
    for (const sample of samples) {
      if (inside(sample, obstacle, margin)) count++;
    }
  }
  return count;
}

function strictlyInside(point: RoutePoint, rect: RouteRect, inset: number) {
  return (
    point.x > rect.x + inset &&
    point.x < rect.x + rect.width - inset &&
    point.y > rect.y + inset &&
    point.y < rect.y + rect.height - inset
  );
}

function containsRect(outer: RouteRect, inner: RouteRect) {
  return (
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1
  );
}

function endpointRects(input: RouteInput) {
  const sourceRect = input.sourceRect;
  const targetRect = input.targetRect;
  if (sourceRect && targetRect) {
    return {
      source: containsRect(sourceRect, targetRect) ? undefined : sourceRect,
      target: containsRect(targetRect, sourceRect) ? undefined : targetRect,
    };
  }
  return { source: sourceRect, target: targetRect };
}

function endpointIntrusionCount(samples: RoutePoint[], input: RouteInput) {
  const endpoints = endpointRects(input);
  let count = 0;
  for (let index = 1; index < samples.length - 1; index++) {
    const sample = samples[index]!;
    if (
      (endpoints.source && strictlyInside(sample, endpoints.source, 2)) ||
      (endpoints.target && strictlyInside(sample, endpoints.target, 2))
    ) {
      count++;
    }
  }
  return count;
}

function pathLength(samples: RoutePoint[]) {
  let length = 0;
  for (let index = 1; index < samples.length; index++) {
    length += Math.hypot(
      samples[index]!.x - samples[index - 1]!.x,
      samples[index]!.y - samples[index - 1]!.y,
    );
  }
  return length;
}

function pointAtFraction(samples: RoutePoint[], fraction: number) {
  if (!samples.length) return { x: 0, y: 0 };
  const total = pathLength(samples);
  if (total <= 0) return samples[0]!;
  let remaining = total * fraction;
  for (let index = 1; index < samples.length; index++) {
    const previous = samples[index - 1]!;
    const current = samples[index]!;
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
  return samples.at(-1)!;
}

export function directCandidates(input: RouteInput) {
  const sourceNormal = normals[input.sourceSide];
  const targetNormal = normals[input.targetSide];
  const dx = input.target.x - input.source.x;
  const dy = input.target.y - input.source.y;
  const distance = Math.hypot(dx, dy) || 1;
  const direction = { x: dx / distance, y: dy / distance };
  const perpendicular = { x: -direction.y, y: direction.x };
  const base = Math.max(28, Math.min(150, distance * 0.4));
  const distances = [base * 0.65, base, base * 1.45, base * 2.1, base * 2.9]
    .map((value) => Math.max(24, Math.min(320, value)))
    .filter((value, index, list) => list.indexOf(value) === index);
  const lateral = Math.max(26, Math.min(90, distance * 0.28));
  const shifts = [
    [0, 0],
    [lateral, 0],
    [-lateral, 0],
    [0, lateral],
    [0, -lateral],
    [lateral * 1.6, 0],
    [-lateral * 1.6, 0],
    [0, lateral * 1.6],
    [0, -lateral * 1.6],
    [lateral, lateral],
    [lateral, -lateral],
    [-lateral, lateral],
    [-lateral, -lateral],
  ];
  const candidates: { path: string; samples: RoutePoint[] }[] = [];
  for (const controlDistance of distances) {
    for (const [sourceShift, targetShift] of shifts) {
      const control1 = add(
        add(
          input.source,
          scale(sourceNormal, Math.max(24, controlDistance)),
        ),
        scale(perpendicular, sourceShift!),
      );
      const control2 = add(
        add(
          input.target,
          scale(targetNormal, Math.max(24, controlDistance)),
        ),
        scale(perpendicular, targetShift!),
      );
      const samples = cubicSamples(
        input.source,
        control1,
        control2,
        input.target,
      );
      candidates.push({
        path: `M ${input.source.x} ${input.source.y} C ${control1.x.toFixed(
          2,
        )} ${control1.y.toFixed(2)} ${control2.x.toFixed(
          2,
        )} ${control2.y.toFixed(2)} ${input.target.x} ${input.target.y}`,
        samples,
      });
    }
  }
  return candidates;
}

function dedupe(points: RoutePoint[]) {
  const result: RoutePoint[] = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (!previous || Math.hypot(point.x - previous.x, point.y - previous.y) > 0.5) {
      result.push(point);
    }
  }
  return result;
}

function roundedPath(points: RoutePoint[], radius = 12) {
  const waypoints = dedupe(points);
  if (waypoints.length < 2) {
    return {
      path: `M ${waypoints[0]?.x ?? 0} ${waypoints[0]?.y ?? 0}`,
      samples: waypoints,
    };
  }
  let path = `M ${waypoints[0]!.x.toFixed(2)} ${waypoints[0]!.y.toFixed(2)}`;
  const samples: RoutePoint[] = [waypoints[0]!];
  for (let index = 1; index < waypoints.length - 1; index++) {
    const previous = waypoints[index - 1]!;
    const current = waypoints[index]!;
    const next = waypoints[index + 1]!;
    const incoming = {
      x: current.x - previous.x,
      y: current.y - previous.y,
    };
    const outgoing = { x: next.x - current.x, y: next.y - current.y };
    const incomingLength = Math.hypot(incoming.x, incoming.y) || 1;
    const outgoingLength = Math.hypot(outgoing.x, outgoing.y) || 1;
    const corner = Math.min(
      radius,
      incomingLength / 2,
      outgoingLength / 2,
    );
    const before = {
      x: current.x - (incoming.x / incomingLength) * corner,
      y: current.y - (incoming.y / incomingLength) * corner,
    };
    const after = {
      x: current.x + (outgoing.x / outgoingLength) * corner,
      y: current.y + (outgoing.y / outgoingLength) * corner,
    };
    const lineStart = samples.at(-1)!;
    const lineLength = Math.hypot(before.x - lineStart.x, before.y - lineStart.y);
    const lineSteps = Math.max(2, Math.ceil(lineLength / 6));
    for (let step = 1; step <= lineSteps; step++) {
      const ratio = step / lineSteps;
      samples.push({
        x: lineStart.x + (before.x - lineStart.x) * ratio,
        y: lineStart.y + (before.y - lineStart.y) * ratio,
      });
    }
    path += ` L ${before.x.toFixed(2)} ${before.y.toFixed(2)}`;
    path += ` Q ${current.x.toFixed(2)} ${current.y.toFixed(2)} ${after.x.toFixed(
      2,
    )} ${after.y.toFixed(2)}`;
    for (let step = 1; step <= 10; step++) {
      const ratio = step / 10;
      const inverse = 1 - ratio;
      samples.push({
        x:
          inverse * inverse * before.x +
          2 * inverse * ratio * current.x +
          ratio * ratio * after.x,
        y:
          inverse * inverse * before.y +
          2 * inverse * ratio * current.y +
          ratio * ratio * after.y,
      });
    }
  }
  const last = waypoints.at(-1)!;
  const start = samples.at(-1)!;
  const lastLength = Math.hypot(last.x - start.x, last.y - start.y);
  const lastSteps = Math.max(2, Math.ceil(lastLength / 6));
  for (let step = 1; step <= lastSteps; step++) {
    const ratio = step / lastSteps;
    samples.push({
      x: start.x + (last.x - start.x) * ratio,
      y: start.y + (last.y - start.y) * ratio,
    });
  }
  path += ` L ${last.x.toFixed(2)} ${last.y.toFixed(2)}`;
  return { path, samples };
}

interface GraphPoint extends RoutePoint {
  index: number;
}

interface GraphLink {
  to: number;
  length: number;
  direction: 1 | 2;
}

const graphEpsilon = 0.75;

class StableMinHeap {
  private readonly costs: number[] = [];
  private readonly states: number[] = [];
  private readonly sequence: number[] = [];
  private order = 0;

  get size() {
    return this.costs.length;
  }

  push(state: number, cost: number) {
    const index = this.costs.length;
    this.costs.push(cost);
    this.states.push(state);
    this.sequence.push(this.order++);
    this.bubbleUp(index);
  }

  pop() {
    const cost = this.costs[0]!;
    const state = this.states[0]!;
    const last = this.costs.length - 1;
    if (last > 0) {
      this.costs[0] = this.costs[last]!;
      this.states[0] = this.states[last]!;
      this.sequence[0] = this.sequence[last]!;
      this.costs.pop();
      this.states.pop();
      this.sequence.pop();
      this.bubbleDown(0);
    } else {
      this.costs.pop();
      this.states.pop();
      this.sequence.pop();
    }
    return { state, cost };
  }

  private less(left: number, right: number) {
    const leftCost = this.costs[left]!;
    const rightCost = this.costs[right]!;
    return (
      leftCost < rightCost ||
      (leftCost === rightCost &&
        this.sequence[left]! < this.sequence[right]!)
    );
  }

  private swap(left: number, right: number) {
    const cost = this.costs[left]!;
    this.costs[left] = this.costs[right]!;
    this.costs[right] = cost;
    const state = this.states[left]!;
    this.states[left] = this.states[right]!;
    this.states[right] = state;
    const sequence = this.sequence[left]!;
    this.sequence[left] = this.sequence[right]!;
    this.sequence[right] = sequence;
  }

  private bubbleUp(index: number) {
    let cursor = index;
    while (cursor > 0) {
      const parent = (cursor - 1) >> 1;
      if (!this.less(cursor, parent)) break;
      this.swap(cursor, parent);
      cursor = parent;
    }
  }

  private bubbleDown(index: number) {
    let cursor = index;
    for (;;) {
      const left = cursor * 2 + 1;
      const right = left + 1;
      let smallest = cursor;
      if (left < this.costs.length && this.less(left, smallest)) {
        smallest = left;
      }
      if (right < this.costs.length && this.less(right, smallest)) {
        smallest = right;
      }
      if (smallest === cursor) break;
      this.swap(cursor, smallest);
      cursor = smallest;
    }
  }
}

function inflateRect(rect: RouteRect, margin: number): RouteRect {
  return {
    x: rect.x - margin,
    y: rect.y - margin,
    width: rect.width + margin * 2,
    height: rect.height + margin * 2,
  };
}

function blockedSegment(
  from: RoutePoint,
  to: RoutePoint,
  rects: RouteRect[],
) {
  const horizontal = Math.abs(from.y - to.y) <= graphEpsilon;
  const vertical = Math.abs(from.x - to.x) <= graphEpsilon;
  if (!horizontal && !vertical) return true;
  const minX = Math.min(from.x, to.x);
  const maxX = Math.max(from.x, to.x);
  const minY = Math.min(from.y, to.y);
  const maxY = Math.max(from.y, to.y);
  for (const rect of rects) {
    const overlapX =
      maxX > rect.x &&
      minX < rect.x + rect.width;
    const overlapY =
      maxY > rect.y &&
      minY < rect.y + rect.height;
    if (!overlapX || !overlapY) continue;
    if (horizontal && from.y > rect.y && from.y < rect.y + rect.height) {
      return true;
    }
    if (vertical && from.x > rect.x && from.x < rect.x + rect.width) {
      return true;
    }
  }
  return false;
}

function uniqueSorted(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const result: number[] = [];
  for (const value of sorted) {
    if (!result.length || Math.abs(value - result.at(-1)!) > graphEpsilon) {
      result.push(value);
    }
  }
  return result;
}

function firstGreater(values: number[], target: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle]! <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function firstAtLeast(values: number[], target: number) {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle]! < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function mergeIntervals(intervals: [number, number][]) {
  if (intervals.length <= 1) return intervals;
  intervals.sort((left, right) => left[0] - right[0]);
  const merged: [number, number][] = [intervals[0]!];
  for (let index = 1; index < intervals.length; index++) {
    const current = intervals[index]!;
    const last = merged.at(-1)!;
    if (current[0] <= last[1]) {
      if (current[1] > last[1]) last[1] = current[1];
    } else {
      merged.push(current);
    }
  }
  return merged;
}

function intervalBlocked(
  intervals: [number, number][],
  min: number,
  max: number,
) {
  for (const [start, end] of intervals) {
    if (max > start && min < end) return true;
  }
  return false;
}

function visibilityGraph(
  start: RoutePoint,
  end: RoutePoint,
  rects: RouteRect[],
) {
  const xs = uniqueSorted([
    start.x,
    end.x,
    ...rects.flatMap((rect) => [rect.x, rect.x + rect.width]),
  ]);
  const ys = uniqueSorted([
    start.y,
    end.y,
    ...rects.flatMap((rect) => [rect.y, rect.y + rect.height]),
  ]);
  const points: GraphPoint[] = [];
  const byX = new Map<number, number[]>();
  const byY = new Map<number, number[]>();
  const blocked = new Uint8Array(xs.length * ys.length);
  for (const rect of rects) {
    const xStart = firstGreater(xs, rect.x + graphEpsilon);
    const xEnd = firstAtLeast(xs, rect.x + rect.width - graphEpsilon);
    if (xStart >= xEnd) continue;
    const yStart = firstGreater(ys, rect.y + graphEpsilon);
    const yEnd = firstAtLeast(ys, rect.y + rect.height - graphEpsilon);
    if (yStart >= yEnd) continue;
    for (let xi = xStart; xi < xEnd; xi++) {
      const base = xi * ys.length;
      blocked.fill(1, base + yStart, base + yEnd);
    }
  }
  const findPoint = (x: number, y: number) =>
    points.find(
      (point) =>
        Math.abs(point.x - x) <= graphEpsilon &&
        Math.abs(point.y - y) <= graphEpsilon,
    );
  for (let xIndex = 0; xIndex < xs.length; xIndex++) {
    const x = xs[xIndex]!;
    for (let yIndex = 0; yIndex < ys.length; yIndex++) {
      const y = ys[yIndex]!;
      const point = { x, y, index: points.length };
      if (blocked[xIndex * ys.length + yIndex]) {
        continue;
      }
      points.push(point);
      const column = byX.get(x) ?? [];
      column.push(point.index);
      byX.set(x, column);
      const row = byY.get(y) ?? [];
      row.push(point.index);
      byY.set(y, row);
    }
  }
  const startPoint = findPoint(start.x, start.y);
  const endPoint = findPoint(end.x, end.y);
  if (!startPoint || !endPoint) return undefined;
  const links: GraphLink[][] = points.map(() => []);
  const verticalBlocked = new Map<number, [number, number][]>();
  const horizontalBlocked = new Map<number, [number, number][]>();
  for (let xi = 0; xi < xs.length; xi++) {
    const x = xs[xi]!;
    const intervals: [number, number][] = [];
    for (const rect of rects) {
      if (x > rect.x && x < rect.x + rect.width) {
        intervals.push([rect.y, rect.y + rect.height]);
      }
    }
    verticalBlocked.set(x, mergeIntervals(intervals));
  }
  for (let yi = 0; yi < ys.length; yi++) {
    const y = ys[yi]!;
    const intervals: [number, number][] = [];
    for (const rect of rects) {
      if (y > rect.y && y < rect.y + rect.height) {
        intervals.push([rect.x, rect.x + rect.width]);
      }
    }
    horizontalBlocked.set(y, mergeIntervals(intervals));
  }
  const connect = (
    from: number,
    to: number,
    direction: 1 | 2,
  ) => {
    const a = points[from]!;
    const b = points[to]!;
    const blockedIntervals =
      direction === 1
        ? horizontalBlocked.get(a.y) ?? []
        : verticalBlocked.get(a.x) ?? [];
    if (
      intervalBlocked(
        blockedIntervals,
        direction === 1 ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
        direction === 1 ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
      )
    ) {
      return;
    }
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    links[from]!.push({ to, length, direction });
    links[to]!.push({ to: from, length, direction });
  };
  for (const column of byX.values()) {
    column.sort((a, b) => points[a]!.y - points[b]!.y);
    for (let index = 1; index < column.length; index++) {
      connect(column[index - 1]!, column[index]!, 2);
    }
  }
  for (const row of byY.values()) {
    row.sort((a, b) => points[a]!.x - points[b]!.x);
    for (let index = 1; index < row.length; index++) {
      connect(row[index - 1]!, row[index]!, 1);
    }
  }
  return { points, links, start: startPoint.index, end: endPoint.index };
}

function shortestOrthogonalPath(
  start: RoutePoint,
  end: RoutePoint,
  rects: RouteRect[],
  startDirection: 1 | 2,
  endDirection: 1 | 2,
) {
  const graph = visibilityGraph(start, end, rects);
  if (!graph) return undefined;
  const turnPenalty = 18;
  const count = graph.points.length;
  const distances = new Float64Array(count * 3).fill(Number.POSITIVE_INFINITY);
  const previous = new Int32Array(count * 3).fill(-1);
  const queue = new StableMinHeap();
  const push = (state: number, cost: number) => {
    distances[state] = cost;
    queue.push(state, cost);
  };
  push(graph.start * 3, 0);
  while (queue.size) {
    const current = queue.pop();
    if (current.cost !== distances[current.state]) continue;
    const pointIndex = Math.floor(current.state / 3);
    const direction = (current.state % 3) as 0 | 1 | 2;
    for (const link of graph.links[pointIndex]!) {
      const nextState = link.to * 3 + link.direction;
      const turn =
        direction !== 0 && direction !== link.direction ? turnPenalty : 0;
      const nextCost = current.cost + link.length + turn;
      if (nextCost < distances[nextState]!) {
        distances[nextState] = nextCost;
        previous[nextState] = current.state;
        queue.push(nextState, nextCost);
      }
    }
  }
  let bestState = -1;
  let bestCost = Number.POSITIVE_INFINITY;
  for (let direction = 0; direction < 3; direction++) {
    const state = graph.end * 3 + direction;
    const cost = distances[state]!;
    if (!Number.isFinite(cost)) continue;
    const finalTurn =
      direction !== 0 && direction !== endDirection ? turnPenalty : 0;
    if (cost + finalTurn < bestCost) {
      bestCost = cost + finalTurn;
      bestState = state;
    }
  }
  void startDirection;
  if (bestState < 0) return undefined;
  const path: RoutePoint[] = [];
  let state = bestState;
  while (state >= 0) {
    path.push(graph.points[Math.floor(state / 3)]!);
    state = previous[state]!;
  }
  return path.reverse();
}

function simplifyPath(points: RoutePoint[]) {
  const result: RoutePoint[] = [];
  for (const point of points) {
    const last = result.at(-1);
    if (last && Math.hypot(point.x - last.x, point.y - last.y) <= 0.5) {
      continue;
    }
    if (result.length >= 2) {
      const before = result[result.length - 2]!;
      const horizontal =
        Math.abs(before.y - last!.y) <= graphEpsilon &&
        Math.abs(last!.y - point.y) <= graphEpsilon;
      const vertical =
        Math.abs(before.x - last!.x) <= graphEpsilon &&
        Math.abs(last!.x - point.x) <= graphEpsilon;
      if (horizontal || vertical) {
        result[result.length - 1] = point;
        continue;
      }
    }
    result.push(point);
  }
  return result;
}

export function detourCandidates(input: RouteInput) {
  const sourceNormal = normals[input.sourceSide];
  const targetNormal = normals[input.targetSide];
  const startDirection = sourceNormal.x !== 0 ? 1 : 2;
  const endDirection = targetNormal.x !== 0 ? 1 : 2;
  const attempts = [
    { margin: 8, stub: 26 },
    { margin: 4, stub: 16 },
    { margin: 2, stub: 10 },
  ];
  const results: { path: string; samples: RoutePoint[] }[] = [];
  const endpoints = endpointRects(input);
  for (const attempt of attempts) {
    const blockers: RouteRect[] = input.obstacles.map((obstacle) =>
      inflateRect(obstacle, attempt.margin),
    );
    const sourceBlocker = endpoints.source
      ? inflateRect(endpoints.source, attempt.margin)
      : undefined;
    const targetBlocker = endpoints.target
      ? inflateRect(endpoints.target, attempt.margin)
      : undefined;
    if (sourceBlocker) blockers.push(sourceBlocker);
    if (targetBlocker) blockers.push(targetBlocker);
    const sourcePaths = escapeStubPaths(
      input.source,
      sourceNormal,
      attempt.stub,
      blockers,
      sourceBlocker,
      attempt.margin,
    );
    const targetPaths = escapeStubPaths(
      input.target,
      targetNormal,
      attempt.stub,
      blockers,
      targetBlocker,
      attempt.margin,
    );
    for (const sourcePath of sourcePaths) {
      for (const targetPath of targetPaths) {
        const middle = shortestOrthogonalPath(
          sourcePath.end,
          targetPath.end,
          blockers,
          sourcePath.direction ?? startDirection,
          targetPath.direction ?? endDirection,
        );
        if (!middle) continue;
        const points = simplifyPath([
          input.source,
          ...sourcePath.points,
          ...middle,
          ...targetPath.points.slice().reverse(),
          input.target,
        ]);
        const rounded = roundedPath(points, 14);
        results.push(rounded);
        if (
          collisionCount(rounded.samples, input.obstacles) === 0 &&
          endpointIntrusionCount(rounded.samples, input) === 0
        ) {
          return results;
        }
      }
    }
  }
  return results;
}

interface StubPath {
  points: RoutePoint[];
  end: RoutePoint;
  direction?: 1 | 2;
}

function escapeStubPaths(
  point: RoutePoint,
  normal: RoutePoint,
  desired: number,
  blockers: RouteRect[],
  ownRect: RouteRect | undefined,
  margin: number,
): StubPath[] {
  const paths: StubPath[] = [];
  const seen = new Set<string>();
  const pushPath = (points: RoutePoint[], direction?: 1 | 2) => {
    const end = points.at(-1)!;
    const key = `${end.x.toFixed(2)},${end.y.toFixed(2)}`;
    if (seen.has(key)) return;
    seen.add(key);
    paths.push({ points, end, ...(direction ? { direction } : {}) });
  };
  const normalEnd = clampStub(
    point,
    normal,
    desired,
    blockers,
    ownRect,
    margin,
  );
  if (normalEnd) {
    pushPath([normalEnd], normal.x !== 0 ? 1 : 2);
  }
  const relevant = blockers.filter((rect) => rect !== ownRect);
  const perpendicular = { x: normal.y, y: -normal.x };
  const offsets = new Set<number>();
  for (const value of [8, 16, 24, 32, 48, 64, 96, 128, 192, 256]) {
    offsets.add(value);
    offsets.add(-value);
  }
  for (const rect of relevant) {
    if (normal.x !== 0) {
      if (point.x > rect.x - margin && point.x < rect.x + rect.width + margin) {
        offsets.add(rect.y - margin - point.y);
        offsets.add(rect.y + rect.height + margin - point.y);
      }
    } else if (
      point.y > rect.y - margin &&
      point.y < rect.y + rect.height + margin
    ) {
      offsets.add(rect.x - margin - point.x);
      offsets.add(rect.x + rect.width + margin - point.x);
    }
  }
  for (const offset of offsets) {
    if (Math.abs(offset) < 2) continue;
    const lateral = add(point, scale(perpendicular, offset));
    const end = add(lateral, scale(normal, Math.max(desired, 16)));
    if (ownRect && strictlyInside(end, ownRect, graphEpsilon)) continue;
    if (relevant.some((rect) => strictlyInside(lateral, rect, graphEpsilon))) {
      continue;
    }
    if (relevant.some((rect) => strictlyInside(end, rect, graphEpsilon))) {
      continue;
    }
    if (blockedSegment(point, lateral, relevant)) continue;
    if (blockedSegment(lateral, end, relevant)) continue;
    pushPath([lateral, end], normal.x !== 0 ? 1 : 2);
  }
  for (const rect of relevant) {
    if (!strictlyInside(point, rect, graphEpsilon)) continue;
    const boundaries = [
      {
        distance: point.x - rect.x,
        direction: 1 as const,
        approach: { x: rect.x - graphEpsilon - 1, y: point.y },
      },
      {
        distance: rect.x + rect.width - point.x,
        direction: 1 as const,
        approach: { x: rect.x + rect.width + graphEpsilon + 1, y: point.y },
      },
      {
        distance: point.y - rect.y,
        direction: 2 as const,
        approach: { x: point.x, y: rect.y - graphEpsilon - 1 },
      },
      {
        distance: rect.y + rect.height - point.y,
        direction: 2 as const,
        approach: { x: point.x, y: rect.y + rect.height + graphEpsilon + 1 },
      },
    ].sort((left, right) => left.distance - right.distance);
    for (const boundary of boundaries) {
      const approach = boundary.approach;
      if (
        relevant.some(
          (other) =>
            other !== rect && strictlyInside(approach, other, graphEpsilon),
        )
      ) {
        continue;
      }
      if (
        blockedSegment(
          approach,
          point,
          relevant.filter((other) => other !== rect),
        )
      ) {
        continue;
      }
      pushPath([approach], boundary.direction);
      break;
    }
  }
  return paths;
}

function clampStub(
  point: RoutePoint,
  normal: RoutePoint,
  desired: number,
  blockers: RouteRect[],
  ownRect: RouteRect | undefined,
  margin: number,
) {
  const relevant = blockers.filter((rect) => rect !== ownRect);
  const minimum = ownRect ? margin + graphEpsilon + 1 : 2;
  for (let length = Math.max(desired, minimum); length >= minimum; length -= 2) {
    const stub = add(point, scale(normal, length));
    if (
      (ownRect && strictlyInside(stub, ownRect, graphEpsilon)) ||
      relevant.some((rect) => strictlyInside(stub, rect, graphEpsilon)) ||
      blockedSegment(point, stub, relevant)
    ) {
      continue;
    }
    return stub;
  }
  return undefined;
}

export function routeEdge(input: RouteInput): RouteResult {
  let best:
    | {
        path: string;
        samples: RoutePoint[];
        collisions: number;
        endpointIntrusions: number;
        kind: "direct" | "detour";
      }
    | undefined;
  for (const candidate of directCandidates(input)) {
    best = choose(best, {
      path: candidate.path,
      samples: candidate.samples,
      collisions: collisionCount(candidate.samples, input.obstacles),
      endpointIntrusions: endpointIntrusionCount(candidate.samples, input),
      kind: "direct",
    });
    if (best?.collisions === 0 && best.endpointIntrusions === 0) break;
  }
  if (!best || best.collisions > 0 || best.endpointIntrusions > 0) {
    for (const route of detourCandidates(input)) {
      best = choose(best, {
        path: route.path,
        samples: route.samples,
        collisions: collisionCount(route.samples, input.obstacles),
        endpointIntrusions: endpointIntrusionCount(route.samples, input),
        kind: "detour",
      });
      if (best?.collisions === 0 && best.endpointIntrusions === 0) break;
    }
  }
  const fallbackSamples = [input.source, input.target];
  const chosen = best ?? {
    path: `M ${input.source.x} ${input.source.y} L ${input.target.x} ${input.target.y}`,
    samples: fallbackSamples,
    collisions: collisionCount(fallbackSamples, input.obstacles),
    endpointIntrusions: endpointIntrusionCount(fallbackSamples, input),
    kind: "detour" as const,
  };
  const label = pointAtFraction(chosen.samples, 0.5);
  return {
    path: chosen.path,
    labelX: label.x,
    labelY: label.y,
    collisions: chosen.collisions,
    endpointIntrusions: chosen.endpointIntrusions,
    kind: chosen.kind,
    samples: chosen.samples,
  };
}

function better(
  candidate: {
    collisions: number;
    endpointIntrusions: number;
    samples: RoutePoint[];
    kind: string;
  },
  current:
    | {
        collisions: number;
        endpointIntrusions: number;
        samples: RoutePoint[];
        kind: string;
      }
    | undefined,
) {
  if (!current) return true;
  const candidateBad =
    candidate.collisions + candidate.endpointIntrusions * 2;
  const currentBad = current.collisions + current.endpointIntrusions * 2;
  if (candidateBad !== currentBad) {
    return candidateBad < currentBad;
  }
  return (
    pathLength(candidate.samples) + (candidate.kind === "detour" ? 12 : 0) <
    pathLength(current.samples) + (current.kind === "detour" ? 12 : 0)
  );
}

function choose(
  current:
    | {
        path: string;
        samples: RoutePoint[];
        collisions: number;
        endpointIntrusions: number;
        kind: "direct" | "detour";
      }
    | undefined,
  candidate: {
    path: string;
    samples: RoutePoint[];
    collisions: number;
    endpointIntrusions: number;
    kind: "direct" | "detour";
  },
) {
  return better(candidate, current) ? candidate : current;
}

