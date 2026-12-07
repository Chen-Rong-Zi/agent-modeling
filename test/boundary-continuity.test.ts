import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseModel } from "../src/model.js";
import { deriveScene, initialViewState } from "../src/view.js";
import {
  makeEdges,
  makeNodes,
  type NodeOffsets,
} from "../src/react/mapping.js";
import { collisionCount, routeEdge } from "../src/react/edge-routing.js";

function load(file: string) {
  const parsed = parseModel(readFileSync(file, "utf8"));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed;
}

function expandedScene(parsed: ReturnType<typeof load>) {
  const state = initialViewState();
  for (const id of parsed.index.modules.keys()) state.expandedModules.add(id);
  return deriveScene(parsed.model, state, {
    dataBands: false,
    geometry: false,
  });
}

type Rect = { x: number; y: number; width: number; height: number };
type Handle = {
  side: string;
  left: number;
  top: number;
  boundary?: { x: number; y: number };
};

function anchor(rect: Rect, handle: Handle) {
  if (handle.boundary) {
    return { x: rect.x + handle.boundary.x, y: rect.y + handle.boundary.y };
  }
  const offset = 11;
  if (handle.side === "left") return { x: rect.x - offset, y: rect.y + handle.top };
  if (handle.side === "right") {
    return { x: rect.x + rect.width + offset, y: rect.y + handle.top };
  }
  if (handle.side === "top") return { x: rect.x + handle.left, y: rect.y - offset };
  return { x: rect.x + handle.left, y: rect.y + rect.height + offset };
}

function boundaryPorts(
  parsed: ReturnType<typeof load>,
  offsets: NodeOffsets = {},
) {
  const scene = expandedScene(parsed);
  const nodes = makeNodes(scene, parsed.index, offsets);
  const byNode = new Map(nodes.map((node) => [node.id, node]));
  const edges = makeEdges(
    scene,
    parsed.index,
    "bezier",
    undefined,
    true,
    offsets,
  );
  const ports = new Map<
    string,
    {
      edge: string;
      kind: string;
      role: "source" | "target";
      handle: string;
      anchor: { x: number; y: number };
    }[]
  >();
  const add = (
    port: string | undefined,
    entry: {
      edge: string;
      kind: string;
      role: "source" | "target";
      handle: string;
      anchor?: { x: number; y: number };
    },
  ) => {
    const anchor = entry.anchor;
    if (!port || !anchor) return;
    const list = ports.get(port) ?? [];
    list.push({ ...entry, anchor });
    ports.set(port, list);
  };
  for (const edge of edges) {
    add(edge.data?.sourceBoundaryPort, {
      edge: edge.id,
      kind: edge.data?.segmentKind ?? "",
      role: "source",
      handle: edge.sourceHandle ?? "",
      anchor: edge.data?.sourceBoundaryAnchor,
    });
    add(edge.data?.targetBoundaryPort, {
      edge: edge.id,
      kind: edge.data?.segmentKind ?? "",
      role: "target",
      handle: edge.targetHandle ?? "",
      anchor: edge.data?.targetBoundaryAnchor,
    });
  }
  return { edges, nodes, byNode, ports };
}

