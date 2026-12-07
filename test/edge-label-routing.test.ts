import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseModel } from "../src/model.js";
import { deriveScene, initialViewState } from "../src/view.js";
import {
  descendantModuleIds,
  edgeHandleSides,
  makeEdges,
  makeNodes,
  moveModuleSubtree,
  routeSegments,
  sceneModulePositions,
} from "../src/react/mapping.js";
import { collisionCount, routeEdge } from "../src/react/edge-routing.js";
import {
  containerFlags,
  placeLabel,
  type LabelBox,
} from "../src/react/label-layout.js";

const text = readFileSync("test/fixtures/viewer-system.json", "utf8");
const parsed = parseModel(text);
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
const scene = deriveScene(parsed.model, initialViewState(), {
  dataBands: false,
  geometry: false,
});
const nodes = makeNodes(scene, parsed.index);
const byId = new Map(nodes.map((node) => [node.id, node]));

function endpointsResolve(edge: ReturnType<typeof makeEdges>[number]) {
  const source = byId.get(edge.source);
  const target = byId.get(edge.target);
  assert.ok(source, `${edge.id}: source node exists`);
  assert.ok(target, `${edge.id}: target node exists`);
  assert.ok(
    source!.data.handles.some((handle) => handle.id === edge.sourceHandle),
    `${edge.id}: source handle exists`,
  );
  assert.ok(
    target!.data.handles.some((handle) => handle.id === edge.targetHandle),
    `${edge.id}: target handle exists`,
  );
}

function routeFor(
  edge: ReturnType<typeof makeEdges>[number],
  nodeList: ReturnType<typeof makeNodes>,
) {
  const source = nodeList.find((node) => node.id === edge.source);
  const target = nodeList.find((node) => node.id === edge.target);
  assert.ok(source && target);
  const sourceHandle = source!.data.handles.find(
    (handle) => handle.id === edge.sourceHandle,
  );
  const targetHandle = target!.data.handles.find(
    (handle) => handle.id === edge.targetHandle,
  );
  assert.ok(sourceHandle && targetHandle);
  const point = (
    rect: { x: number; y: number; width: number; height: number },
    handle: {
      side: string;
      left: number;
      top: number;
      boundary?: { x: number; y: number };
    },
  ) => {
    if (handle.boundary) {
      return {
        x: rect.x + handle.boundary.x,
        y: rect.y + handle.boundary.y,
      };
    }
    const offset = 11;
    if (handle.side === "left") {
      return { x: rect.x - offset, y: rect.y + handle.top };
    }
    if (handle.side === "right") {
      return { x: rect.x + rect.width + offset, y: rect.y + handle.top };
    }
    if (handle.side === "top") {
      return { x: rect.x + handle.left, y: rect.y - offset };
    }
    return { x: rect.x + handle.left, y: rect.y + rect.height + offset };
  };
  return routeEdge({
    source: point(edge.data!.sourceRect!, sourceHandle!),
    target: point(edge.data!.targetRect!, targetHandle!),
    sourceSide: edge.data!.sourceSide,
    targetSide: edge.data!.targetSide,
    obstacles: edge.data!.obstacles,
    sourceRect: edge.data!.sourceRect,
    targetRect: edge.data!.targetRect,
  });
}

test("the React Flow scene can skip orthogonal geometry", () => {
  assert.equal(scene.geometry, undefined);
  assert.ok(scene.routes.length > 0);
});

test("hiding labels never filters edges or changes their endpoints", () => {
  const shown = makeEdges(scene, parsed.index, "straight", undefined, true);
  const hidden = makeEdges(scene, parsed.index, "straight", undefined, false);
  assert.ok(shown.length > 0);
  assert.equal(hidden.length, shown.length, "label visibility does not change edge count");
  assert.ok(shown.every((edge) => typeof edge.label === "string" && edge.label.length > 0));
  assert.ok(hidden.every((edge) => edge.label === undefined));
  for (const [index, edge] of hidden.entries()) {
    endpointsResolve(edge);
    assert.equal(edge.source, shown[index]!.source);
    assert.equal(edge.sourceHandle, shown[index]!.sourceHandle);
    assert.equal(edge.target, shown[index]!.target);
    assert.equal(edge.targetHandle, shown[index]!.targetHandle);
  }
});

