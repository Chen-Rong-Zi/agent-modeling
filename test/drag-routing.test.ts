import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDragEdges,
  routeDraggedEdge,
} from "../src/react/drag-routing.js";
import type { RoutePoint } from "../src/react/edge-routing.js";
import type { FlowEdge } from "../src/react/types.js";

function edge(id: string, source: string, target: string): FlowEdge {
  return {
    id,
    source,
    target,
    type: "dataFlow",
    data: {
      kind: "flow",
      routeIndex: 0,
      segmentKind: "trunk",
      dataId: "data",
      scopeId: "scope",
      endpoint: ["source", "target"],
      role: "source",
      flowId: "flow",
      variant: "bezier",
      labelOffset: { x: 0, y: 0 },
      sourceSide: "right",
      targetSide: "left",
      obstacles: [],
      highlighted: false,
      dimmed: false,
      labelVisible: true,
      sourceHandle: "out",
      targetHandle: "in",
    },
  };
}

function numbers(path: string) {
  return [...path.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) =>
    Number(match[0]),
  );
}

test("drag routing moves one endpoint without rerouting the fixed side", () => {
  const base: RoutePoint[] = [
    { x: 0, y: 0 },
    { x: 50, y: 0 },
    { x: 100, y: 0 },
  ];
  const route = routeDraggedEdge({
    base,
    sourceMoved: true,
    targetMoved: false,
    delta: { x: 0, y: 40 },
    obstacles: [],
    movedModuleIds: new Set(["source"]),
  });
  assert.ok(route);
  const values = numbers(route!.path);
  assert.deepEqual(values.slice(0, 2), [0, 40]);
  assert.deepEqual(values.slice(-2), [100, 0]);
});

test("drag routing translates a wholly moved edge rigidly", () => {
  const base: RoutePoint[] = [
    { x: 0, y: 0 },
    { x: 50, y: 20 },
    { x: 100, y: 0 },
  ];
  const route = routeDraggedEdge({
    base,
    sourceMoved: true,
    targetMoved: true,
    delta: { x: 12, y: -8 },
    obstacles: [],
    movedModuleIds: new Set(["source", "target"]),
  });
  assert.ok(route);
  const values = numbers(route!.path);
  assert.deepEqual(values.slice(0, 2), [12, -8]);
  assert.deepEqual(values.slice(-2), [112, -8]);
});

test("drag edge building leaves unaffected edges and object identities intact", () => {
  const moved = edge("moved", "module:source", "module:outside");
  const untouched = edge("untouched", "module:a", "module:b");
  const geometry = new Map<string, RoutePoint[]>([
    ["moved", [{ x: 0, y: 0 }, { x: 50, y: 0 }]],
  ]);
  const result = buildDragEdges({
    baseEdges: [moved, untouched],
    affectedEdgeIds: new Set(["moved"]),
    movedModuleIds: new Set(["source"]),
    delta: { x: 4, y: 6 },
    baseGeometry: geometry,
    activeChainId: undefined,
    queryActive: false,
  });
  assert.ok(result[0]!.data?.dragPath);
  assert.equal(result[1], untouched);
});

test("a nested endpoint that overflows its ancestor is not checked as an obstacle edge", () => {
  const stats = {
    ok: 0,
    fail: 0,
    best: 0,
    bestScore: Number.POSITIVE_INFINITY,
    rejections: [] as unknown[],
  };
  (
    globalThis as unknown as { __dragRouteStats: typeof stats }
  ).__dragRouteStats = stats;
  try {
    const route = routeDraggedEdge({
      base: [
        { x: 20, y: 80 },
        { x: 70, y: 80 },
        { x: 90, y: 80 },
      ],
      sourceMoved: false,
      targetMoved: true,
      delta: { x: 10, y: 0 },
      obstacles: [],
      movedModuleIds: new Set(["target"]),
      sourceRect: { x: 0, y: 0, width: 200, height: 200 },
      targetRect: { x: 90, y: 40, width: 120, height: 80 },
      sourceSide: "right",
      targetSide: "left",
    });
    assert.ok(route);
    assert.equal(stats.best, 0);
    const values = numbers(route!.path);
    assert.deepEqual(values.slice(-2), [100, 80]);
  } finally {
    delete (
      globalThis as unknown as { __dragRouteStats?: typeof stats }
    ).__dragRouteStats;
  }
});
