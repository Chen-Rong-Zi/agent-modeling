import assert from "node:assert/strict";
import test from "node:test";
import { parseModel } from "../src/model.js";
import { deriveScene, formatReference, initialViewState, reduceView, reconcileViewState } from "../src/view.js";

const endpoint = (moduleId: string, portId: string) => [moduleId, portId] as const;

function orderModel(): any {
  return {
    id: "order-demo",
    root: { id: "system", name: "System", children: [
      { id: "a", name: "Entry", ports: [{ id: "order", direction: "out" as const, data: "order" }] },
      { id: "b", name: "Order module", ports: [
        { id: "order", direction: "in" as const, data: "order", bind: [endpoint("record", "order"), endpoint("observer", "id")] },
        { id: "request", direction: "out" as const, data: "request", bind: [endpoint("record", "request")] },
        { id: "result", direction: "in" as const, data: "result", bind: [endpoint("record", "result")] },
      ], children: [
        { id: "record", name: "Order data", ports: [
          { id: "order", direction: "in" as const, data: "order" },
          { id: "request", direction: "out" as const, data: "request" },
          { id: "result", direction: "in" as const, data: "result" },
        ] },
        { id: "observer", name: "Order ID observer", ports: [{ id: "id", direction: "in" as const, data: "order-id" }] },
      ] },
      { id: "c", name: "Channel", ports: [
        { id: "request", direction: "in" as const, data: "request" },
        { id: "result", direction: "out" as const, data: "result" },
      ] },
    ] },
    data: [
      { id: "order", name: "Order", components: [
        { id: "order-id", name: "ID", components: [{ id: "order-id-value", name: "Value" }] },
        { id: "order-amount", name: "Amount" },
      ] },
      { id: "request", name: "Payment request", components: [{ id: "request-amount", name: "Amount" }] },
      { id: "result", name: "Result" },
    ],
    connections: [
      { data: "order", from: endpoint("a", "order"), to: [endpoint("b", "order")] },
      { data: "request", from: endpoint("b", "request"), to: [endpoint("c", "request")] },
      { data: "result", from: endpoint("c", "result"), to: [endpoint("b", "result")] },
    ],
  };
}

function parsedModel(value: any = orderModel()) {
  const result = parseModel(JSON.stringify(value));
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.issues));
  if (!result.ok) throw new Error("expected model to parse");
  return result;
}

const routeTargets = (targets: ReturnType<typeof deriveScene>["routes"][number]["to"]): string[] => targets.flatMap((target) => [target.moduleId, ...routeTargets(target.branches)]);
const moduleIds = (modules: ReturnType<typeof deriveScene>["modules"]): string[] => modules.flatMap((module) => [module.id, ...moduleIds(module.children)]);
const endpoints = (targets: ReturnType<typeof deriveScene>["routes"][number]["to"]): ReturnType<typeof deriveScene>["routes"][number]["to"] => targets.flatMap((target) => [target, ...endpoints(target.branches)]);

test("module and data refinement are independent and retain descendant expansion", () => {
  const { model } = parsedModel();
  let state = initialViewState();
  state = reduceView(state, { type: "refine-module", id: "b" });
  state = reduceView(state, { type: "refine-data", id: "order" });
  state = reduceView(state, { type: "refine-data", id: "order-id" });
  state = reduceView(state, { type: "abstract-module", id: "b" }, model);
  assert.equal(state.expandedData.has("order"), true);
  assert.equal(state.expandedData.has("order-id"), true);
  assert.equal(moduleIds(deriveScene(model, state).modules).includes("record"), false);
  assert.equal(deriveScene(model, state).data.find((band) => band.id === "order")?.expanded, true);
  state = reduceView(state, { type: "refine-module", id: "b" });
  assert.equal(moduleIds(deriveScene(model, state).modules).includes("record"), true);
});

test("focus, abstract, and overview change navigation without clearing refinement", () => {
  const { model } = parsedModel();
  let state = initialViewState();
  state = reduceView(state, { type: "refine-module", id: "b" });
  state = reduceView(state, { type: "focus", id: "record" });
  assert.deepEqual(deriveScene(model, state).breadcrumbs.map((item) => item.id), ["system", "b", "record"]);
  state = reduceView(state, { type: "abstract-module", id: "record" }, model);
  assert.equal(state.focus, "b");
  assert.equal(state.expandedModules.has("b"), true);
  state = reduceView(state, { type: "overview" });
  assert.equal(state.focus, undefined);
  assert.equal(state.expandedModules.has("b"), true);
});

