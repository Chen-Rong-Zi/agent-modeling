import assert from "node:assert/strict";
import test from "node:test";
import { parseModel } from "../src/model.js";

const endpoint = (moduleId: string, portId: string) => [moduleId, portId] as const;

function baseModel(): any {
  return {
    id: "model",
    root: {
      id: "root",
      name: "Root",
      children: [
        { id: "a", name: "A", ports: [{ id: "order", direction: "out", data: "order" }] },
        {
          id: "b", name: "B",
          ports: [
            { id: "order", direction: "in", data: "order", bind: [endpoint("record", "order"), endpoint("observer", "id")] },
            { id: "request", direction: "out", data: "request", bind: [endpoint("record", "request")] },
            { id: "result", direction: "in", data: "result", bind: [endpoint("record", "result")] },
            { id: "orphan", direction: "in", data: "orphan" },
            { id: "unused-output", direction: "out", data: "unused" },
          ],
          children: [
            {
              id: "record", name: "Record",
              ports: [
                { id: "order", direction: "in", data: "order" },
                { id: "request", direction: "out", data: "request" },
                { id: "result", direction: "in", data: "result" },
              ],
              changes: [{ on: "result", target: "order", text: "Updates order status" }],
              lineage: [{ from: "order-amount", to: "request-amount" }],
            },
            { id: "observer", name: "Observer", ports: [{ id: "id", direction: "in", data: "order-id" }] },
          ],
        },
        { id: "c", name: "C", ports: [{ id: "request", direction: "in", data: "request" }, { id: "result", direction: "out", data: "result" }] },
      ],
    },
    data: [
      { id: "order", name: "Order", components: [{ id: "order-id", name: "ID" }, { id: "order-amount", name: "Amount" }] },
      { id: "request", name: "Request", components: [{ id: "request-amount", name: "Amount" }] },
      { id: "result", name: "Result" },
      { id: "orphan", name: "Orphan" },
      { id: "unused", name: "Unused" },
    ],
    connections: [
      { data: "order", from: endpoint("a", "order"), to: [endpoint("b", "order")] },
      { data: "request", from: endpoint("b", "request"), to: [endpoint("c", "request")] },
      { data: "result", from: endpoint("c", "result"), to: [endpoint("b", "result")] },
    ],
  };
}

function parsed(value: unknown = baseModel()) {
  const result = parseModel(JSON.stringify(value));
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.issues));
  if (!result.ok) throw new Error("expected model to parse");
  return result;
}

function rejects(value: unknown) {
  const result = parseModel(JSON.stringify(value));
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("expected model validation failure");
  return result.issues;
}

test("parses coarse models and recursively refined data and modules", () => {
  const coarse = baseModel();
  coarse.root.children[1].children = [];
  for (const port of coarse.root.children[1].ports) delete port.bind;
  parsed(coarse);
  const model = baseModel();
  const result = parsed(model);
  assert.equal(result.model.root.children![1]!.children![0]!.id, "record");
  assert.equal(result.index.parents.get("record"), "b");
  assert.deepEqual(result.index.ancestors.get("record"), ["root", "b"]);
  assert.equal(result.index.dataElements.get("order-amount")?.parentId, "order");
  assert.deepEqual([...result.index.dataScopes.get("order")!].sort(), ["order", "order-amount", "order-id"]);
});

test("rejects malformed JSON and model structure with paths", () => {
  const malformedJson = parseModel("{");
  assert.equal(malformedJson.ok, false);
  if (!malformedJson.ok) assert.deepEqual(malformedJson.issues[0]?.path, []);
  assert.ok(rejects({ ...baseModel(), root: { id: "root", name: "Root", unexpected: true } }).length);
});

test("rejects duplicate IDs across top-level data and nested components", () => {
  const model = baseModel();
  model.data[0].components.push({ id: "request", name: "duplicate" });
  assert.ok(rejects(model).some((issue) => issue.path.includes("data")));
});