function assertBoundaryContinuity(
  label: string,
  parsed: ReturnType<typeof load>,
  offsets: NodeOffsets = {},
) {
  const { edges, byNode, ports } = boundaryPorts(parsed, offsets);
  assert.ok(ports.size > 0, `${label}: boundary ports exist`);
  for (const [port, list] of ports) {
    assert.ok(list.length >= 2, `${label}: ${port} joins at least two segments`);
    const first = list[0]!;
    for (const entry of list.slice(1)) {
      const distance = Math.hypot(
        first.anchor.x - entry.anchor.x,
        first.anchor.y - entry.anchor.y,
      );
      assert.ok(
        distance <= 0.5,
        `${label}: ${port} segments ${first.edge}/${entry.edge} meet within 0.5px (${distance})`,
      );
    }
    const kinds = new Set(list.map((entry) => entry.kind));
    assert.ok(
      kinds.has("trunk") &&
        (kinds.has("source-binding") || kinds.has("target-binding")),
      `${label}: ${port} joins an internal binding to an external trunk`,
    );
  }
  for (const edge of edges) {
    if (!edge.data?.sourceBoundaryPort && !edge.data?.targetBoundaryPort) {
      continue;
    }
    const source = byNode.get(edge.source);
    const target = byNode.get(edge.target);
    assert.ok(source && target, `${label}: ${edge.id} endpoints exist`);
    const sourceHandle = source!.data.handles.find(
      (handle) => handle.id === edge.sourceHandle,
    )!;
    const targetHandle = target!.data.handles.find(
      (handle) => handle.id === edge.targetHandle,
    )!;
    const route = routeEdge({
      source: anchor(edge.data!.sourceRect!, sourceHandle),
      target: anchor(edge.data!.targetRect!, targetHandle),
      sourceSide: edge.data!.sourceSide,
      targetSide: edge.data!.targetSide,
      obstacles: edge.data!.obstacles,
      sourceRect: edge.data!.sourceRect,
      targetRect: edge.data!.targetRect,
    });
    assert.equal(
      collisionCount(route.samples, edge.data!.obstacles),
      0,
      `${label}: ${edge.id} avoids non-endpoint modules`,
    );
    assert.equal(
      route.endpointIntrusions,
      0,
      `${label}: ${edge.id} never re-enters its own endpoint`,
    );
  }
  return { edges, ports };
}

const login = load("model/login-system.json");
const defaultModel = load("test/fixtures/viewer-system.json");

test("login boundary ports join internal bindings to external trunks without a gap", () => {
  const initial = assertBoundaryContinuity("login-initial", login);
  assert.equal(initial.ports.size, 25);
  assert.equal(initial.edges.length, 51);
  assertBoundaryContinuity("login-parent-drag", login, {
    "module:auth-service": { x: -63.327, y: -37.9962 },
  });
  assertBoundaryContinuity("login-child-drag", login, {
    "module:decode-cookie": { x: 63.33, y: 37.996 },
  });
  assertBoundaryContinuity("login-reload", login);
});

test("default model boundary ports stay continuous across drags", () => {
  const initial = assertBoundaryContinuity("default-initial", defaultModel);
  assert.equal(initial.ports.size, 23);
  assertBoundaryContinuity("default-parent-drag", defaultModel, {
    "module:parse-model": { x: -30, y: -18 },
  });
  assertBoundaryContinuity("default-child-drag", defaultModel, {
    "module:json-decoder": { x: 30, y: 18 },
  });
});

test("boundary handle ids stay stable across parent and child drags", () => {
  const baseline = new Map(
    boundaryPorts(login).edges.map((edge) => [edge.id, edge]),
  );
  for (const offsets of [
    { "module:auth-service": { x: -63.327, y: -37.9962 } },
    { "module:decode-cookie": { x: 63.33, y: 37.996 } },
  ] as NodeOffsets[]) {
    for (const edge of boundaryPorts(login, offsets).edges) {
      const before = baseline.get(edge.id);
      if (!before) continue;
      if (edge.data?.sourceBoundaryPort) {
        assert.equal(
          edge.sourceHandle,
          before.sourceHandle,
          `${edge.id}: source boundary handle id stays stable`,
        );
      }
      if (edge.data?.targetBoundaryPort) {
        assert.equal(
          edge.targetHandle,
          before.targetHandle,
          `${edge.id}: target boundary handle id stays stable`,
        );
      }
    }
  }
});

test("a cross-boundary flow with a different data identity is rejected", () => {
  const model = {
    id: "boundary",
    root: {
      id: "root",
      name: "root",
      children: [
        {
          id: "container",
          name: "container",
          ports: [
            {
              id: "out",
              direction: "out",
              data: "a",
              bind: [["child", "out"]],
            },
          ],
          children: [
            {
              id: "child",
              name: "child",
              ports: [{ id: "out", direction: "out", data: "a" }],
            },
          ],
        },
        {
          id: "consumer",
          name: "consumer",
          ports: [{ id: "in", direction: "in", data: "a" }],
        },
      ],
    },
    data: [
      { id: "a", name: "a" },
      { id: "b", name: "b" },
    ],
    connections: [
      { data: "b", from: ["container", "out"], to: [["consumer", "in"]] },
    ],
  };
  const result = parseModel(JSON.stringify(model));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.issues.some((issue) =>
        issue.message.includes("Connection data does not match source interface"),
      ),
      JSON.stringify(result.issues),
    );
  }
});
