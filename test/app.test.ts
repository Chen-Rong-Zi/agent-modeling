import assert from "node:assert/strict";
import test from "node:test";
import { cameraFor, createRefreshLoop, parentDataContext, persistViewState } from "../src/runtime.js";
import { parseModel } from "../src/model.js";
import { deriveScene, initialViewState, reduceView } from "../src/view.js";

function harness(fetchModel: () => Promise<string>, visible = true) {
  let visibleNow = visible;
  let interval: (() => void) | undefined;
  let intervalMs = 0;
  const errors: unknown[] = [];
  const updates: string[] = [];
  let recoveries = 0;
  const loop = createRefreshLoop({
    fetchModel,
    onModel: (text) => updates.push(text),
    onError: (error) => errors.push(error),
    onRecovered: () => { recoveries++; },
    isVisible: () => visibleNow,
    setInterval: (callback, ms) => { interval = callback; intervalMs = ms; return 1; },
    clearInterval: () => { interval = undefined; },
  });
  return {
    loop, errors, updates,
    get recoveries() { return recoveries; },
    get intervalMs() { return intervalMs; },
    tick() { interval?.(); },
    setVisible(value: boolean) { visibleNow = value; loop.visibilityChanged(); },
  };
}

const validModel = (id: string) => JSON.stringify({ id, root: { id: "root", name: "Root" }, data: [], connections: [] });

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};

test("polling serializes requests and runs every two seconds only while visible", async () => {
  const pending = deferred<string>();
  let calls = 0;
  const app = harness(() => { calls++; return calls === 1 ? pending.promise : Promise.resolve(validModel("next")); });
  const first = app.loop.refresh();
  assert.equal(app.intervalMs, 2000);
  app.tick();
  app.tick();
  assert.equal(calls, 1);
  pending.resolve(validModel("first"));
  await first;
  app.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 3);
  app.setVisible(false);
  assert.equal(app.intervalMs, 2000);
  app.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 3);
  app.setVisible(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 4);
  app.loop.stop();
});

test("a queued timer refresh does not run after the page becomes hidden", async () => {
  const pending = deferred<string>();
  let calls = 0;
  const app = harness(() => { calls++; return calls === 1 ? pending.promise : Promise.resolve(validModel("hidden")); });
  const initial = app.loop.refresh();
  app.tick();
  app.setVisible(false);
  pending.resolve(validModel("initial"));
  await initial;
  assert.equal(calls, 1);
  app.setVisible(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 2);
  app.loop.stop();
});

test("visibility restoration queues a refresh behind an in-flight request", async () => {
  const pending = deferred<string>();
  let calls = 0;
  const app = harness(() => { calls++; return calls === 1 ? pending.promise : Promise.resolve(validModel("restored")); });
  const initial = app.loop.refresh();
  app.setVisible(false);
  app.setVisible(true);
  assert.equal(calls, 1);
  pending.resolve(validModel("initial"));
  await initial;
  assert.equal(calls, 2);
  assert.deepEqual(app.updates, [validModel("initial"), validModel("restored")]);
  app.loop.stop();
});

test("invalid reload keeps the last valid model and accepts a repaired model", async () => {
  const responses = [validModel("valid"), "{ invalid", validModel("repaired")];
  const app = harness(async () => responses.shift()!);
  await app.loop.refresh();
  await app.loop.refresh();
  assert.deepEqual(app.updates, [validModel("valid")]);
  assert.equal(app.errors.length, 1);
  await app.loop.refresh();
  assert.deepEqual(app.updates, [validModel("valid"), validModel("repaired")]);
  assert.equal(app.errors.length, 1);
});

