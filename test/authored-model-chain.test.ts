import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseModel } from "../src/model.js";
import { deriveScene, initialViewState } from "../src/view.js";
import { makeEdges } from "../src/react/mapping.js";

const text = readFileSync("test/fixtures/viewer-system.json", "utf8");
const parsed = parseModel(text);
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
const { model, index } = parsed;

const chainId = "authored-model-pipeline";

function sceneFor(expanded: string[]) {
  const state = initialViewState();
  for (const id of expanded) state.expandedModules.add(id);
  return deriveScene(model, state, { dataBands: false, geometry: false });
}

test("default model declares one connected AuthoredModel pipeline", () => {
  const chain = index.flowChains.get(chainId);
  assert.ok(chain, "authored-model-pipeline exists");
  assert.equal(chain!.connected, true, "chain is connected");
  assert.deepEqual(
    chain!.steps.map((step) => step.flow.producer),
    ["schema-check", "parse-return", "commit-model"],
  );
  assert.deepEqual(
    chain!.steps.map((step) => step.flow.consumer),
    ["parse-return", "commit-model", "view-pipeline"],
  );
  assert.deepEqual(
    chain!.steps.map((step) => step.connection.data),
    ["authored-model", "authored-model", "authored-model"],
  );
  assert.equal(chain!.data, "authored-model", "chain declares one data identity");
});

test("wrapper and unwrapper keep the same logical chain identity", () => {
  const states = [
    { name: "abstract", expanded: [] as string[] },
    { name: "refine-parse-model", expanded: ["parse-model"] },
    { name: "refine-refresh-loop", expanded: ["refresh-loop"] },
    {
      name: "expand-all",
      expanded: [...index.modules.keys()].filter(
        (id) => (index.modules.get(id)?.children?.length ?? 0) > 0,
      ),
    },
  ];
  for (const { name, expanded } of states) {
    const scene = sceneFor(expanded);
    const edges = makeEdges(scene, index, "bezier", undefined, true);
    const chainEdges = edges.filter((edge) =>
      edge.data?.flowChains?.some((membership) => membership.id === chainId),
    );
    assert.ok(chainEdges.length > 0, `${name}: chain edges exist`);
    for (const edge of chainEdges) {
      assert.equal(edge.data?.flowChains?.[0]?.id, chainId, `${name}: stable chain id`);
      assert.equal(
        edge.data?.dataId,
        "authored-model",
        `${name}: stable data identity`,
      );
    }
    const external = chainEdges.find(
      (edge) => edge.data?.flowId === "authored-model-publish",
    );
    assert.ok(external, `${name}: external AuthoredModel edge exists`);
    assert.equal(
      external!.data?.flowChains?.[0]?.id,
      chainId,
      `${name}: external segment carries the chain id`,
    );
    if (expanded.includes("parse-model")) {
      const internal = chainEdges.find(
        (edge) =>
          edge.data?.dataId === "authored-model" &&
          edge.source === "module:schema-check" &&
          edge.target === "module:parse-return",
      );
      assert.ok(internal, `${name}: internal AuthoredModel edge exists`);
      assert.equal(
        internal!.data?.flowChains?.[0]?.id,
        external!.data?.flowChains?.[0]?.id,
        `${name}: internal and external segments share the chain id`,
      );
    }
  }
});

test("external AuthoredModel edge keeps an internal descendant as its producer", () => {
  const scene = sceneFor(["refresh-loop"]);
  const edges = makeEdges(scene, index, "bezier", undefined, true);
  const external = edges.filter(
    (edge) => edge.data?.flowId === "authored-model-publish",
  );
  assert.ok(external.length > 0, "external AuthoredModel edges exist");
  const binding = external.find(
    (edge) =>
      edge.data?.segmentKind === "source-binding" &&
      edge.source === "module:commit-model" &&
      edge.target === "module:refresh-loop",
  );
  assert.ok(binding, "commit-model -> refresh-loop source-binding edge exists");
  assert.ok(
    external.some(
      (edge) =>
        edge.data?.segmentKind === "trunk" &&
        edge.source === "module:refresh-loop" &&
        (edge.target === "module:view-pipeline" ||
          edge.target === "module:svg-render"),
    ),
    "a trunk segment continues from the refresh-loop boundary to an external consumer",
  );
  for (const edge of external) {
    assert.ok(
      edge.source === "module:commit-model" ||
        edge.source === "module:refresh-loop",
      "external segment originates from the internal producer or its boundary",
    );
  }
});

