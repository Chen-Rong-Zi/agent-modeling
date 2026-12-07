import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseModel } from "../src/model.js";
import { validateBusinessModel } from "../src/project/business-model.js";
import {
  buildFlowCatalog,
  flowModules,
  queryFlowRecords,
  queryFlowsByModel,
  revealModules,
} from "../src/query.js";
import { initialViewState } from "../src/view.js";

function parsed(value: unknown) {
  const result = parseModel(JSON.stringify(value));
  assert.equal(result.ok, true, result.ok ? "" : JSON.stringify(result.issues));
  if (!result.ok) throw new Error("expected a valid model");
  return result;
}

function chainedModel(flowB = "F-CHAIN-2") {
  return {
    id: "query-chain",
    root: {
      id: "root",
      name: "Root",
      children: [
        { id: "source", name: "Order Controller", ports: [{ id: "out", direction: "out", data: "payload" }] },
        {
          id: "middle",
          name: "Order Service",
          ports: [
            { id: "in", direction: "in", data: "payload" },
            { id: "out", direction: "out", data: "payload" },
          ],
        },
        { id: "sink", name: "Order Mapper", ports: [{ id: "in", direction: "in", data: "payload" }] },
      ],
    },
    data: [{ id: "payload", name: "Order Payload" }],
    connections: [
      {
        data: "payload",
        from: ["source", "out"],
        to: [["middle", "in"]],
        flow: {
          id: "F-CHAIN-1",
          chains: [{ id: "chain-query", step: 1 }],
          kind: "internal-transfer",
          direction: "internal",
          producer: "source",
          consumer: "middle",
          payload: "payload",
          trigger: "submit",
        },
      },
      {
        data: "payload",
        from: ["middle", "out"],
        to: [["sink", "in"]],
        flow: {
          id: flowB,
          chains: [{ id: "chain-query", step: 2 }],
          kind: "internal-transfer",
          direction: "internal",
          producer: "middle",
          consumer: "sink",
          payload: "payload",
          postcondition: "sink receives payload",
        },
      },
    ],
    chains: [{ id: "chain-query", name: "Order Query Chain" }],
  };
}

test("model and flow queries work in both directions with ordered module paths", () => {
  const { model, index } = parsed(chainedModel());
  const catalog = buildFlowCatalog(model, index);

  const byModule = queryFlowsByModel(model, index, "order service", catalog);
  assert.equal(byModule.reason, undefined);
  assert.deepEqual(byModule.flows.map((flow) => flow.flowId), ["F-CHAIN-1", "F-CHAIN-2"]);

  const byData = queryFlowsByModel(model, index, "payload", catalog);
  assert.equal(byData.flows.length, 2);
  const flow = byData.flows.find((item) => item.flowId === "F-CHAIN-1")!;
  assert.deepEqual(flowModules(flow, index).map((step) => [step.moduleId, step.role]), [
    ["source", "start"],
    ["middle", "via"],
    ["sink", "end"],
  ]);
  assert.deepEqual([...flow.pathKeys].sort(), ["0:0", "1:0"]);

  const byFlow = queryFlowRecords(index, "order query chain", catalog);
  assert.equal(byFlow.reason, undefined);
  assert.equal(byFlow.flows.length, 2);
  assert.deepEqual(flowModules(byFlow.flows[0]!, index).map((step) => step.name), [
    "Order Controller",
    "Order Service",
    "Order Mapper",
  ]);

  const byFlowPartial = queryFlowRecords(index, "  QUERY CH  ", catalog);
  assert.equal(byFlowPartial.reason, undefined);
  assert.equal(byFlowPartial.flows.length, 2);
});

test("module names and data identifiers match partially and case-insensitively", () => {
  const { model, index } = parsed(chainedModel());
  const catalog = buildFlowCatalog(model, index);

  for (const query of ["ORDER CONT", "order cont", "  OrDeR CoNt  "]) {
    const result = queryFlowsByModel(model, index, query, catalog);
    assert.equal(result.reason, undefined);
    assert.deepEqual(result.flows.map((flow) => flow.flowId), ["F-CHAIN-1"]);
  }
  for (const query of ["PAYLOAD", "order pay", "payload"]) {
    const result = queryFlowsByModel(model, index, query, catalog);
    assert.deepEqual(result.flows.map((flow) => flow.flowId), ["F-CHAIN-1", "F-CHAIN-2"]);
  }
});