test("empty authored data names still produce handle-to-handle edges", () => {
  const raw = JSON.parse(text) as { data: { name: string; components?: unknown[] }[] };
  const blank = (items: typeof raw.data) => {
    for (const item of items) {
      item.name = "";
      if (item.components) blank(item.components as typeof raw.data);
    }
  };
  blank(raw.data);
  const empty = parseModel(JSON.stringify(raw));
  assert.ok(empty.ok, "empty data names are accepted");
  const emptyScene = deriveScene(empty.model, initialViewState(), {
    dataBands: false,
    geometry: false,
  });
  const emptyNodes = makeNodes(emptyScene, empty.index);
  const emptyById = new Map(emptyNodes.map((node) => [node.id, node]));
  const emptyEdges = makeEdges(emptyScene, empty.index, "bezier", undefined, true);
  assert.equal(emptyEdges.length, makeEdges(scene, parsed.index).length);
  for (const edge of emptyEdges) {
    const source = emptyById.get(edge.source);
    const target = emptyById.get(edge.target);
    assert.ok(source && target, `${edge.id}: both endpoint nodes exist`);
    assert.ok(
      source!.data.handles.some((handle) => handle.id === edge.sourceHandle),
      `${edge.id}: source handle exists with an empty name`,
    );
    assert.ok(
      target!.data.handles.some((handle) => handle.id === edge.targetHandle),
      `${edge.id}: target handle exists with an empty name`,
    );
    assert.equal(edge.label, undefined, `${edge.id}: empty name omits the label`);
  }
});

test("dragging a module highlights only its associated routes", () => {
  const moduleId = parsed.model.root.children![0]!.id;
  const all = makeEdges(scene, parsed.index);
  const active = makeEdges(scene, parsed.index, "bezier", moduleId);
  assert.equal(active.length, all.length);
  const highlighted = active.filter((edge) => edge.data?.highlighted);
  assert.ok(highlighted.length > 0, "the dragged module has associated edges");
  assert.ok(
    active.filter((edge) => !edge.data?.highlighted).every((edge) =>
      edge.className?.includes("dimmed"),
    ),
    "unrelated edges are dimmed rather than highlighted",
  );
  for (const edge of highlighted) {
    assert.match(String(edge.className), /highlighted/);
    endpointsResolve(edge);
  }
});

test("refined label placement avoids child modules while keeping its container frame", () => {
  const frame: LabelBox = { left: 0, top: 0, right: 400, bottom: 500 };
  const upperChild: LabelBox = { left: 60, top: 120, right: 200, bottom: 180 };
  const lowerChild: LabelBox = { left: 60, top: 220, right: 200, bottom: 280 };
  const siblings: LabelBox = { left: 460, top: 0, right: 640, bottom: 160 };
  const boxes = [frame, upperChild, lowerChild, siblings];
  const containers = containerFlags(boxes);
  assert.deepEqual(containers, [true, false, false, false]);

  const base: LabelBox = { left: 100, top: 230, right: 150, bottom: 237 };
  const anchor = {
    x: (base.left + base.right) / 2,
    y: (base.top + base.bottom) / 2,
  };
  const obstacles = boxes.filter(
    (box, index) =>
      !(
        containers[index] &&
        anchor.x >= box.left &&
        anchor.x <= box.right &&
        anchor.y >= box.top &&
        anchor.y <= box.bottom
      ),
  );
  const placement = placeLabel({
    base,
    anchor,
    obstacles,
    handles: [],
    placed: [],
    viewport: frame,
  });
  assert.ok(
    placement.dx !== 0 || placement.dy !== 0,
    "the overlapping label moves to clear content",
  );
  for (const child of [upperChild, lowerChild]) {
    assert.ok(
      !(
        placement.box.right > child.left &&
        placement.box.left < child.right &&
        placement.box.bottom > child.top &&
        placement.box.top < child.bottom
      ),
      "the placed label clears refined child content",
    );
  }
  assert.ok(
    placement.box.left >= frame.left &&
      placement.box.right <= frame.right &&
      placement.box.top >= frame.top &&
      placement.box.bottom <= frame.bottom,
    "the label stays inside the refined container frame",
  );
  assert.ok(
    !(
      placement.box.right > siblings.left &&
      placement.box.left < siblings.right &&
      placement.box.bottom > siblings.top &&
      placement.box.top < siblings.bottom
    ),
    "the label also clears sibling modules",
  );
});

