import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MarkerType } from "@xyflow/react";
import { parseModel } from "../src/model.js";
import { deriveScene, initialViewState } from "../src/view.js";
import {
  makeEdges,
  makeNodes,
  viewportForBox,
} from "../src/react/mapping.js";

const parsed = parseModel(readFileSync("model/system.json", "utf8"));
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
const scene = deriveScene(parsed.model, initialViewState());
const nodes = makeNodes(scene, parsed.index);
const edges = makeEdges(scene, parsed.index);

test("native mapping keeps real data bands and geometry but renders module-only nodes", () => {
  assert.ok(scene.data.length > 0, "data band objects exist");
  assert.ok(scene.geometry, "default scene includes route geometry");
  assert.ok(scene.geometry!.edges.length > 0, "geometry has route edges");
  assert.ok(
    scene.geometry!.fallbacks.length > 0,
    "dense band layout records deterministic fallback routes",
  );
  assert.ok(nodes.some((node) => node.type === "module"));
  assert.ok(
    nodes.every((node) => node.id !== "__route_anchor__"),
    "the detached route anchor compatibility node is gone",
  );
  assert.ok(
    nodes.every((node) => node.type === "module"),
    "React Flow nodes stay module-only even though data band objects exist",
  );
  assert.ok(
    nodes.every((node) => node.draggable === true),
    "modules and submodules stay draggable in the read-only viewer",
  );
  assert.ok(
    nodes.every(
      (node) =>
        !node.className?.includes("nodrag") && !node.className?.includes("nopan"),
    ),
    "node classes do not opt out of native React Flow dragging",
  );
});

test("default geometry keeps endpoints on module boundaries and avoids module cards", () => {
  const rectangles = scene.modules.map((module) => ({
    id: module.id,
    x: module.x,
    y: module.y + 48,
    width: module.width,
    height: module.height,
  }));
  const penetrates = (
    a: { x: number; y: number },
    b: { x: number; y: number },
    rect: (typeof rectangles)[number],
  ) => a.x === b.x
    ? a.x > rect.x && a.x < rect.x + rect.width &&
      Math.min(a.y, b.y) < rect.y + rect.height &&
      Math.max(a.y, b.y) > rect.y
    : a.y > rect.y && a.y < rect.y + rect.height &&
      Math.min(a.x, b.x) < rect.x + rect.width &&
      Math.max(a.x, b.x) > rect.x;
  for (const edge of scene.geometry!.edges) {
    for (const rect of rectangles) {
      assert.equal(
        penetrates(edge.a, edge.b, rect),
        false,
        `${edge.flowId}/${edge.dataId} does not enter module ${rect.id}`,
      );
    }
  }
  for (const route of scene.routes) {
    for (const endpoint of [route.from, ...route.to]) {
      const module = scene.modules.find((item) => item.id === endpoint.moduleId);
      assert.ok(module && endpoint.point, `${route.flowId}: endpoint module is positioned`);
      const top = module!.y + 48;
      assert.ok(
        endpoint.point!.x === module!.x ||
          endpoint.point!.x === module!.x + module!.width,
        `${route.flowId}: ${endpoint.moduleId} endpoint stays on a module boundary`,
      );
      assert.ok(
        endpoint.point!.y >= top && endpoint.point!.y <= top + module!.height,
        `${route.flowId}: ${endpoint.moduleId} endpoint stays on the node edge`,
      );
    }
  }
});

test("fallback endpoints land on the rendered source and target handles", () => {
  const anchors = nodes.flatMap((node) =>
    node.data.handles.map((handle) => ({
      role: handle.role,
      x:
        handle.side === "left"
          ? node.position.x
          : handle.side === "right"
            ? node.position.x + (node.width ?? 0)
            : node.position.x + handle.left,
      y:
        handle.side === "top"
          ? node.position.y
          : handle.side === "bottom"
            ? node.position.y + (node.height ?? 0)
            : node.position.y + handle.top,
    })),
  );
  for (const fallback of scene.geometry!.fallbacks) {
    const routed = scene.geometry!.edges.filter(
      (edge) =>
        edge.flowId === fallback.flowId &&
        edge.dataId === fallback.dataId &&
        edge.regionId === fallback.regionId,
    );
    assert.ok(routed.length > 0, `${fallback.flowId}/${fallback.dataId}: routed edges exist`);
    for (const [point, role] of [
      [routed[0]!.a, "source"],
      [routed.at(-1)!.b, "target"],
    ] as const) {
      const nearest = Math.min(
        ...anchors
          .filter((anchor) => anchor.role === role)
          .map((anchor) => Math.hypot(anchor.x - point.x, anchor.y - point.y)),
      );
      assert.ok(
        nearest <= 1,
        `${fallback.flowId}/${fallback.dataId}: ${role} endpoint aligns with a rendered ${role} handle`,
      );
    }
  }
});

