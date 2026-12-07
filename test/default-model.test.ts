import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseModel } from "../src/model.js";
import { deriveScene, initialViewState } from "../src/view.js";
import { makeEdges, makeNodes } from "../src/react/mapping.js";

const parsed = parseModel(readFileSync("model/system.json", "utf8"));
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
const { model, index } = parsed;

test("merged default model exposes the trip cash advance graph", () => {
  assert.equal(model.id, "trip-cash-advance");
  assert.deepEqual(
    model.root.children?.map((child) => child.id),
    [
      "shared-master-data",
      "trip-application",
      "cash-advance-application",
      "cash-advance-repayment",
      "external-integrations",
      "persistence-config",
    ],
  );
  assert.equal(index.modules.size, 74);
  assert.equal(index.dataElements.size, 65);
  assert.equal(model.connections.length, 85);
  assert.equal(index.flowChains.size, 78);
  assert.equal(
    [...index.flowChains.values()].filter((chain) => chain.connected).length,
    78,
  );
});

test("merged default model maps collapsed and fully expanded scenes", () => {
  for (const expanded of [false, true]) {
    const state = initialViewState();
    if (expanded) {
      for (const [id, module] of index.modules) {
        if (module.children?.length) state.expandedModules.add(id);
      }
    }
    const scene = deriveScene(model, state, {
      dataBands: false,
      geometry: false,
    });
    const nodes = makeNodes(scene, index);
    const edges = makeEdges(scene, index, "bezier", undefined, true);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    assert.equal(nodes.length, expanded ? 73 : 6);
    assert.equal(edges.length, expanded ? 237 : 76);
    for (const edge of edges) {
      const source = byId.get(edge.source);
      const target = byId.get(edge.target);
      assert.ok(source && target, `${edge.id}: endpoints exist`);
      assert.ok(
        source!.data.handles.some((handle) => handle.id === edge.sourceHandle),
        `${edge.id}: source handle exists`,
      );
      assert.ok(
        target!.data.handles.some((handle) => handle.id === edge.targetHandle),
        `${edge.id}: target handle exists`,
      );
    }
  }
});