test("curved routes leave a vertical stack through bottom and top handles", () => {
  const obstacle = { x: 0, y: 80, width: 120, height: 60 };
  const result = routeEdge({
    source: { x: 60, y: 40 },
    target: { x: 60, y: 200 },
    sourceSide: "bottom",
    targetSide: "top",
    obstacles: [obstacle],
  });
  assert.equal(result.collisions, 0);
  assert.equal(collisionCount(result.samples, [obstacle]), 0);
  assert.ok(result.path.includes("C") || result.path.includes("Q"));
  assert.ok(result.samples.length > 20);
});

test("curved routes leave a horizontal row without crossing unrelated cards", () => {
  const obstacle = { x: 200, y: -20, width: 100, height: 120 };
  const result = routeEdge({
    source: { x: 120, y: 60 },
    target: { x: 400, y: 60 },
    sourceSide: "right",
    targetSide: "left",
    obstacles: [obstacle],
  });
  assert.equal(result.collisions, 0);
  assert.equal(collisionCount(result.samples, [obstacle]), 0);
});

test("refined child-to-parent bindings leave their own cards before routing", () => {
  const refined = deriveScene(
    parsed.model,
    {
      ...initialViewState(),
      expandedModules: new Set(["parse-model"]),
      focus: "parse-model",
    },
    { dataBands: false, geometry: false },
  );
  const refinedNodes = makeNodes(refined, parsed.index);
  const refinedEdges = makeEdges(refined, parsed.index, "bezier", undefined, true);
  for (const id of ["flow:4:source-binding:7", "flow:4:trunk:6"]) {
    const edge = refinedEdges.find((item) => item.id === id);
    assert.ok(edge, `${id}: edge exists`);
    const route = routeFor(edge!, refinedNodes);
    assert.equal(route.collisions, 0, `${id}: avoids sibling cards`);
    assert.equal(
      route.endpointIntrusions,
      0,
      `${id}: never folds back into its source card`,
    );
  }
});

test("dragged child endpoints reroute against live sibling geometry", () => {
  const refined = deriveScene(
    parsed.model,
    {
      ...initialViewState(),
      expandedModules: new Set(["parse-model"]),
      focus: "parse-model",
    },
    { dataBands: false, geometry: false },
  );
  const screenToFlow = 1.95925;
  for (const [screenX, screenY] of [
    [40, 24],
    [30, 18],
    [20, 12],
  ]) {
    const offsets = {
      "module:json-decoder": {
        x: screenX * screenToFlow,
        y: screenY * screenToFlow,
      },
    };
    const edge: ReturnType<typeof makeEdges>[number] | undefined = makeEdges(
      refined,
      parsed.index,
      "bezier",
      undefined,
      true,
      offsets,
    ).find((item) => item.id === "flow:0:target-binding:1");
    assert.ok(edge, `${screenX}x${screenY}: target-binding edge exists`);
    assert.equal(
      edge!.data?.targetSide,
      "top",
      `${screenX}x${screenY}: obstructed bottom port moves to the top edge`,
    );
    const route = routeFor(
      edge!,
      makeNodes(refined, parsed.index, offsets),
    );
    assert.equal(route.collisions, 0, `${screenX}x${screenY}: avoids schema-check`);
    assert.equal(
      route.endpointIntrusions,
      0,
      `${screenX}x${screenY}: avoids the dragged child itself`,
    );
  }
});

test("raw trunk keeps a normal-exit route through live child drag geometry", () => {
  const refined = deriveScene(
    parsed.model,
    {
      ...initialViewState(),
      expandedModules: new Set(["parse-model"]),
      focus: "parse-model",
    },
    { dataBands: false, geometry: false },
  );
  for (const [name, offset] of [
    ["20x12", { x: 31.34693877551024, y: 17.632653061224488 }],
    ["30x18", { x: 47.0204081632653, y: 27.428571428571416 }],
    ["40x24", { x: 62.693877551020364, y: 37.22448979591837 }],
  ] as const) {
    const offsets = { "module:json-decoder": offset };
    const movedNodes = makeNodes(refined, parsed.index, offsets);
    const movedEdges = makeEdges(
      refined,
      parsed.index,
      "bezier",
      undefined,
      true,
      offsets,
    );
    for (const id of [
      "flow:1:trunk:2",
      "flow:0:target-binding:1",
      "flow:4:source-binding:7",
      "flow:4:trunk:6",
    ]) {
      const edge = movedEdges.find((item) => item.id === id);
      assert.ok(edge, `${name}: ${id} exists`);
      const route = routeFor(edge!, movedNodes);
      assert.equal(route.collisions, 0, `${name}: ${id} avoids sibling cards`);
      assert.equal(
        route.endpointIntrusions,
        0,
        `${name}: ${id} never re-enters an endpoint card`,
      );
    }
    if (name === "30x18") {
      const edge = movedEdges.find((item) => item.id === "flow:1:trunk:2")!;
      assert.equal(edge.data?.sourceSide, "bottom");
      assert.equal(edge.data?.targetSide, "top");
    }
  }
});