test("abstracting nested data returns the camera to its parent band", () => {
  const parsed = parseModel(JSON.stringify({
    id: "nested-data",
    root: { id: "root", name: "Root" },
    data: [{ id: "parent", name: "Parent", components: [{ id: "child", name: "Child", components: [{ id: "leaf", name: "Leaf" }] }] }],
    connections: [],
  }));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error("expected model to parse");
  let view = reduceView(initialViewState(), { type: "refine-data", id: "parent" });
  view = reduceView(view, { type: "refine-data", id: "child" });
  view = reduceView(view, { type: "select", selection: { kind: "data", id: "child" } });
  view = reduceView(view, { type: "abstract-data", id: "child" });
  const scene = deriveScene(parsed.model, view);
  const camera = cameraFor(scene, view, parentDataContext("child", parsed.index))!.split(" ").map(Number);
  const band = scene.data[0]!;
  assert.ok(camera[0]! <= band.x && camera[1]! <= band.y);
  assert.ok(camera[0]! + camera[2]! >= band.x + band.width);
  assert.ok(camera[1]! + camera[3]! >= band.y + band.height);
});

test("navigation is persisted only to the supplied browser session store", () => {
  const writes: [string, string][] = [];
  const storage = { setItem: (key: string, value: string) => { writes.push([key, value]); } } as unknown as Storage;
  const view = reduceView(initialViewState(), { type: "refine-module", id: "orders" });
  persistViewState(storage, view);
  assert.deepEqual(writes, [["system-model-viewer:view", JSON.stringify({ expandedModules: ["orders"], expandedData: [], focus: "orders" })]]);
});

test("unchanged content does not replace the current model", async () => {
  const text = validModel("same");
  const app = harness(async () => text);
  await app.loop.refresh();
  await app.loop.refresh();
  assert.deepEqual(app.updates, [text]);
});

test("repair identical to the last valid bytes clears the error", async () => {
  const text = validModel("same");
  const responses = [text, "{", text];
  const app = harness(async () => responses.shift()!);
  await app.loop.refresh(); await app.loop.refresh(); await app.loop.refresh();
  assert.deepEqual(app.updates, [text]);
  assert.equal(app.recoveries, 1);
});

test("pause stops polling and resume reloads the same server bytes", async () => {
  const text = validModel("same");
  let calls = 0;
  const app = harness(async () => {
    calls += 1;
    return text;
  });
  await app.loop.refresh();
  assert.deepEqual(app.updates, [text]);

  app.loop.pause();
  app.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);

  await app.loop.resume();
  assert.equal(calls, 2);
  assert.deepEqual(app.updates, [text, text]);
  app.loop.stop();
});

test("pause discards an in-flight server response", async () => {
  const pending = deferred<string>();
  let calls = 0;
  const app = harness(() => {
    calls += 1;
    return calls === 1
      ? pending.promise
      : Promise.resolve(validModel("resumed"));
  });
  const first = app.loop.refresh();
  app.loop.pause();
  pending.resolve(validModel("stale"));
  await first;
  assert.deepEqual(app.updates, []);
  assert.deepEqual(app.errors, []);

  await app.loop.resume();
  assert.deepEqual(app.updates, [validModel("resumed")]);
  app.loop.stop();
});

test("focused camera preserves screen scale when parent geometry grows or moves", () => {
  const parsed = parseModel(JSON.stringify({ id: "camera", root: { id: "root", name: "Root" }, data: [{ id: "parent", name: "Parent", components: [{ id: "child", name: "Child", components: [{ id: "leaf", name: "Leaf" }] }] }], connections: [] }));
  assert.ok(parsed.ok);
  let view = reduceView(initialViewState(), { type: "refine-data", id: "parent" });
  const viewport = { width: 1558, height: 560, scale: 1.5 };
  const first = cameraFor(deriveScene(parsed.model, view), view, undefined, viewport)!.split(" ").map(Number);
  view = reduceView(view, { type: "refine-data", id: "child" });
  const scene = deriveScene(parsed.model, view);
  const second = cameraFor(scene, view, undefined, viewport)!.split(" ").map(Number);
  assert.equal(first[2], second[2]); assert.equal(first[3], second[3]);
  const parent = scene.data[0]!;
  assert.ok(second[1]! <= parent.y && second[1]! + second[3]! >= parent.y + parent.height);
  assert.equal(Math.min(viewport.width / second[2]!, viewport.height / second[3]!), viewport.scale);
});