test("rejects duplicate module IDs and duplicate ports within a module", () => {
  const model = baseModel();
  model.root.children.push({ id: "a", name: "duplicate" });
  assert.ok(rejects(model).length);
  const ports = baseModel();
  ports.root.children[0].ports.push({ id: "order", direction: "out", data: "order" });
  assert.ok(rejects(ports).length);
});

test("rejects missing data and endpoint references", () => {
  const model = baseModel();
  model.connections[0].data = "missing";
  assert.ok(rejects(model).length);
});

test("rejects connection direction and data mismatches", () => {
  const model = baseModel();
  model.connections[0].from = endpoint("a", "missing");
  assert.ok(rejects(model).length);
  const wrongData = baseModel();
  wrongData.connections[0].data = "request";
  assert.ok(rejects(wrongData).length);
});

test("requires bindings to target direct children with matching direction", () => {
  const model = baseModel();
  model.root.children[1].ports[0].bind[0] = endpoint("c", "request");
  assert.ok(rejects(model).length);
  const wrongDirection = baseModel();
  wrongDirection.root.children[1].ports[0].bind[0] = endpoint("record", "request");
  assert.ok(rejects(wrongDirection).length);
  const skippedLevel = baseModel();
  skippedLevel.root.ports = [{ id: "order", direction: "in", data: "order", bind: [endpoint("record", "order")] }];
  assert.ok(rejects(skippedLevel).length);
});

test("rejects child interfaces bound upward more than once", () => {
  const model = baseModel();
  model.root.children[1].ports.push({ id: "order-again", direction: "in", data: "order", bind: [endpoint("record", "order")] });
  assert.ok(rejects(model).length);
});

test("rejects input widening and output binding to a different data identity", () => {
  const model = baseModel();
  model.root.children[1].ports[0].data = "order-id";
  assert.ok(rejects(model).length);
  const output = baseModel();
  output.root.children[1].ports[1].bind[0] = endpoint("record", "result");
  assert.ok(rejects(output).length);
});

test("rejects incomplete cross-boundary routes", () => {
  const model = baseModel();
  model.connections[0].to = [endpoint("record", "order")];
  delete model.root.children[1].ports[0].bind;
  model.root.children[1].children[0].changes = [];
  assert.ok(rejects(model).length);
});

test("derives exact module access without treating outputs as inputs", () => {
  const { index } = parsed();
  assert.deepEqual([...index.moduleAccess.get("c")!.inputs].sort(), ["request", "request-amount"]);
  assert.deepEqual([...index.moduleAccess.get("c")!.outputs].sort(), ["result"]);
  assert.deepEqual([...index.moduleAccess.get("b")!.inputs].sort(), ["order", "order-amount", "order-id", "result"]);
  assert.deepEqual([...index.moduleAccess.get("b")!.outputs].sort(), ["request", "request-amount", "unused"]);
  assert.deepEqual([...index.moduleAccess.get("record")!.inputs].sort(), ["order", "order-amount", "order-id", "result"]);
  assert.deepEqual([...index.moduleAccess.get("record")!.outputs].sort(), ["request", "request-amount"]);
});

test("allows changes and lineage references within actual input or declared output scope", () => {
  const model = baseModel();
  model.root.children[1].children[0].changes = [{ on: "result", target: "request-amount", text: "Update request" }];
  parsed(model);
});

test("rejects disconnected inputs for changes and sibling or parent scope for changes and lineage", () => {
  const model = baseModel();
  model.root.children[1].children[0].changes = [{ on: "orphan", target: "order", text: "Invalid" }];
  assert.ok(rejects(model).length);
  const sibling = baseModel();
  sibling.root.children[1].children[0].changes = [{ on: "result", target: "unused", text: "Invalid" }];
  assert.ok(rejects(sibling).length);
  const lineage = baseModel();
  lineage.root.children[1].children[0].lineage = [{ from: "orphan", to: "request-amount" }];
  assert.ok(rejects(lineage).length);
});
