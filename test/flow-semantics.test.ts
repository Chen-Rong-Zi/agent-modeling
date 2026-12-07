import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseModel } from "../src/model.js";
import { deriveScene, initialViewState } from "../src/view.js";
import {
  makeEdges,
  makeNodes,
  selectionForEdge,
} from "../src/react/mapping.js";
import { collisionCount, routeEdge } from "../src/react/edge-routing.js";

const text = readFileSync("model/login-system.json", "utf8");
const parsed = parseModel(text);
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
const { model, index } = parsed;

function fullyExpanded() {
  const state = initialViewState();
  for (const [id, module] of index.modules) {
    if (module.children?.length) state.expandedModules.add(id);
  }
  return deriveScene(model, state, {
    dataBands: false,
    geometry: false,
  });
}

const scene = fullyExpanded();
const nodes = makeNodes(scene, index);
const edges = makeEdges(scene, index);
const nodeById = new Map(nodes.map((node) => [node.id, node]));

function assertStepContinuity(chainId: string) {
  const chain = index.flowChains.get(chainId);
  assert.ok(chain, `${chainId}: chain exists`);
  assert.equal(chain!.connected, true, `${chainId}: parsed chain is connected`);
  const byStep = new Map<number, typeof chain.steps>();
  for (const step of chain!.steps) {
    byStep.set(step.step, [...(byStep.get(step.step) ?? []), step]);
  }
  const numbers = [...byStep.keys()].sort((left, right) => left - right);
  for (let index = 1; index < numbers.length; index++) {
    const previous = byStep.get(numbers[index - 1]!)!;
    const current = byStep.get(numbers[index]!)!;
    for (const step of current) {
      assert.ok(
        previous.some(
          (candidate) => candidate.flow.consumer === step.flow.producer,
        ),
        `${chainId}/${step.flow.id}: producer joins a previous consumer`,
      );
    }
  }
}

test("login model declares two connected, traceable flow chains", () => {
  assert.deepEqual(
    [...index.flowChains.keys()].sort(),
    ["cookie-session", "password-login"].sort(),
  );
  assert.equal(index.flows.size, 17);
  assertStepContinuity("cookie-session");
  assertStepContinuity("password-login");
  const cookie = index.flowChains.get("cookie-session")!;
  assert.deepEqual(
    [...new Set(cookie.steps.map((step) => step.flow.kind))].sort(),
    ["external-input", "external-output", "internal-transfer", "side-effect"],
  );
  const credentialChain = index.flowChains.get(
    "password-login",
  )!;
  assert.ok(
    credentialChain.steps.some(
      (step) => step.flow.id === "authn-credentials-ingress",
    ),
  );
  assert.ok(
    credentialChain.steps.some(
      (step) => step.flow.id === "authn-record-verifier",
    ),
  );
  assert.ok(
    credentialChain.steps.some(
      (step) => step.flow.id === "authn-result-response",
    ),
  );
});

test("flow semantics survive all expansion and use real source/target handles", () => {
  assert.equal(scene.routes.length, 17);
  assert.equal(edges.length, 51);
  for (const edge of edges) {
    const source = nodeById.get(edge.source);
    const target = nodeById.get(edge.target);
    assert.ok(source && target, `${edge.id}: endpoints exist`);
    assert.ok(
      source!.data.handles.some((handle) => handle.id === edge.sourceHandle),
      `${edge.id}: source handle is rendered`,
    );
    assert.ok(
      target!.data.handles.some((handle) => handle.id === edge.targetHandle),
      `${edge.id}: target handle is rendered`,
    );
    assert.ok(edge.data?.flow, `${edge.id}: semantic flow is attached`);
    assert.ok(edge.data?.flowChains?.length, `${edge.id}: chain membership`);
    assert.equal(
      edge.data?.flowPayload,
      edge.data?.dataId,
      `${edge.id}: payload stays tied to the real data identity`,
    );
  }
});

test("chain selection highlights only the requested chain and keeps labels independent", () => {
  const cookie = makeEdges(
    scene,
    index,
    "bezier",
    undefined,
    true,
    {},
    "cookie-session",
  );
  const cookieHighlighted = cookie.filter((edge) => edge.data?.highlighted);
  assert.ok(cookieHighlighted.length > 0);
  assert.ok(
    cookieHighlighted.every((edge) =>
      edge.data?.flowChains?.some((membership) => membership.id === "cookie-session"),
    ),
    "highlighted edges all belong to the selected chain",
  );
  assert.equal(
    cookieHighlighted.length + cookie.filter((edge) => edge.data?.dimmed).length,
    cookie.length,
    "all non-chain edges are dimmed",
  );

  const hidden = makeEdges(
    scene,
    index,
    "bezier",
    undefined,
    false,
    {},
    "cookie-session",
  );
  assert.equal(hidden.length, cookie.length);
  for (const [index, edge] of hidden.entries()) {
    assert.equal(edge.source, cookie[index]!.source);
    assert.equal(edge.sourceHandle, cookie[index]!.sourceHandle);
    assert.equal(edge.target, cookie[index]!.target);
    assert.equal(edge.targetHandle, cookie[index]!.targetHandle);
    assert.equal(edge.data?.flowId, cookie[index]!.data?.flowId);
    assert.equal(edge.label, undefined);
  }
});