test("handle sides follow node geometry rather than a fixed left/right rule", () => {
  const source = { id: "a", x: 0, y: 0, width: 120, height: 60 };
  const below = { id: "b", x: 0, y: 180, width: 120, height: 60 };
  const above = { id: "c", x: 0, y: -180, width: 120, height: 60 };
  const right = { id: "d", x: 320, y: 0, width: 120, height: 60 };
  assert.deepEqual(edgeHandleSides(source, below), {
    source: "bottom",
    target: "top",
  });
  assert.deepEqual(edgeHandleSides(source, above), {
    source: "top",
    target: "bottom",
  });
  assert.deepEqual(edgeHandleSides(source, right), {
    source: "right",
    target: "left",
  });
});

test("refined handle ids encode the selected side for every edge endpoint", () => {
  const refined = deriveScene(
    parsed.model,
    {
      ...initialViewState(),
      expandedModules: new Set(["parse-model"]),
      focus: "parse-model",
    },
    { dataBands: false, geometry: false },
  );
  const refinedNodes = makeNodes(refined, parsed.index);
  const refinedEdges = makeEdges(
    refined,
    parsed.index,
    "bezier",
    undefined,
    true,
  );
  const byId = new Map(refinedNodes.map((node) => [node.id, node]));
  let vertical = 0;
  for (const edge of refinedEdges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    assert.ok(source && target);
    const sourceHandle = source!.data.handles.find(
      (handle) => handle.id === edge.sourceHandle,
    );
    const targetHandle = target!.data.handles.find(
      (handle) => handle.id === edge.targetHandle,
    );
    assert.ok(sourceHandle && targetHandle);
    assert.match(edge.sourceHandle!, /^out:(left|right|top|bottom):/);
    assert.match(edge.targetHandle!, /^in:(left|right|top|bottom):/);
    assert.equal(
      edge.data?.sourceSide,
      sourceHandle!.side,
      `${edge.id}: source data matches the rendered handle`,
    );
    assert.equal(
      edge.data?.targetSide,
      targetHandle!.side,
      `${edge.id}: target data matches the rendered handle`,
    );
    if (sourceHandle!.side === "bottom" || sourceHandle!.side === "top") {
      vertical++;
    }
  }
  assert.ok(vertical >= 4, "the refined vertical stack uses top/bottom handles");
});

test("refined routes form connected source-binding, trunk and target-binding chains", () => {
  const refined = deriveScene(
    parsed.model,
    {
      ...initialViewState(),
      expandedModules: new Set(["parse-model"]),
      focus: "parse-model",
    },
    { dataBands: false, geometry: false },
  );
  const refinedNodes = makeNodes(refined, parsed.index);
  const refinedEdges = makeEdges(refined, parsed.index, "bezier", undefined, true);
  const byId = new Map(refinedNodes.map((node) => [node.id, node]));
  const segments = routeSegments(refined.routes);
  assert.ok(segments.some((segment) => segment.kind === "source-binding"));
  assert.ok(segments.some((segment) => segment.kind === "target-binding"));
  assert.ok(segments.some((segment) => segment.kind === "trunk"));

  const parseResult = refinedEdges.filter(
    (edge) => edge.data?.dataId === "parse-result",
  );
  const internal = parseResult.filter(
    (edge) =>
      edge.data?.segmentKind === "source-binding" &&
      edge.source === "module:parse-return" &&
      edge.target === "module:parse-model",
  );
  const external = parseResult.filter(
    (edge) =>
      edge.data?.segmentKind === "trunk" &&
      edge.source === "module:parse-model" &&
      edge.target === "module:refresh-loop",
  );
  assert.equal(internal.length, 1, "parse-return output crosses to parse-model");
  assert.equal(external.length, 1, "parse-model output reaches refresh-loop");
  assert.match(internal[0]!.sourceHandle!, /^out:top:result:parse-result$/);
  assert.match(internal[0]!.targetHandle!, /^in:bottom:result:parse-result$/);
  assert.match(external[0]!.sourceHandle!, /^out:left:result:parse-result$/);
  assert.match(external[0]!.targetHandle!, /^in:right:parse-result:parse-result$/);

  const parent = byId.get("module:parse-model")!;
  const inbound = parent.data.handles.find(
    (handle) => handle.id === internal[0]!.targetHandle,
  )!;
  const outbound = parent.data.handles.find(
    (handle) => handle.id === external[0]!.sourceHandle,
  )!;
  assert.equal(inbound.side, "bottom");
  assert.equal(outbound.side, "left");
  assert.notEqual(
    inbound.id,
    outbound.id,
    "parent input and output stay distinct while the child edge remains connected",
  );
});

