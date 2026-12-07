import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseModel } from "../src/model.js";

const parsed = parseModel(readFileSync("test/fixtures/viewer-system.json", "utf8"));
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
const { model, index } = parsed;
const fields = (id: string) => index.dataElements.get(id)?.element.components?.map(field => field.id.slice(id.length + 1));

test("default model traces distinct parser contracts and actual consumer boundaries", () => {
  assert.deepEqual(fields("parse-result"), ["ok", "model", "index", "issues"]);
  assert.deepEqual(fields("parse-result-issues"), ["path", "message"]);
  assert.deepEqual(fields("authored-model"), ["id", "root", "data", "connections", "chains"]);
  assert.deepEqual(fields("model-index"), Object.keys(index), "all actual runtime index members are represented");
  assert.deepEqual(fields("model-index-moduleAccess"), ["inputs", "outputs"]);
  assert.ok(index.moduleAccess.get("svg-shapes")?.inputs.has("model-index"));
  assert.ok(index.moduleAccess.get("inspect-selection")?.inputs.has("authored-model"));
  assert.ok(index.moduleAccess.get("derive-scene")?.inputs.has("authored-model"));
  assert.equal(index.moduleAccess.get("derive-scene")?.inputs.has("model-index"), false);
  assert.equal(index.moduleAccess.get("derive-scene")?.inputs.has("view-action"), false);
  assert.ok(index.moduleAccess.get("reduce-state")?.inputs.has("view-action"));
  assert.ok(index.moduleAccess.get("reconcile-state")?.inputs.has("previous-model"));
  assert.ok(index.moduleAccess.get("reconcile-state")?.inputs.has("authored-model"));
  assert.equal(index.dataElements.has("rendered-view"), false, "renderScene returns void, not a picture value");
});

test("default fields retain runtime, persisted and nested geometry distinctions", () => {
  assert.deepEqual(fields("view-state"), ["expandedModules", "expandedData", "focus", "dataFocus", "notice", "selection"]);
  assert.deepEqual(fields("session-record"), ["expandedModules", "expandedData", "focus", "dataFocus", "selection"]);
  assert.deepEqual(fields("scene-geometry-edges-references"), ["routeIndex", "endpoint", "scopeId", "target", "kind"]);
  assert.deepEqual(fields("scene-routes-from-point"), ["x", "y", "dockX", "internalX", "output"]);
  assert.deepEqual(fields("scene-routes-from-original"), ["module", "port"]);
  for (const module of model.root.children ?? []) assert.ok(module.children?.length, `${module.id} has implemented stages`);
  for (const id of ["semantic-index", "derive-scene", "route-scene", "view-state-stage"]) assert.ok(index.modules.get(id)?.children?.length);
  const edges = model.connections.find(connection => connection.data === "route-geometry-edges");
  assert.deepEqual(edges?.from, ["route-normalize", "edges"]);
  assert.deepEqual(edges?.to, [["route-crossings", "edges"]]);
  assert.equal(index.dataElements.get("route-geometry-edges")?.parentId, "route-geometry");
});