test("a refined model without an internal-to-external flow is rejected", () => {
  const value = {
    id: "negative",
    root: {
      id: "root",
      name: "Root",
      children: [
        {
          id: "parent",
          name: "Parent",
          ports: [{ id: "out", direction: "out", data: "x" }],
          children: [
            {
              id: "child",
              name: "Child",
              ports: [{ id: "out", direction: "out", data: "x" }],
            },
          ],
        },
        {
          id: "consumer",
          name: "Consumer",
          ports: [{ id: "in", direction: "in", data: "x" }],
        },
      ],
    },
    data: [{ id: "x", name: "X" }],
    connections: [
      { data: "x", from: ["parent", "out"], to: [["consumer", "in"]] },
    ],
  };
  const result = parseModel(JSON.stringify(value));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(
    result.issues.some((issue) =>
      issue.message.includes("internal descendant to an external consumer"),
    ),
    JSON.stringify(result.issues),
  );
});

function nestedModel(connection: unknown): any {
  return {
    id: "nested",
    root: {
      id: "root",
      name: "Root",
      children: [
        {
          id: "parent",
          name: "Parent",
          ports: [
            {
              id: "out",
              direction: "out",
              data: "x",
              bind: [["child", "out"]],
            },
          ],
          children: [
            {
              id: "child",
              name: "Child",
              ports: [
                {
                  id: "out",
                  direction: "out",
                  data: "x",
                  bind: [["grandchild", "out"]],
                },
              ],
              children: [
                {
                  id: "grandchild",
                  name: "Grandchild",
                  ports: [{ id: "out", direction: "out", data: "x" }],
                },
              ],
            },
          ],
        },
        {
          id: "consumer",
          name: "Consumer",
          ports: [{ id: "in", direction: "in", data: "x" }],
        },
      ],
    },
    data: [{ id: "x", name: "X" }],
    connections: [connection],
  };
}

test("a nested internal descendant can satisfy the external flow requirement", () => {
  const result = parseModel(
    JSON.stringify(
      nestedModel({
        data: "x",
        from: ["grandchild", "out"],
        to: [["consumer", "in"]],
      }),
    ),
  );
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.issues));
});

test("an external-to-internal flow does not satisfy the requirement", () => {
  const value = nestedModel({
    data: "x",
    from: ["consumer", "out"],
    to: [["grandchild", "in"]],
  });
  value.root.children[1].ports = [
    { id: "out", direction: "out", data: "x" },
  ];
  value.root.children[0].children[0].children[0].ports = [
    { id: "in", direction: "in", data: "x" },
  ];
  const result = parseModel(JSON.stringify(value));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(
    result.issues.some((issue) =>
      issue.message.includes("internal descendant to an external consumer"),
    ),
    JSON.stringify(result.issues),
  );
});

test("a flat model without internal modules is accepted", () => {
  const result = parseModel(
    JSON.stringify({
      id: "flat",
      root: {
        id: "root",
        name: "Root",
        children: [
          {
            id: "a",
            name: "A",
            ports: [{ id: "out", direction: "out", data: "x" }],
          },
          {
            id: "b",
            name: "B",
            ports: [{ id: "in", direction: "in", data: "x" }],
          },
        ],
      },
      data: [{ id: "x", name: "X" }],
      connections: [{ data: "x", from: ["a", "out"], to: [["b", "in"]] }],
    }),
  );
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.issues));
});

test("a parent boundary bound to an internal child satisfies the requirement", () => {
  const result = parseModel(
    JSON.stringify({
      id: "bound",
      root: {
        id: "root",
        name: "Root",
        children: [
          {
            id: "parent",
            name: "Parent",
            ports: [
              {
                id: "out",
                direction: "out",
                data: "x",
                bind: [["child", "out"]],
              },
            ],
            children: [
              {
                id: "child",
                name: "Child",
                ports: [{ id: "out", direction: "out", data: "x" }],
              },
            ],
          },
          {
            id: "consumer",
            name: "Consumer",
            ports: [{ id: "in", direction: "in", data: "x" }],
          },
        ],
      },
      data: [{ id: "x", name: "X" }],
      connections: [
        { data: "x", from: ["parent", "out"], to: [["consumer", "in"]] },
      ],
    }),
  );
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.issues));
});