test("moving a module subtree preserves every descendant displacement and relative position", () => {
  const refined = deriveScene(
    parsed.model,
    {
      ...initialViewState(),
      expandedModules: new Set(["parse-model"]),
      focus: "parse-model",
    },
    { dataBands: false, geometry: false },
  );
  const descendants = descendantModuleIds(refined, "parse-model");
  assert.deepEqual(
    [...descendants].sort(),
    [
      "json-decoder",
      "parse-model",
      "parse-return",
      "schema-check",
      "semantic-index",
    ],
  );
  const before = sceneModulePositions(refined);
  const parent = before.get("parse-model")!;
  const offset = { x: 37, y: 21 };
  const moved = moveModuleSubtree(refined, {}, "parse-model", {
    x: parent.x + offset.x,
    y: parent.y + offset.y,
  });
  const after = sceneModulePositions(refined, moved);
  for (const id of descendants) {
    assert.equal(after.get(id)!.x - before.get(id)!.x, offset.x, `${id}: dx`);
    assert.equal(after.get(id)!.y - before.get(id)!.y, offset.y, `${id}: dy`);
  }

  const childBefore = after.get("json-decoder")!;
  const parentAfter = after.get("parse-model")!;
  const childOffset = { x: -14, y: 9 };
  const childMoved = moveModuleSubtree(refined, moved, "json-decoder", {
    x: childBefore.x + childOffset.x,
    y: childBefore.y + childOffset.y,
  });
  const childAfter = sceneModulePositions(refined, childMoved);
  assert.deepEqual(childAfter.get("parse-model"), parentAfter, "parent stays put");
  assert.equal(
    childAfter.get("json-decoder")!.x - childAfter.get("parse-model")!.x,
    childBefore.x - parentAfter.x + childOffset.x,
    "child relative x is persisted",
  );
  assert.equal(
    childAfter.get("json-decoder")!.y - childAfter.get("parse-model")!.y,
    childBefore.y - parentAfter.y + childOffset.y,
    "child relative y is persisted",
  );
});

test("a collapsed parent offset is inherited when its children become visible", () => {
  const collapsed = deriveScene(parsed.model, initialViewState(), {
    dataBands: false,
    geometry: false,
  });
  const collapsedPosition = sceneModulePositions(collapsed).get("parse-model")!;
  const offset = { x: 31, y: -17 };
  const moved = moveModuleSubtree(collapsed, {}, "parse-model", {
    x: collapsedPosition.x + offset.x,
    y: collapsedPosition.y + offset.y,
  });
  const refined = deriveScene(
    parsed.model,
    {
      ...initialViewState(),
      expandedModules: new Set(["parse-model"]),
      focus: "parse-model",
    },
    { dataBands: false, geometry: false },
  );
  const before = sceneModulePositions(refined);
  const after = sceneModulePositions(refined, moved);
  for (const id of descendantModuleIds(refined, "parse-model")) {
    assert.equal(after.get(id)!.x - before.get(id)!.x, offset.x, `${id}: inherited dx`);
    assert.equal(after.get(id)!.y - before.get(id)!.y, offset.y, `${id}: inherited dy`);
  }
});