test("refined cross-layer Cookie segments share one normalized flow identity", () => {
  const binding = edges.find(
    (edge) =>
      edge.data?.flowId === "cookie-router-decode" &&
      edge.data.segmentKind === "target-binding" &&
      edge.source === "module:cookie-login" &&
      edge.target === "module:decode-cookie",
  );
  const trunk = edges.find(
    (edge) =>
      edge.data?.flowId === "cookie-router-decode" &&
      edge.data.segmentKind === "trunk" &&
      edge.source === "module:request-router" &&
      edge.target === "module:cookie-login",
  );
  assert.ok(binding, "internal target-binding segment exists");
  assert.ok(trunk, "outer trunk segment exists");
  assert.equal(binding!.data?.flowId, trunk!.data?.flowId);
  assert.equal(binding!.data?.flowProducer, "request-router");
  assert.equal(binding!.data?.flowConsumer, "decode-cookie");
  assert.equal(
    binding!.target,
    "module:decode-cookie",
    "external request reaches the concrete internal consumer",
  );
});

test("edge selection exposes the semantic flow in the inspector selection", () => {
  const edge = edges.find(
    (candidate) => candidate.data?.flowId === "cookie-token-read",
  );
  assert.ok(edge);
  const selection = selectionForEdge(edge!, model);
  assert.ok(selection && selection.kind === "data");
  assert.equal(selection!.flowId, "cookie-token-read");
  assert.equal(
    index.flows.get("cookie-token-read")?.flow.consumer,
    "read-session",
  );
});

test("a broken chain step is rejected instead of being trusted", () => {
  const model = JSON.parse(text) as {
    connections: {
      flow?: {
        id: string;
        chains: { id: string; step: number }[];
        producer: string;
      };
    }[];
  };
  const session = model.connections.find(
    (connection) => connection.flow?.id === "cookie-token-read",
  )!;
  session.flow!.producer = "login-page";
  const result = parseModel(JSON.stringify(model));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(
      result.issues.some((issue) =>
        issue.message.includes("outside source boundary"),
      ),
    );
  }
});

test("a parent drag keeps the boundary handle stable while routing around the sibling", () => {
  const shifted = makeEdges(
    scene,
    index,
    "bezier",
    undefined,
    true,
    { "module:auth-service": { x: 320.516, y: 192.31 } },
    undefined,
  );
  const edge = shifted.find((candidate) => candidate.id === "flow:13:trunk:39");
  assert.ok(edge, "session write trunk edge exists after the parent drag");
  assert.match(
    edge!.data!.sourceHandle ?? "",
    /^out:right:/,
    "the boundary handle stays on its stable external side",
  );
  assert.ok(
    edge!.data!.obstacles.some(
      (obstacle) => obstacle.x === 2344 && obstacle.y === 0,
    ),
    "the sibling module is still a routing obstacle",
  );
  const source = nodeById.get(edge!.source)!;
  const target = nodeById.get(edge!.target)!;
  const sourceHandle = source.data.handles.find(
    (handle) => handle.id === edge!.sourceHandle,
  )!;
  const targetHandle = target.data.handles.find(
    (handle) => handle.id === edge!.targetHandle,
  )!;
  const anchor = (
    rect: { x: number; y: number; width: number; height: number },
    handle: {
      side: string;
      left: number;
      top: number;
      boundary?: { x: number; y: number };
    },
  ) =>
    handle.boundary
      ? { x: rect.x + handle.boundary.x, y: rect.y + handle.boundary.y }
      : handle.side === "left"
        ? { x: rect.x - 11, y: rect.y + handle.top }
        : handle.side === "right"
          ? { x: rect.x + rect.width + 11, y: rect.y + handle.top }
          : handle.side === "top"
            ? { x: rect.x + handle.left, y: rect.y - 11 }
            : { x: rect.x + handle.left, y: rect.y + rect.height + 11 };
  const route = routeEdge({
    source: anchor(edge!.data!.sourceRect!, sourceHandle),
    target: anchor(edge!.data!.targetRect!, targetHandle),
    sourceSide: edge!.data!.sourceSide,
    targetSide: edge!.data!.targetSide,
    obstacles: edge!.data!.obstacles,
    sourceRect: edge!.data!.sourceRect,
    targetRect: edge!.data!.targetRect,
  });
  assert.equal(
    collisionCount(route.samples, edge!.data!.obstacles),
    0,
    "the stable handle still routes around the sibling",
  );
});

test("endpoint ancestor containers are not routing obstacles", () => {
  const offsets = {
    "module:auth-service": { x: 320.516, y: 192.31 },
    "module:decode-cookie": { x: 200, y: 50 },
  };
  const shifted = makeEdges(
    scene,
    index,
    "bezier",
    undefined,
    true,
    offsets,
    undefined,
  );
  const authService = { x: 1192.516, y: 192.31, width: 1292, height: 1656 };
  for (const id of ["flow:12:source-binding:38", "flow:4:source-binding:12"]) {
    const edge = shifted.find((candidate) => candidate.id === id);
    assert.ok(edge, `${id}: edge exists`);
    assert.ok(
      !edge!.data!.obstacles.some(
        (obstacle) =>
          obstacle.x === authService.x &&
          obstacle.y === authService.y &&
          obstacle.width === authService.width &&
          obstacle.height === authService.height,
      ),
      `${id}: the endpoint ancestor is excluded from obstacles`,
    );
  }
});
