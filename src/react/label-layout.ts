export interface LabelBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LabelPoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
}

export interface LabelPlacementRequest {
  base: LabelBox;
  anchor: { x: number; y: number };
  obstacles: LabelBox[];
  handles: LabelBox[];
  placed: LabelBox[];
  edgePoints?: LabelPoint[];
  viewport?: LabelBox;
}

export interface LabelPlacement {
  dx: number;
  dy: number;
  box: LabelBox;
  score: number;
}

export interface LabelLayoutResult {
  labels: number;
  collisions: number;
  nodeOverlaps: number;
  shifted: number;
}

interface Offset {
  x: number;
  y: number;
}

const radii = [
  0, 6, 10, 14, 18, 24, 30, 36, 44, 52, 62, 74, 88, 104, 122, 144, 168,
  190,
];
const normalDistances = [14, 22, 32, 44, 60, 80, 104, 132, 160];
const fineDistance = 48;
const fineNormalDistance = 40;

function readTranslate(value: string | null | undefined): { x: number; y: number } {
  const match = /translate\(\s*([-\d.]+)(?:px)?[\s,]+([-\d.]+)(?:px)?\s*\)/.exec(
    value ?? "",
  );
  return match
    ? { x: Number(match[1]), y: Number(match[2]) }
    : { x: 0, y: 0 };
}

function toBox(rect: DOMRect, margin = 0): LabelBox {
  return {
    left: rect.left - margin,
    top: rect.top - margin,
    right: rect.right + margin,
    bottom: rect.bottom + margin,
  };
}

function overlaps(a: LabelBox, b: LabelBox) {
  return !(
    a.right <= b.left ||
    a.left >= b.right ||
    a.bottom <= b.top ||
    a.top >= b.bottom
  );
}

