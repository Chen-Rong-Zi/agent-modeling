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
  obstacleIndex?: BoxIndex;
  handles: LabelBox[];
  handleIndex?: BoxIndex;
  placed: LabelBox[];
  placedIndex?: BoxIndex;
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

const gridCellSize = 64;

export class BoxIndex {
  private readonly cells = new Map<string, LabelBox[]>();

  constructor(private readonly cellSize = gridCellSize) {}

  add(box: LabelBox) {
    const left = Math.floor(box.left / this.cellSize);
    const right = Math.floor(box.right / this.cellSize);
    const top = Math.floor(box.top / this.cellSize);
    const bottom = Math.floor(box.bottom / this.cellSize);
    for (let x = left; x <= right; x++) {
      for (let y = top; y <= bottom; y++) {
        const key = `${x},${y}`;
        const bucket = this.cells.get(key);
        if (bucket) bucket.push(box);
        else this.cells.set(key, [box]);
      }
    }
  }

  query(box: LabelBox): LabelBox[] {
    const left = Math.floor(box.left / this.cellSize);
    const right = Math.floor(box.right / this.cellSize);
    const top = Math.floor(box.top / this.cellSize);
    const bottom = Math.floor(box.bottom / this.cellSize);
    const seen = new Set<LabelBox>();
    const result: LabelBox[] = [];
    for (let x = left; x <= right; x++) {
      for (let y = top; y <= bottom; y++) {
        const bucket = this.cells.get(`${x},${y}`);
        if (!bucket) continue;
        for (const candidate of bucket) {
          if (seen.has(candidate)) continue;
          seen.add(candidate);
          result.push(candidate);
        }
      }
    }
    return result;
  }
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
    const obstacles = request.obstacleIndex
      ? request.obstacleIndex.query(box)
      : request.obstacles;
    for (const obstacle of obstacles) {
      const area = overlapArea(box, obstacle);
      if (area > 0) {
        contentHits++;
        contentArea += area;
      }
    }
    let handleHits = 0;
    let handleArea = 0;
    const handles = request.handleIndex
      ? request.handleIndex.query(box)
      : request.handles;
    for (const handle of handles) {
      const area = overlapArea(box, handle);
      if (area > 0) {
        handleHits++;
        handleArea += area;
      }
    }
    let labelHits = 0;
    let labelArea = 0;
    const placed = request.placedIndex
      ? request.placedIndex.query(box)
      : request.placed;
    for (const placedBox of placed) {
      const area = overlapArea(box, placedBox);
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
  measure: SVGGElement;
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

interface MeasuredItem extends LabelItem {
  obstacles: LabelBox[];
  obstacleIndex: BoxIndex;
}

interface LabelOrderRun {
  order: MeasuredItem[];
  index: number;
  placed: LabelBox[];
  placedIndex: BoxIndex;
  results: { item: MeasuredItem; placement: LabelPlacement }[];
  score: number;
}

type LabelLayoutStage =
  | "init"
  | "init-wrappers"
  | "init-nodes"
  | "init-handles"
  | "measure"
  | "place"
  | "apply"
  | "stats"
  | "done";

export interface LabelLayoutJob {
  readonly total: number;
  step(budgetMs: number): {
    done: boolean;
    progress: number;
    result?: LabelLayoutResult;
  };
  finish(): LabelLayoutResult;
  cancel(): void;
}

function buildBoxIndex(boxes: LabelBox[]) {
  const index = new BoxIndex();
  for (const box of boxes) index.add(box);
  return index;
}

class IncrementalLabelLayout implements LabelLayoutJob {
  readonly total: number;
  private stage: LabelLayoutStage = "init";
  private cancelled = false;
  private readonly wrappers: SVGGElement[];
  private readonly measures: SVGGElement[];
  private readonly container: HTMLElement;
  private readonly zoom: number;
  private viewportBox: LabelBox | undefined;
  private nodeBoxes: LabelBox[] = [];
  private nodeElements: HTMLElement[] = [];
  private nodeIndex = new BoxIndex();
  private containers: boolean[] = [];
  private handleBoxes: LabelBox[] = [];
  private handleElements: HTMLElement[] = [];
  private handleIndex = new BoxIndex();
  private initIndex = 0;
  private items: MeasuredItem[] = [];
  private measureIndex = 0;
  private orders: LabelOrderRun[] = [];
  private best:
    | { item: MeasuredItem; placement: LabelPlacement }[]
    | undefined;
  private bestScore = Number.POSITIVE_INFINITY;
  private applyIndex = 0;
  private shifted = 0;
  private finalBoxes: LabelBox[] = [];
  private finalIndex = new BoxIndex();
  private finalIds = new Map<LabelBox, number>();
  private statsIndex = 0;
  private collisions = 0;
  private nodeOverlaps = 0;
  private result: LabelLayoutResult | undefined;

  constructor(container: HTMLElement, zoom: number) {
    this.container = container;
    this.zoom = zoom;
    const measures = [
      ...container.querySelectorAll<SVGGElement>(
        ".react-flow__edge-textwrapper",
      ),
    ];
    this.measures = measures;
    // Edge labels render inside an anchor group that carries the routed
    // label position; the text wrapper only holds the measured text box.
    // Placements must move the anchor, or every label snaps back to the
    // flow origin.
    this.wrappers = measures.map(
      (wrapper) =>
        wrapper.closest<SVGGElement>(".flow-edge-label-anchor") ?? wrapper,
    );
    this.total = this.wrappers.length;
  }

  cancel() {
    this.cancelled = true;
  }

  private initOne(wrapper: SVGGElement) {
    const current = wrapper.getAttribute("transform") ?? "";
    if (
      !wrapper.dataset.labelBase ||
      current !== wrapper.dataset.labelApplied
    ) {
      wrapper.dataset.labelBase = current;
    }
    const base = readTranslate(wrapper.dataset.labelBase);
    wrapper.setAttribute("transform", `translate(${base.x} ${base.y})`);
    delete wrapper.dataset.labelApplied;
  }

  private init() {
    if (!this.wrappers.length) {
      this.result = { labels: 0, collisions: 0, nodeOverlaps: 0, shifted: 0 };
      this.stage = "done";
      return;
    }
    this.stage = "init-wrappers";
  }

  private measureOne(
    wrapper: SVGGElement,
    measure: SVGGElement,
  ): MeasuredItem {
    const box = toBox(measure.getBoundingClientRect(), 0.5);
    const anchor = {
      x: (box.left + box.right) / 2,
      y: (box.top + box.bottom) / 2,
    };
    const matrix = measure.getScreenCTM();
    const scale = matrix
      ? Math.hypot(matrix.a, matrix.b) || this.zoom || 1
      : this.zoom || 1;
    const edgePoints = edgePointsFor(measure, box);
    const obstacles = contentObstacles(
      this.nodeBoxes,
      this.containers,
      anchor,
    );
    const obstacleIndex = new BoxIndex();
    for (const obstacle of obstacles) {
      obstacleIndex.add(obstacle);
    }
    return {
      measure,
      wrapper,
      base: readTranslate(wrapper.dataset.labelBase),
      box,
      anchor,
      scale,
      edgePoints,
      baseContentHits: baseContentHits(box, obstacles),
      obstacles,
      obstacleIndex,
    };
  }

  private startPlacing() {
    this.items.sort(
      (left, right) =>
        right.baseContentHits - left.baseContentHits ||
        left.box.top - right.box.top ||
        left.box.left - right.box.left,
    );
    this.orders = [
      {
        order: this.items,
        index: 0,
        placed: [],
        placedIndex: new BoxIndex(),
        results: [],
        score: 0,
      },
      {
        order: [...this.items].sort(
          (left, right) =>
            left.box.top - right.box.top || left.box.left - right.box.left,
        ),
        index: 0,
        placed: [],
        placedIndex: new BoxIndex(),
        results: [],
        score: 0,
      },
    ];
    this.stage = "place";
  }

  private placeOne(run: LabelOrderRun) {
    const item = run.order[run.index]!;
    const placement = placeLabel({
      base: item.box,
      anchor: item.anchor,
      obstacles: item.obstacles,
      obstacleIndex: item.obstacleIndex,
      handles: this.handleBoxes,
      handleIndex: this.handleIndex,
      placed: run.placed,
      placedIndex: run.placedIndex,
      edgePoints: item.edgePoints,
      viewport: this.viewportBox,
    });
    run.results.push({ item, placement });
    run.placed.push(placement.box);
    run.placedIndex.add(placement.box);
    run.score += placement.score;
    run.index++;
  }

  private startApplying() {
    for (const run of this.orders) {
      if (run.score < this.bestScore) {
        this.bestScore = run.score;
        this.best = run.results;
      }
    }
    this.applyIndex = 0;
    this.stage = "apply";
  }

  private startStats() {
    this.finalBoxes = this.items.map((item) =>
      toBox(item.measure.getBoundingClientRect(), 0.5),
    );
    this.finalIndex = new BoxIndex();
    this.finalIds = new Map();
    this.finalBoxes.forEach((box, index) => {
      this.finalIds.set(box, index);
      this.finalIndex.add(box);
    });
    this.statsIndex = 0;
    this.stage = "stats";
  }

  private finishResult() {
    this.result = {
      labels: this.wrappers.length,
      collisions: this.collisions,
      nodeOverlaps: this.nodeOverlaps,
      shifted: this.shifted,
    };
    this.stage = "done";
  }

  private advance() {
    switch (this.stage) {
      case "init-wrappers": {
        const wrapper = this.wrappers[this.initIndex];
        if (wrapper) {
          this.initOne(wrapper);
          this.initIndex++;
        }
        if (this.initIndex >= this.wrappers.length) {
          this.nodeElements = [
            ...this.container.querySelectorAll<HTMLElement>(
              ".react-flow__node",
            ),
          ];
          this.initIndex = 0;
          this.stage = "init-nodes";
        }
        return;
      }
      case "init-nodes": {
        const element = this.nodeElements[this.initIndex];
        if (element) {
          this.nodeBoxes.push(toBox(element.getBoundingClientRect()));
        }
        this.initIndex++;
        if (this.initIndex >= this.nodeElements.length) {
          this.containers = containerFlags(this.nodeBoxes);
          this.nodeIndex = buildBoxIndex(this.nodeBoxes);
          this.handleElements = [
            ...this.container.querySelectorAll<HTMLElement>(
              ".react-flow__handle",
            ),
          ];
          this.initIndex = 0;
          this.stage = "init-handles";
        }
        return;
      }
      case "init-handles": {
        const element = this.handleElements[this.initIndex];
        if (element) {
          this.handleBoxes.push(toBox(element.getBoundingClientRect(), 2));
        }
        this.initIndex++;
        if (this.initIndex >= this.handleElements.length) {
          this.viewportBox = toBox(
            this.container.getBoundingClientRect(),
            1,
          );
          this.handleIndex = buildBoxIndex(this.handleBoxes);
          this.stage = "measure";
        }
        return;
      }
      case "measure": {
        const wrapper = this.wrappers[this.measureIndex];
        if (!wrapper) {
          this.startPlacing();
          return;
        }
        this.items.push(
          this.measureOne(wrapper, this.measures[this.measureIndex]!),
        );
        this.measureIndex++;
        if (this.measureIndex >= this.wrappers.length) this.startPlacing();
        return;
      }
      case "place": {
        let placedSomething = false;
        for (const run of this.orders) {
          if (run.index >= run.order.length) continue;
          this.placeOne(run);
          placedSomething = true;
        }
        if (!placedSomething) this.startApplying();
        return;
      }
      case "apply": {
        const entry = this.best?.[this.applyIndex];
        if (!entry) {
          this.startStats();
          return;
        }
        if (applyPlacement(entry.placement, entry.item)) this.shifted++;
        this.applyIndex++;
        if (this.applyIndex >= (this.best?.length ?? 0)) this.startStats();
        return;
      }
      case "stats": {
        const box = this.finalBoxes[this.statsIndex];
        if (!box) {
          this.finishResult();
          return;
        }
        for (const other of this.finalIndex.query(box)) {
          if ((this.finalIds.get(other) ?? -1) > this.statsIndex) {
            if (overlaps(box, other)) this.collisions++;
          }
        }
        for (const node of this.nodeIndex.query(box)) {
          if (overlaps(box, node)) this.nodeOverlaps++;
        }
        this.statsIndex++;
        if (this.statsIndex >= this.finalBoxes.length) this.finishResult();
        return;
      }
      case "done":
        return;
    }
  }

  private progress() {
    if (this.stage === "done") return 1;
    if (!this.total) return 1;
    const measured = Math.min(this.measureIndex, this.total);
    const placed =
      this.orders.reduce((sum, run) => sum + run.index, 0) / 2;
    const applied = Math.min(this.applyIndex, this.total);
    const stats = Math.min(this.statsIndex, this.total);
    return Math.min(
      1,
      (measured * 0.4 + placed * 0.4 + applied * 0.05 + stats * 0.15) /
        this.total,
    );
  }

  step(budgetMs: number) {
    const deadline = Number.isFinite(budgetMs)
      ? performance.now() + budgetMs
      : Number.POSITIVE_INFINITY;
    if (!this.cancelled && this.stage === "init") this.init();
    while (
      !this.cancelled &&
      this.stage !== "done" &&
      performance.now() <= deadline
    ) {
      this.advance();
    }
    return {
      done: this.cancelled || this.stage === "done",
      progress: this.cancelled ? 1 : this.progress(),
      ...(this.result && this.stage === "done"
        ? { result: this.result }
        : {}),
    };
  }

  finish() {
    if (this.stage === "done" && this.result) return this.result;
    if (this.stage === "init") this.init();
    while (!this.cancelled && this.stage !== "done") this.advance();
    return (
      this.result ?? {
        labels: this.total,
        collisions: 0,
        nodeOverlaps: 0,
        shifted: 0,
      }
    );
  }
}

export function createLabelLayoutJob(
  container: HTMLElement,
  zoom = 1,
): LabelLayoutJob {
  return new IncrementalLabelLayout(container, zoom);
}

export function layoutEdgeLabels(
  container: HTMLElement,
  zoom = 1,
): LabelLayoutResult {
  return createLabelLayoutJob(container, zoom).finish();
}