test("selection and references use stable IDs across renames", () => {
  const { model } = parsedModel();
  let state = reduceView(initialViewState(), { type: "select", selection: { kind: "module", id: "b" } });
  const renamed = structuredClone(model);
  renamed.root.children![1]!.name = "Renamed order module";
  const next = parseModel(JSON.stringify(renamed));
  assert.equal(next.ok, true);
  if (!next.ok) throw new Error("expected renamed model to parse");
  state = reconcileViewState(state, model, next.model);
  assert.deepEqual(state.selection, { kind: "module", id: "b" });
  assert.equal(formatReference(next.model, state.selection!), "model:order-demo/module:b Renamed order module");
});

test("deleted selection falls back to nearest surviving same-kind ancestor, then root", () => {
  const { model } = parsedModel();
  let state = reduceView(initialViewState(), { type: "select", selection: { kind: "module", id: "record" } });
  const withoutRecord = structuredClone(model);
  withoutRecord.root.children![1]!.children = withoutRecord.root.children![1]!.children!.filter((child) => child.id !== "record" && child.id !== "observer");
  for (const port of withoutRecord.root.children![1]!.ports!) {
    port.bind = port.bind?.filter(([moduleId]) => moduleId !== "record" && moduleId !== "observer");
    if (!port.bind?.length) delete port.bind;
  }
  const afterRecord = parsedModel(withoutRecord).model;
  state = reconcileViewState(state, model, afterRecord);
  assert.deepEqual(state.selection, { kind: "module", id: "b" });
  const withoutB = structuredClone(afterRecord);
  withoutB.root.children = withoutB.root.children!.filter((child) => child.id !== "b");
  withoutB.connections = withoutB.connections.filter((connection) => connection.from[0] !== "b" && !connection.to.some(([moduleId]) => moduleId === "b"));
  state = reconcileViewState(state, afterRecord, parsedModel(withoutB).model);
  assert.deepEqual(state.selection, { kind: "module", id: "system" });
});

test("collapsed B keeps observer scope at order-id and never grants C access to order", () => {
  const { model, index } = parsedModel();
  const state = initialViewState();
  const scene = deriveScene(model, state);
  assert.deepEqual(index.moduleAccess.get("observer")?.inputs, new Set(["order-id", "order-id-value"]));
  assert.deepEqual(index.moduleAccess.get("c")?.inputs, new Set(["request", "request-amount"]));
  const orderRoute = scene.routes.find((route) => route.dataId === "order");
  assert.ok(orderRoute);
  assert.equal(orderRoute.dataId, "order");
  assert.deepEqual(orderRoute.to.map((target) => target.original), [endpoint("b", "order")]);
  assert.equal(scene.routes.some((route) => route.dataId === "order" && route.to.some((target) => target.moduleId === "c")), false);
  const expandedB = deriveScene(model, reduceView(state, { type: "refine-module", id: "b" }));
  const refinedOrder = deriveScene(model, reduceView(reduceView(state, { type: "refine-module", id: "b" }), { type: "refine-data", id: "order" }));
  const expandedOrder = expandedB.routes.find((route) => route.dataId === "order")!;
  const refinedOrderRoute = refinedOrder.routes.find((route) => route.dataId === "order")!;
  assert.ok(routeTargets(expandedOrder.to).includes("observer"));
  assert.ok(routeTargets(refinedOrderRoute.to).includes("observer"));
  const observer = (targets: typeof expandedOrder.to): (typeof expandedOrder.to)[number] | undefined => targets.find((target) => target.moduleId === "observer") ?? targets.map((target) => observer(target.branches)).find(Boolean);
  assert.equal(observer(expandedOrder.to)?.scopeId, "order-id");
  assert.equal(observer(refinedOrderRoute.to)?.scopeId, "order-id");
  const record = endpoints(expandedOrder.to).find((target) => target.moduleId === "record");
  assert.equal(record?.scopeId, "order");
  assert.deepEqual(expandedOrder.to[0]?.original, endpoint("b", "order"));
});