test("every flow edge starts and ends at a declared source/target handle", () => {
  assert.ok(edges.length > 0);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const edge of edges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    assert.ok(source, `${edge.id}: source node exists`);
    assert.ok(target, `${edge.id}: target node exists`);
    const sourceHandles = source.data.handles;
    const targetHandles = target.data.handles;
    const sourceHandle = sourceHandles.find(
      (handle) => handle.id === edge.sourceHandle,
    );
    const targetHandle = targetHandles.find(
      (handle) => handle.id === edge.targetHandle,
    );
    assert.ok(sourceHandle, `${edge.id}: source handle is rendered`);
    assert.ok(targetHandle, `${edge.id}: target handle is rendered`);
    assert.equal(sourceHandle.role, "source");
    assert.equal(targetHandle.role, "target");
    assert.ok(
      ["left", "right", "top", "bottom"].includes(sourceHandle.side),
      `${edge.id}: source handle sits on a node boundary side`,
    );
    assert.ok(
      ["left", "right", "top", "bottom"].includes(targetHandle.side),
      `${edge.id}: target handle sits on a node boundary side`,
    );
  }
});

test("module handles stay inside their node bounds and use native React Flow markers", () => {
  for (const node of nodes) {
    if (node.type !== "module") continue;
    for (const handle of node.data.handles) {
      assert.ok(
        handle.top >= 0 && handle.top <= node.height!,
        `${node.id}/${handle.id}: handle top stays inside the node`,
      );
      assert.ok(
        handle.left >= 0 && handle.left <= node.width!,
        `${node.id}/${handle.id}: handle left stays inside the node`,
      );
    }
  }
  for (const edge of edges) {
    assert.equal(edge.type, "dataFlow", `${edge.id}: official BaseEdge/EdgeText flow`);
    assert.equal(edge.data?.variant, "bezier", `${edge.id}: default curved path`);
    assert.ok(
      edge.markerEnd &&
        typeof edge.markerEnd === "object" &&
        edge.markerEnd.type === MarkerType.ArrowClosed,
    );
    assert.ok(
      typeof edge.label === "string" && edge.label.length > 0,
      `${edge.id}: data identity is rendered as an edge label`,
    );
    assert.equal(edge.labelShowBg, true, `${edge.id}: label has a light background`);
    assert.ok(edge.labelStyle && edge.labelBgStyle, `${edge.id}: label styles are present`);
  }
});

test("every official edge variant keeps both endpoints on declared handles", () => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const variant of ["straight", "bezier", "smoothstep"] as const) {
    const variantEdges = makeEdges(scene, parsed.index, variant);
    assert.equal(variantEdges.length, edges.length, `${variant}: same edge count`);
    for (const edge of variantEdges) {
      assert.equal(edge.type, "dataFlow");
      assert.equal(edge.data?.variant, variant);
      const source = byId.get(edge.source);
      const target = byId.get(edge.target);
      assert.ok(source, `${variant}/${edge.id}: source node exists`);
      assert.ok(target, `${variant}/${edge.id}: target node exists`);
      assert.ok(
        source!.data.handles.some((handle) => handle.id === edge.sourceHandle),
        `${variant}/${edge.id}: source handle is rendered`,
      );
      assert.ok(
        target!.data.handles.some((handle) => handle.id === edge.targetHandle),
        `${variant}/${edge.id}: target handle is rendered`,
      );
      assert.ok(
        typeof edge.label === "string" && edge.label.length > 0,
        `${variant}/${edge.id}: data label survives variant changes`,
      );
    }
  }
});

test("viewBox camera conversion preserves the centered React Flow viewport", () => {
  assert.deepEqual(viewportForBox("0 0 100 50", 200, 200), {
    x: 0,
    y: 50,
    zoom: 2,
  });
  assert.deepEqual(viewportForBox("10 20 100 100", 400, 200), {
    x: 80,
    y: -40,
    zoom: 2,
  });
  assert.equal(viewportForBox("bad box", 100, 100), undefined);
});
