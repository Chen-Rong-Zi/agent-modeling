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

test("native mapping uses module-only nodes with no route anchor or data band", () => {
  assert.ok(nodes.some((node) => node.type === "module"));
  assert.ok(
    nodes.every((node) => node.id !== "__route_anchor__"),
    "the detached route anchor compatibility node is gone",
  );
  assert.ok(
    nodes.every((node) => node.type === "module"),
    "React Flow nodes represent modules only",
  );
  assert.ok(
    nodes.every(
      (node) =>
        node.className?.includes("nopan") &&
        node.className.includes("nodrag"),
    ),
    "read-only nodes opt out of pane pan and node drag",
  );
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
      ["left", "right"].includes(sourceHandle.side),
      `${edge.id}: source handle sits on a node boundary side`,
    );
    assert.ok(
      ["left", "right"].includes(targetHandle.side),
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
    }
  }
  for (const edge of edges) {
    assert.equal(edge.type, "dataFlow", `${edge.id}: official BaseEdge/EdgeText flow`);
    assert.equal(edge.data?.variant, "bezier", `${edge.id}: default bezier path`);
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