test("unknown model and flow inputs return explicit empty reasons", () => {
  const { model, index } = parsed(chainedModel());
  const catalog = buildFlowCatalog(model, index);
  assert.equal(queryFlowsByModel(model, index, "does-not-exist", catalog).reason, "no-match");
  assert.equal(queryFlowRecords(index, "does-not-exist", catalog).reason, "no-match");
  assert.equal(queryFlowRecords(index, "", []).reason, "no-flows");
});

test("duplicate flow ids are rejected by the merged viewer contract", () => {
  const result = parseModel(JSON.stringify(chainedModel("F-CHAIN-1")));
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(
    result.issues.some(
      (issue) =>
        issue.path.join(".") === "connections.1.flow.id" &&
        issue.message.includes("Duplicate flow ID"),
    ),
  );
});

test("query keys stay per connection when the same data flows twice", () => {
  const { model, index } = parsed(chainedModel());
  const catalog = buildFlowCatalog(model, index);
  const matches = queryFlowRecords(index, "payload", catalog).flows;
  assert.equal(matches.length, 2);
  assert.deepEqual(matches.map((flow) => flow.key), ["0:0", "1:0"]);
  assert.deepEqual(matches.map((flow) => flow.targetModuleId), ["middle", "sink"]);
});

test("crossApplication without dataFlow stays an unconnected data identity", async () => {
  const source = JSON.parse(readFileSync("examples/business-model.json", "utf8"));
  const validation = await validateBusinessModel(source, { checkEvidence: false });
  assert.ok(validation.authored);
  const parsedAuthored = parsed(validation.authored);
  const catalog = buildFlowCatalog(parsedAuthored.model, parsedAuthored.index);

  const result = queryFlowsByModel(
    parsedAuthored.model,
    parsedAuthored.index,
    "customers",
    catalog,
  );
  assert.equal(result.flows.length, 0);
  assert.equal(result.reason, "unconnected-data");
  assert.deepEqual(result.matchedData.map((match) => match.id), ["cross:X-CUSTOMER"]);
});

test("revealing nested query targets expands only their ancestors", () => {
  const model = {
    id: "nested-query",
    root: {
      id: "root",
      name: "Root",
      children: [
        {
          id: "outer",
          name: "Outer",
          ports: [
            {
              id: "outer-out",
              direction: "out",
              data: "payload",
              bind: [["inner", "inner-out"]],
            },
          ],
          children: [
            {
              id: "inner",
              name: "Inner",
              ports: [
                {
                  id: "inner-out",
                  direction: "out",
                  data: "payload",
                  bind: [["target", "target-out"]],
                },
              ],
              children: [
                {
                  id: "target",
                  name: "Target",
                  ports: [
                    { id: "target-out", direction: "out", data: "payload" },
                  ],
                },
              ],
            },
          ],
        },
        {
          id: "sink",
          name: "Sink",
          ports: [{ id: "sink-in", direction: "in", data: "payload" }],
        },
      ],
    },
    data: [{ id: "payload", name: "Payload" }],
    connections: [
      {
        data: "payload",
        from: ["target", "target-out"],
        to: [["sink", "sink-in"]],
        flow: {
          id: "F-NESTED",
          chains: [{ id: "nested-chain", step: 1 }],
          kind: "internal-transfer",
          direction: "internal",
          producer: "target",
          consumer: "sink",
          payload: "payload",
          trigger: "nested",
        },
      },
    ],
    chains: [{ id: "nested-chain", name: "Nested chain" }],
  };
  const result = parsed(model);
  const state = revealModules(initialViewState(), result.index, ["target"]);
  assert.deepEqual([...state.expandedModules].sort(), ["inner", "outer"]);
  assert.equal(state.expandedModules.has("target"), false);
});