test("a container boundary without an internal producer is rejected", () => {
  const result = parseModel(
    JSON.stringify({
      id: "boundary-only",
      root: {
        id: "root",
        name: "Root",
        children: [
          {
            id: "parent",
            name: "Parent",
            ports: [{ id: "out", direction: "out", data: "x" }],
            children: [
              {
                id: "child",
                name: "Child",
                ports: [{ id: "out", direction: "out", data: "x" }],
              },
            ],
          },
          {
            id: "consumer",
            name: "Consumer",
            ports: [{ id: "in", direction: "in", data: "x" }],
          },
        ],
      },
      data: [{ id: "x", name: "X" }],
      connections: [
        { data: "x", from: ["parent", "out"], to: [["consumer", "in"]] },
      ],
    }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(
    result.issues.some((issue) =>
      issue.message.includes("without an internal producer"),
    ),
    JSON.stringify(result.issues),
  );
});

test("a flow chain that changes data identity is rejected", () => {
  const result = parseModel(
    JSON.stringify({
      id: "identity-change",
      root: {
        id: "root",
        name: "Root",
        children: [
          {
            id: "a",
            name: "A",
            ports: [{ id: "out", direction: "out", data: "x" }],
          },
          {
            id: "b",
            name: "B",
            ports: [
              { id: "in", direction: "in", data: "x" },
              { id: "out", direction: "out", data: "y" },
            ],
          },
          {
            id: "c",
            name: "C",
            ports: [{ id: "in", direction: "in", data: "y" }],
          },
        ],
      },
      data: [
        { id: "x", name: "X" },
        { id: "y", name: "Y" },
      ],
      connections: [
        {
          data: "x",
          from: ["a", "out"],
          to: [["b", "in"]],
          flow: {
            id: "identity-x",
            chains: [{ id: "identity-chain", step: 1 }],
            kind: "internal-transfer",
            direction: "internal",
            producer: "a",
            consumer: "b",
            payload: "x",
            trigger: "a produces x",
          },
        },
        {
          data: "y",
          from: ["b", "out"],
          to: [["c", "in"]],
          flow: {
            id: "identity-y",
            chains: [{ id: "identity-chain", step: 2 }],
            kind: "internal-transfer",
            direction: "internal",
            producer: "b",
            consumer: "c",
            payload: "y",
            trigger: "b produces y",
          },
        },
      ],
      chains: [
        {
          id: "identity-chain",
          name: "Identity chain",
          data: "x",
        },
      ],
    }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(
    result.issues.some((issue) =>
      issue.message.includes("changes data identity"),
    ),
    JSON.stringify(result.issues),
  );
});

test("a model with internal modules but no external flow is rejected", () => {
  const result = parseModel(
    JSON.stringify({
      id: "no-external",
      root: {
        id: "root",
        name: "Root",
        children: [
          {
            id: "parent",
            name: "Parent",
            children: [
              {
                id: "child",
                name: "Child",
                ports: [{ id: "out", direction: "out", data: "x" }],
              },
            ],
          },
        ],
      },
      data: [{ id: "x", name: "X" }],
      connections: [],
    }),
  );
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(
    result.issues.some((issue) =>
      issue.message.includes("internal descendant to an external consumer"),
    ),
    JSON.stringify(result.issues),
  );
});

test("flowId stays stable across abstract, refined, expanded, and reloaded scenes", () => {
  const states = [
    { name: "abstract", expanded: [] as string[] },
    { name: "refine-parse-model", expanded: ["parse-model"] },
    { name: "refine-refresh-loop", expanded: ["refresh-loop"] },
    {
      name: "expand-all",
      expanded: [...index.modules.keys()].filter(
        (id) => (index.modules.get(id)?.children?.length ?? 0) > 0,
      ),
    },
  ];
  const seen = new Map<string, string>();
  for (const { name, expanded } of states) {
    const scene = sceneFor(expanded);
    const edges = makeEdges(scene, index, "bezier", undefined, true);
    for (const edge of edges) {
      if (!edge.data?.flowChains?.some((membership) => membership.id === chainId)) {
        continue;
      }
      const key = `${edge.data.dataId}|${edge.source}|${edge.target}|${edge.data.segmentKind}`;
      const previous = seen.get(key);
      if (previous !== undefined) {
        assert.equal(
          edge.data.flowId,
          previous,
          `${name}: ${key} keeps the same flowId`,
        );
      } else {
        seen.set(key, edge.data.flowId ?? "");
      }
    }
  }
  assert.ok(seen.size > 0, "at least one chain segment was observed");
});