function overlapArea(a: LabelBox, b: LabelBox) {
  if (!overlaps(a, b)) return 0;
  return (
    (Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  );
}

function outsideArea(box: LabelBox, bounds: LabelBox) {
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  const insideWidth = Math.max(
    0,
    Math.min(box.right, bounds.right) - Math.max(box.left, bounds.left),
  );
  const insideHeight = Math.max(
    0,
    Math.min(box.bottom, bounds.bottom) - Math.max(box.top, bounds.top),
  );
  return width * height - insideWidth * insideHeight;
}

function shift(box: LabelBox, x: number, y: number): LabelBox {
  return {
    left: box.left + x,
    top: box.top + y,
    right: box.right + x,
    bottom: box.bottom + y,
  };
}

function containsPoint(box: LabelBox, x: number, y: number) {
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

function distanceToSegment(
  point: { x: number; y: number },
  start: { x: number; y: number },
  end: { x: number; y: number },
) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  const ratio = Math.max(
    0,
    Math.min(
      1,
      ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared,
    ),
  );
  return Math.hypot(
    point.x - (start.x + dx * ratio),
    point.y - (start.y + dy * ratio),
  );
}

function distanceToEdge(
  point: { x: number; y: number },
  edgePoints: LabelPoint[],
) {
  let best = Number.POSITIVE_INFINITY;
  for (let index = 1; index < edgePoints.length; index++) {
    best = Math.min(
      best,
      distanceToSegment(point, edgePoints[index - 1]!, edgePoints[index]!),
    );
  }
  return Number.isFinite(best) ? best : 0;
}

function containsBox(outer: LabelBox, inner: LabelBox) {
  return (
    inner.left >= outer.left - 1 &&
    inner.top >= outer.top - 1 &&
    inner.right <= outer.right + 1 &&
    inner.bottom <= outer.bottom + 1
  );
}

export function containerFlags(boxes: LabelBox[]): boolean[] {
  return boxes.map((outer, index) =>
    boxes.some(
      (inner, other) => other !== index && containsBox(outer, inner),
    ),
  );
}

function addOffset(list: Offset[], seen: Set<string>, x: number, y: number) {
  const roundedX = Math.round(x * 4) / 4;
  const roundedY = Math.round(y * 4) / 4;
  const key = `${roundedX}\0${roundedY}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push({ x: roundedX, y: roundedY });
}

function candidateOffsets(request: LabelPlacementRequest): Offset[] {
  const offsets: Offset[] = [];
  const seen = new Set<string>();
  addOffset(offsets, seen, 0, 0);
  for (let distance = 1; distance <= fineDistance; distance++) {
    addOffset(offsets, seen, 0, distance);
    addOffset(offsets, seen, 0, -distance);
    addOffset(offsets, seen, distance, 0);
    addOffset(offsets, seen, -distance, 0);
    const diagonal = distance * Math.SQRT1_2;
    addOffset(offsets, seen, diagonal, diagonal);
    addOffset(offsets, seen, diagonal, -diagonal);
    addOffset(offsets, seen, -diagonal, diagonal);
    addOffset(offsets, seen, -diagonal, -diagonal);
  }
  for (const radius of radii) {
    if (radius === 0) continue;
    for (let direction = 0; direction < 24; direction++) {
      const angle = (direction * Math.PI) / 12;
      addOffset(
        offsets,
        seen,
        Math.cos(angle) * radius,
        Math.sin(angle) * radius,
      );
    }
  }
  for (const point of request.edgePoints ?? []) {
    const alongX = point.x - request.anchor.x;
    const alongY = point.y - request.anchor.y;
    addOffset(offsets, seen, alongX, alongY);
    for (let distance = 1; distance <= fineNormalDistance; distance++) {
      addOffset(
        offsets,
        seen,
        alongX + point.nx * distance,
        alongY + point.ny * distance,
      );
      addOffset(
        offsets,
        seen,
        alongX - point.nx * distance,
        alongY - point.ny * distance,
      );
    }
    for (const distance of normalDistances) {
      addOffset(
        offsets,
        seen,
        alongX + point.nx * distance,
        alongY + point.ny * distance,
      );
      addOffset(
        offsets,
        seen,
        alongX - point.nx * distance,
        alongY - point.ny * distance,
      );
    }
  }
  return offsets;
}

export function placeLabel(request: LabelPlacementRequest): LabelPlacement {
  let best: LabelPlacement | undefined;
  for (const offset of candidateOffsets(request)) {
    const box = shift(request.base, offset.x, offset.y);
    let contentHits = 0;
    let contentArea = 0;
    for (const obstacle of request.obstacles) {
      const area = overlapArea(box, obstacle);
      if (area > 0) {
        contentHits++;
        contentArea += area;
      }
    }
    let handleHits = 0;
    let handleArea = 0;
    for (const handle of request.handles) {
      const area = overlapArea(box, handle);
      if (area > 0) {
        handleHits++;
        handleArea += area;
      }
    }
    let labelHits = 0;
    let labelArea = 0;
    for (const placed of request.placed) {
      const area = overlapArea(box, placed);
      if (area > 0) {
        labelHits++;
        labelArea += area;
      }
    }
    const outside = request.viewport
      ? outsideArea(box, request.viewport)
      : 0;
    const displacement = Math.hypot(offset.x, offset.y);
    const center = {
      x: (box.left + box.right) / 2,
      y: (box.top + box.bottom) / 2,
    };
    const edgeDistance = request.edgePoints?.length
      ? distanceToEdge(center, request.edgePoints)
      : 0;
    const score =
      contentHits * 1e9 +
      contentArea * 1e6 +
      handleHits * 1e8 +
      handleArea * 1e5 +
      labelHits * 1e7 +
      labelArea * 1e4 +
      edgeDistance * 4 +
      outside +
      displacement;
    if (!best || score < best.score) {
      best = {
        dx: offset.x,
        dy: offset.y,
        box,
        score,
      };
      if (score === 0) break;
    }
  }
  return (
    best ?? {
      dx: 0,
      dy: 0,
      box: request.base,
      score: 0,
    }
  );
}

interface LabelItem {
  wrapper: SVGGElement;
  base: { x: number; y: number };
  box: LabelBox;
  anchor: { x: number; y: number };
  scale: number;
  edgePoints: LabelPoint[];
  baseContentHits: number;
}

function edgePointsFor(wrapper: SVGGElement, box: LabelBox): LabelPoint[] {
  const group = wrapper.closest(".react-flow__edge");
  const path = group?.querySelector<SVGPathElement>(".react-flow__edge-path");
  if (!path) return [];
  const matrix = path.getScreenCTM();
  if (!matrix) return [];
  let length = 0;
  try {
    length = path.getTotalLength();
  } catch {
    return [];
  }
  if (!Number.isFinite(length) || length <= 0) return [];
  const points: LabelPoint[] = [];
  for (let step = 1; step <= 9; step++) {
    const fraction = step / 10;
    const local = path.getPointAtLength(length * fraction);
    const screen = new DOMPoint(local.x, local.y).matrixTransform(matrix);
    const before = path.getPointAtLength(length * Math.max(0, fraction - 0.01));
    const after = path.getPointAtLength(length * Math.min(1, fraction + 0.01));
    const beforeScreen = new DOMPoint(before.x, before.y).matrixTransform(matrix);
    const afterScreen = new DOMPoint(after.x, after.y).matrixTransform(matrix);
    const tangentX = afterScreen.x - beforeScreen.x;
    const tangentY = afterScreen.y - beforeScreen.y;
    const magnitude = Math.hypot(tangentX, tangentY) || 1;
    points.push({
      x: screen.x,
      y: screen.y,
      nx: -tangentY / magnitude,
      ny: tangentX / magnitude,
    });
  }
  return points;
}

function contentObstacles(
  boxes: LabelBox[],
  containers: boolean[],
  anchor: { x: number; y: number },
): LabelBox[] {
  return boxes.filter(
    (box, index) =>
      !(containers[index] && containsPoint(box, anchor.x, anchor.y)),
  );
}

function baseContentHits(box: LabelBox, obstacles: LabelBox[]) {
  return obstacles.filter((obstacle) => overlaps(box, obstacle)).length;
}

function applyPlacement(result: LabelPlacement, item: LabelItem) {
  if (Math.abs(result.dx) < 0.25 && Math.abs(result.dy) < 0.25) {
    return false;
  }
  const scale = item.scale || 1;
  item.wrapper.setAttribute(
    "transform",
    `translate(${item.base.x + result.dx / scale} ${
      item.base.y + result.dy / scale
    })`,
  );
  item.wrapper.dataset.labelApplied = item.wrapper.getAttribute("transform") ?? "";
  return true;
}

function totalScore(placements: LabelPlacement[]) {
  return placements.reduce((sum, placement) => sum + placement.score, 0);
}

export function layoutEdgeLabels(
  container: HTMLElement,
  zoom = 1,
): LabelLayoutResult {
  const wrappers = [
    ...container.querySelectorAll<SVGGElement>(".react-flow__edge-textwrapper"),
  ];
  for (const wrapper of wrappers) {
    const current = wrapper.getAttribute("transform") ?? "";
    if (!wrapper.dataset.labelBase || current !== wrapper.dataset.labelApplied) {
      wrapper.dataset.labelBase = current;
    }
    const base = readTranslate(wrapper.dataset.labelBase);
    wrapper.setAttribute("transform", `translate(${base.x} ${base.y})`);
    delete wrapper.dataset.labelApplied;
  }
  if (!wrappers.length) {
    return { labels: 0, collisions: 0, nodeOverlaps: 0, shifted: 0 };
  }
  const viewportBox = toBox(container.getBoundingClientRect(), 1);
  const nodeElements = [
    ...container.querySelectorAll<HTMLElement>(".react-flow__node"),
  ];
  const nodeBoxes = nodeElements.map((element) => toBox(element.getBoundingClientRect()));
  const containers = containerFlags(nodeBoxes);
  const handleBoxes = [
    ...container.querySelectorAll<HTMLElement>(".react-flow__handle"),
  ].map((element) => toBox(element.getBoundingClientRect(), 2));
  const items: LabelItem[] = wrappers
    .map((wrapper) => {
      const box = toBox(wrapper.getBoundingClientRect(), 0.5);
      const anchor = {
        x: (box.left + box.right) / 2,
        y: (box.top + box.bottom) / 2,
      };
      const matrix = wrapper.getScreenCTM();
      const scale = matrix
        ? Math.hypot(matrix.a, matrix.b) || zoom || 1
        : zoom || 1;
      const edgePoints = edgePointsFor(wrapper, box);
      const obstacles = contentObstacles(nodeBoxes, containers, anchor);
      return {
        wrapper,
        base: readTranslate(wrapper.dataset.labelBase),
        box,
        anchor,
        scale,
        edgePoints,
        baseContentHits: baseContentHits(box, obstacles),
      };
    })
    .sort(
      (left, right) =>
        right.baseContentHits - left.baseContentHits ||
        left.box.top - right.box.top ||
        left.box.left - right.box.left,
    );

  const orders = [
    items,
    [...items].sort(
      (left, right) =>
        left.box.top - right.box.top || left.box.left - right.box.left,
    ),
  ];
  let best:
    | { item: LabelItem; placement: LabelPlacement }[]
    | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const order of orders) {
    const placed: LabelBox[] = [];
    const results: { item: LabelItem; placement: LabelPlacement }[] = [];
    for (const item of order) {
      const obstacles = contentObstacles(
        nodeBoxes,
        containers,
        item.anchor,
      );
      const placement = placeLabel({
        base: item.box,
        anchor: item.anchor,
        obstacles,
        handles: handleBoxes,
        placed,
        edgePoints: item.edgePoints,
        viewport: viewportBox,
      });
      results.push({ item, placement });
      placed.push(placement.box);
    }
    const score = totalScore(results.map((result) => result.placement));
    if (score < bestScore) {
      bestScore = score;
      best = results;
    }
  }

  let shifted = 0;
  for (const { item, placement } of best ?? []) {
    if (applyPlacement(placement, item)) shifted++;
  }

  const finalBoxes = items.map((item) =>
    toBox(item.wrapper.getBoundingClientRect(), 0.5),
  );
  let collisions = 0;
  for (let index = 0; index < finalBoxes.length; index++) {
    for (let other = index + 1; other < finalBoxes.length; other++) {
      if (overlaps(finalBoxes[index]!, finalBoxes[other]!)) collisions++;
    }
  }
  const nodeOverlaps = finalBoxes.reduce(
    (sum, box) =>
      sum + nodeBoxes.filter((node) => overlaps(box, node)).length,
    0,
  );
  return { labels: wrappers.length, collisions, nodeOverlaps, shifted };
}