test("expanded interfaces without bindings remain explicit unresolved boundaries", () => {
  const value = orderModel();
  value.root.children[0].ports.push({ id: "handoff", direction: "out", data: "order" });
  value.root.children[1].ports.push({ id: "handoff", direction: "in", data: "order" });
  value.connections.push({ data: "order", from: endpoint("a", "handoff"), to: [endpoint("b", "handoff")] });
  const { model } = parsedModel(value);
  const scene = deriveScene(model, reduceView(initialViewState(), { type: "refine-module", id: "b" }));
  const target = scene.routes.find((route) => route.from.original[1] === "handoff")?.to[0];
  assert.equal(target?.moduleId, "b");
  assert.equal(target?.unresolved, true);
});

test("routes from a collapsed module boundary to its hidden child disappear", () => {
  const value = orderModel();
  value.root.children[1].ports.push({ id: "local-request", direction: "in", data: "request", bind: [endpoint("record", "local-request")] });
  value.root.children[1].children[0].ports.push({ id: "local-request", direction: "in", data: "request" });
  value.connections.push({ data: "request", from: endpoint("b", "request"), to: [endpoint("record", "local-request")] });
  const { model } = parsedModel(value);
  const scene = deriveScene(model, initialViewState());
  assert.equal(scene.routes.some((route) => route.to.some((target) => target.original[1] === "local-request")), false);
});

test("wholly internal routes disappear when their containing module is collapsed", () => {
  const value = orderModel();
  value.root.children[1].children[0].ports.push({ id: "request-copy", direction: "in", data: "request" });
  value.connections.push({ data: "request", from: endpoint("record", "request"), to: [endpoint("record", "request-copy")] });
  const { model } = parsedModel(value);
  const scene = deriveScene(model, initialViewState());
  assert.equal(scene.routes.some((route) => route.from.original[0] === "record" && route.to.some((target) => target.original[0] === "record")), false);
});

test("recursive data bands preserve nested containment and derive geometry by expansion", () => {
  const { model } = parsedModel();
  const state = reduceView(reduceView(initialViewState(), { type: "refine-data", id: "order" }), { type: "refine-data", id: "order-id" });
  const scene = deriveScene(model, state);
  const order = scene.data.find((band) => band.id === "order")!;
  const id = order.children.find((band) => band.id === "order-id")!;
  const value = id.children.find((band) => band.id === "order-id-value")!;
  assert.equal(order.expanded, true);
  assert.equal(id.expanded, true);
  assert.ok(order.width > id.width && id.width > value.width);
  assert.ok(order.height > id.height && id.height > value.height);
  const amount = order.children.find((band) => band.id === "order-amount")!;
  assert.ok(order.x <= id.x && id.x + id.width <= order.x + order.width);
  assert.ok(order.y <= id.y && id.y + id.height <= order.y + order.height);
  assert.ok(amount.y >= id.y + id.height);
  assert.equal(id.parentId, "order");
  assert.equal(value.parentId, "order-id");
});

test("a component route lifts without widening or adding sibling receivers", () => {
  const value = orderModel();
  value.root.children[0].ports.push({ id: "id", direction: "out", data: "order-id" });
  value.connections.push({ data: "order-id", from: ["a", "id"], to: [["observer", "id"]] });
  const { model } = parsedModel(value);
  const route = deriveScene(model, initialViewState()).routes.find(route => route.dataId === "order-id")!;
  assert.equal(route.to[0]?.scopeId, "order-id");
  assert.deepEqual(route.to[0]?.original, ["observer", "id"]);
  assert.deepEqual(route.to[0]?.branches, []);
});

test("moving a surviving selection opens its new ancestors", () => {
  const { model } = parsedModel();
  const moved = structuredClone(model);
  moved.data.push({ id: "new-parent", name: "New parent", components: moved.data.splice(0, 1) });
  const state = initialViewState();
  state.selection = { kind: "data", id: "order-id" };
  const next = reconcileViewState(state, model, moved);
  assert.ok(next.expandedData.has("new-parent"));
  assert.ok(next.expandedData.has("order"));
});

