import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseModel } from "../src/model.js";
import { deriveScene, initialViewState, type SceneModule } from "../src/view.js";
import { overlaps, type Segment } from "./route-geometry.js";

for (const fixture of ["shared-output", "internal-through-card", "direct-through-card"]) {
  for (const reverse of [false, true]) test(`${fixture}: all binding/connector segments avoid cards and duplicate runs (reverse=${reverse})`, () => {
    const parsed = parseModel(readFileSync(`test/fixtures/${fixture}.json`, "utf8"));
    assert.ok(parsed.ok);
    const model = parsed.model;
    if (reverse) model.root.children!.reverse();
    const state = initialViewState();
    state.expandedModules = new Set(["b", "observer"]);
    const scene = deriveScene(model, state);
    const edges = scene.geometry!.edges;
    assert.ok(edges.length);
    const lines: Segment[] = edges.map(e => ({ id: e.dataId, x1: e.a.x, y1: e.a.y, x2: e.b.x, y2: e.b.y }));
    assert.deepEqual(overlaps(lines), []);
    const cards: SceneModule[] = [];
    const visit = (m: SceneModule) => { if (!m.children.length) cards.push(m); m.children.forEach(visit); };
    scene.modules.forEach(visit);
    for (const edge of edges) for (const card of cards) {
      const hit = edge.a.x === edge.b.x
        ? edge.a.x > card.x && edge.a.x < card.x + card.width && Math.max(edge.a.y,edge.b.y) > card.y+48 && Math.min(edge.a.y,edge.b.y) < card.y+48+card.height
        : edge.a.y > card.y+48 && edge.a.y < card.y+48+card.height && Math.max(edge.a.x,edge.b.x) > card.x && Math.min(edge.a.x,edge.b.x) < card.x+card.width;
      assert.ok(!hit, `${edge.dataId} enters unrelated ${card.id}`);
    }
    for (const [routeIndex, route] of scene.routes.entries()) {
      const refs = edges.flatMap(e => e.references).filter(r => r.routeIndex === routeIndex);
      for (const endpoint of [route.from, ...route.to]) assert.ok(refs.some(r => r.endpoint.join("/") === endpoint.original.join("/")), `lost endpoint ${endpoint.original}`);
    }
    if (fixture !== "direct-through-card") {
      const shared = edges.filter(e => e.dataId === "request" && new Set(e.references.map(r => r.routeIndex)).size > 1);
      assert.ok(shared.length, "explicit common record output remains a single shared segment with both route references");
      const internal = scene.routes.find(r => r.to.some(e => e.original[0] === "audit"))!;
      const b = scene.modules.find(m => m.id === "b")!;
      assert.equal(internal.regionId, "b");
      assert.ok(internal.band!.y > b.y+48 && internal.band!.y+internal.band!.height < b.y+48+b.height, "internal data band stays inside its module");
    } else {
      const direct = scene.routes.find(r => r.dataId === "order-id")!;
      assert.deepEqual(direct.toChains[0]!.map(e => e.moduleId), ["b", "observer", "deep"]);
      assert.ok(direct.toChains[0]!.every(e => e.scopeId === "order-id"));
      const refs = edges.filter(e => e.dataId === "order-id").flatMap(e => e.references);
      assert.ok(refs.every(r => r.scopeId === "order-id"));
      assert.ok(!refs.some(r => r.target === "record" || r.target === "audit"));
    }
  });
}