test("upload reconciliation keeps surviving IDs and otherwise returns to overview", () => {
  const { model } = parsedModel();
  const replacement = parsedModel({
    id: "replacement",
    root: {
      id: "demo",
      name: "Replacement",
      children: [{ id: "kept", name: "Kept" }],
    },
    data: [{ id: "kept-data", name: "Kept data" }],
    connections: [],
  }).model;
  const state = initialViewState();
  state.expandedModules = new Set(["b", "kept"]);
  state.expandedData = new Set(["order", "kept-data"]);
  state.focus = "b";
  state.dataFocus = "order";
  state.selection = { kind: "module", id: "b" };

  const next = reconcileViewState(state, model, replacement, {
    fallback: "overview",
  });
  assert.deepEqual([...next.expandedModules], ["kept"]);
  assert.deepEqual([...next.expandedData], ["kept-data"]);
  assert.equal(next.focus, undefined);
  assert.equal(next.dataFocus, undefined);
  assert.equal(next.selection, undefined);
  assert.match(next.notice ?? "", /已回到总览/);
});

test("upload reconciliation preserves a selection that exists in the new model", () => {
  const { model } = parsedModel();
  const replacement = parsedModel({
    id: "replacement",
    root: {
      id: "demo",
      name: "Replacement",
      children: [{ id: "b", name: "Still here" }],
    },
    data: [{ id: "order", name: "Order" }],
    connections: [],
  }).model;
  const state = initialViewState();
  state.focus = "b";
  state.selection = { kind: "module", id: "b" };

  const next = reconcileViewState(state, model, replacement, {
    fallback: "overview",
  });
  assert.deepEqual(next.selection, { kind: "module", id: "b" });
  assert.equal(next.focus, "b");
  assert.equal(next.dataFocus, undefined);
});

test("deep authored components retain positive geometry", () => {
  const { model } = parsedModel();
  const state = initialViewState();
  let item = model.data[0]!;
  for (let depth = 0; depth < 20; depth++) {
    state.expandedData.add(item.id);
    item.components = [{ id: `deep-${depth}`, name: `Level ${depth}` }];
    item = item.components[0]!;
  }
  let band = deriveScene(model, state).data[0]!;
  while (band.children[0]) {
    assert.ok(band.width > 0);
    band = band.children[0];
  }
  assert.ok(band.width > 0);
});

test("both boundary fanouts remain two trees, never pairwise routes", () => {
  const value = orderModel();
  value.root.children[0].children = [
    { id: "source-one", name: "Source one", ports: [{ id: "order", direction: "out", data: "order" }] },
    { id: "source-two", name: "Source two", ports: [{ id: "order", direction: "out", data: "order" }] },
  ];
  value.root.children[0].ports[0].bind = [["source-one", "order"], ["source-two", "order"]];
  const { model } = parsedModel(value);
  const state = initialViewState();
  state.expandedModules = new Set(["a", "b"]);
  const routes = deriveScene(model, state).routes.filter(route => route.dataId === "order");
  assert.equal(routes.length, 1);
  assert.equal(routes[0]!.from.branches.length, 2);
  assert.equal(routes[0]!.to.length, 1);
  assert.equal(routes[0]!.to[0]!.branches.length, 2);
});

test("an explicit route to a lifted child does not fan out when a visible ancestor is expanded", () => {
  const value = orderModel();
  const b = value.root.children[1];
  b.children[1].children = [{ id: "deep-observer", name: "Deep observer", ports: [{ id: "id", direction: "in", data: "order-id" }] }];
  b.children[1].ports[0].bind = [["deep-observer", "id"]];
  value.root.children[0].ports.push({ id: "id", direction: "out", data: "order-id" });
  value.connections.push({ data: "order-id", from: ["a", "id"], to: [["deep-observer", "id"]] });
  const { model } = parsedModel(value);
  const state = initialViewState(); state.expandedModules.add("b");
  const target = deriveScene(model, state).routes.find(route => route.dataId === "order-id")!.to[0]!;
  assert.equal(target.moduleId, "observer");
  assert.equal(target.scopeId, "order-id");
  assert.deepEqual(target.original, ["deep-observer", "id"]);
  assert.deepEqual(target.branches, []);
});
