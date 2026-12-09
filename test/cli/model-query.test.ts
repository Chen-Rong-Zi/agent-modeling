import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { packageRoot, runCli, sha256 } from "./helpers.js";

type Model = Record<string, any>;

interface Fixture {
  dir: string;
  path: string;
  cleanup: () => Promise<void>;
}

async function fixture(name: string, model: Model): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), `smv-${name}-`));
  const path = join(dir, "model.json");
  await writeFile(path, `${JSON.stringify(model, null, 2)}\n`, "utf8");
  return {
    dir,
    path,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

const port = (
  id: string,
  direction: "in" | "out",
  data: string,
  bind?: Array<[string, string]>,
) => ({
  id,
  direction,
  data,
  ...(bind === undefined ? {} : { bind }),
});

const flow = (
  id: string,
  producer: string,
  consumer: string,
  payload: string,
  kind: "external-input" | "internal-transfer" | "external-output" | "side-effect" = "internal-transfer",
) => ({
  id,
  chains: [{ id: `chain-${id}`, step: 1 }],
  kind,
  direction: kind === "external-input" ? "response" : kind === "external-output" ? "request" : "internal",
  producer,
  consumer,
  payload,
  trigger: `trigger ${id}`,
  postcondition: `post ${id}`,
});

const connection = (
  data: string,
  from: [string, string],
  to: [string, string],
  declaredFlow: ReturnType<typeof flow>,
) => ({
  data,
  from,
  to: [to],
  flow: declaredFlow,
});

function chainsFor(...declaredFlows: Array<ReturnType<typeof flow>>) {
  const seen = new Set<string>();
  return declaredFlows
    .flatMap((item) => item.chains)
    .filter((chain) => {
      if (seen.has(chain.id)) return false;
      seen.add(chain.id);
      return true;
    })
    .map((chain) => ({ id: chain.id, name: chain.id }));
}

function multiProviderModel(): Model {
  const fA = flow("f-a", "provider-a", "consumer", "X");
  const fB = flow("f-b", "provider-b", "consumer", "X");
  return {
    id: "multi-provider",
    root: {
      id: "root",
      name: "Root",
      children: [
        { id: "consumer", name: "Consumer", ports: [port("in", "in", "X")] },
        { id: "provider-a", name: "Provider A", ports: [port("out", "out", "X")] },
        { id: "provider-b", name: "Provider B", ports: [port("out", "out", "X")] },
      ],
    },
    data: [{ id: "X", name: "Shared payload" }],
    connections: [
      connection("X", ["provider-a", "out"], ["consumer", "in"], fA),
      connection("X", ["provider-b", "out"], ["consumer", "in"], fB),
    ],
    chains: chainsFor(fA, fB),
  };
}

function ambiguousEntryModel(): Model {
  const f1 = flow("f-one", "provider", "consumer", "FIELD-ONE");
  const f2 = flow("f-two", "provider", "consumer", "FIELD-TWO");
  return {
    id: "ambiguous-entry",
    root: {
      id: "root",
      name: "Root",
      children: [
        {
          id: "consumer",
          name: "Consumer",
          ports: [port("in-one", "in", "FIELD-ONE"), port("in-two", "in", "FIELD-TWO")],
        },
        {
          id: "provider",
          name: "Provider",
          ports: [port("out-one", "out", "FIELD-ONE"), port("out-two", "out", "FIELD-TWO")],
        },
      ],
    },
    data: [
      { id: "FIELD-ONE", name: "field-one" },
      { id: "FIELD-TWO", name: "field-two" },
    ],
    connections: [
      connection("FIELD-ONE", ["provider", "out-one"], ["consumer", "in-one"], f1),
      connection("FIELD-TWO", ["provider", "out-two"], ["consumer", "in-two"], f2),
    ],
    chains: chainsFor(f1, f2),
  };
}

function cycleModel(): Model {
  const fAToB = flow("f-a-to-b", "a", "b", "Y");
  const fBToA = flow("f-b-to-a", "b", "a", "X");
  return {
    id: "cycle",
    root: {
      id: "root",
      name: "Root",
      children: [
        {
          id: "a",
          name: "A",
          ports: [port("in-x", "in", "X"), port("out-y", "out", "Y")],
        },
        {
          id: "b",
          name: "B",
          ports: [port("in-y", "in", "Y"), port("out-x", "out", "X")],
        },
      ],
    },
    data: [
      { id: "X", name: "x" },
      { id: "Y", name: "y" },
    ],
    connections: [
      connection("Y", ["a", "out-y"], ["b", "in-y"], fAToB),
      connection("X", ["b", "out-x"], ["a", "in-x"], fBToA),
    ],
    chains: chainsFor(fAToB, fBToA),
  };
}

function nestedModel(): Model {
  const fIn = flow("f-in", "ext-in", "inner-in", "X", "external-input");
  const fOut = flow("f-out", "inner-out", "ext-out", "Y", "external-output");
  return {
    id: "nested",
    root: {
      id: "root",
      name: "Root",
      children: [
        { id: "ext-in", name: "External In", ports: [port("out", "out", "X")] },
        {
          id: "container",
          name: "Container",
          ports: [
            port("in", "in", "X", [["inner-in", "in"]]),
            port("out", "out", "Y", [["inner-out", "out"]]),
          ],
          children: [
            { id: "inner-in", name: "Inner In", ports: [port("in", "in", "X")] },
            { id: "inner-out", name: "Inner Out", ports: [port("out", "out", "Y")] },
          ],
        },
        { id: "ext-out", name: "External Out", ports: [port("in", "in", "Y")] },
      ],
    },
    data: [
      { id: "X", name: "input payload" },
      { id: "Y", name: "output payload" },
    ],
    connections: [
      connection("X", ["ext-in", "out"], ["container", "in"], fIn),
      connection("Y", ["container", "out"], ["ext-out", "in"], fOut),
    ],
    chains: chainsFor(fIn, fOut),
  };
}

function fullWidthModel(): Model {
  const f = flow("f-case", "provider", "consumer", "EmployeeID");
  return {
    id: "case",
    root: {
      id: "root",
      name: "Root",
      children: [
        { id: "consumer", name: "Consumer", ports: [port("in", "in", "EmployeeID")] },
        { id: "provider", name: "Provider", ports: [port("out", "out", "EmployeeID")] },
      ],
    },
    data: [{ id: "EmployeeID", name: "Employee ID" }],
    connections: [connection("EmployeeID", ["provider", "out"], ["consumer", "in"], f)],
    chains: chainsFor(f),
  };
}

function duplicateFlowModel(): Model {
  const f1 = flow("duplicate", "provider", "consumer", "X");
  const f2 = flow("duplicate", "provider", "consumer", "X");
  return {
    id: "duplicate-flow",
    root: {
      id: "root",
      name: "Root",
      children: [
        { id: "consumer", name: "Consumer", ports: [port("in", "in", "X")] },
        { id: "provider", name: "Provider", ports: [port("out", "out", "X")] },
      ],
    },
    data: [{ id: "X", name: "payload" }],
    connections: [
      connection("X", ["provider", "out"], ["consumer", "in"], f1),
      connection("X", ["provider", "out"], ["consumer", "in"], f2),
    ],
    chains: chainsFor(f1, f2),
  };
}

test("query module returns module info, boundary flows and ordered chains", async () => {
  const result = await runCli(["query", "module", "model/system.json", "--id", "trip-persistence"]);
  assert.equal(result.code, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.schemaVersion, 1);
  assert.equal(body.command, "query module");
  assert.equal(body.module.id, "trip-persistence");
  assert.equal(body.module.name, "出差持久化");
  assert.deepEqual(body.module.path.slice(-1), ["trip-persistence"]);
  assert.equal(body.incoming.length, 1);
  assert.equal(body.incoming[0].id, "F-C-DF-TRIP-PERSIST");
  assert.deepEqual(
    body.incoming[0].chain.map((step: any) => step.moduleId),
    ["trip-service", "trip-persistence"],
  );
  assert.ok(body.incoming[0].from && body.incoming[0].to);
  assert.ok(body.incoming[0].chain.some((step: any) => step.role === "end"));
});

test("query module resolves a unique case-insensitive name", async () => {
  const result = await runCli(["query", "module", "model/system.json", "--name", "出差持久化"]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).module.id, "trip-persistence");
});

test("query flow returns ordered chain, edges, data fields and paths", async () => {
  const result = await runCli([
    "query",
    "flow",
    "model/login-system.json",
    "--id",
    "cookie-token-read",
  ]);
  assert.equal(result.code, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.flow.id, "cookie-token-read");
  assert.deepEqual(body.flow.data, {
    id: "session-token",
    name: "SessionToken",
    path: "SessionToken",
    idPath: "session-token",
  });
  assert.equal(body.chains.length, 1);
  assert.ok(body.chains[0].chain.length >= 2);
  assert.ok(body.chains[0].edges.length >= 1);
  assert.ok(body.fields.some((field: any) => field.role === "payload"));
  assert.ok(body.fields.length >= 1);
});

test("trace matches full-width, case-insensitive ids and partial names", async () => {
  const model = await fixture("case", fullWidthModel());
  try {
    const fullWidth = await runCli([
      "trace",
      model.path,
      "--module",
      "consumer",
      "--field",
      "ｅｍｐｌｏｙｅｅｉｄ",
      "--json",
    ]);
    assert.equal(fullWidth.code, 0, fullWidth.stderr);
    const body = JSON.parse(fullWidth.stdout);
    assert.equal(body.tree.match.candidates[0].kind, "exact-id");
    assert.equal(body.tree.providers[0].provider.id, "provider");

    const partial = await runCli([
      "trace",
      model.path,
      "--module",
      "consumer",
      "--field",
      "employee",
      "--json",
    ]);
    assert.equal(partial.code, 0, partial.stderr);
    assert.equal(JSON.parse(partial.stdout).tree.providers[0].provider.id, "provider");
  } finally {
    await model.cleanup();
  }
});

test("trace matches a component field of a composite payload", async () => {
  const result = await runCli([
    "trace",
    "model/login-system.json",
    "--module",
    "password-login",
    "--field",
    "password",
    "--json",
  ]);
  assert.equal(result.code, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.tree.match.candidates[0].kind, "component-id");
  assert.equal(body.tree.providers[0].provider.id, "request-router");
  assert.equal(body.tree.providers[0].match.payload.id, "credentials");
  assert.equal(body.tree.providers[0].match.data.id, "password");
});

test("trace marks multiple providers unresolved instead of choosing one", async () => {
  const model = await fixture("multi", multiProviderModel());
  try {
    const result = await runCli([
      "trace",
      model.path,
      "--module",
      "consumer",
      "--field",
      "X",
      "--json",
    ]);
    assert.equal(result.code, 2, result.stderr);
    const body = JSON.parse(result.stdout);
    assert.equal(body.status, "partial");
    assert.equal(body.unresolved[0].code, "AMBIGUOUS_PROVIDER");
    assert.equal(body.unresolved[0].candidates.length, 2);
    assert.ok(body.tree.providers.every((provider: any) => provider.state === "ambiguous-provider"));
    assert.ok(body.tree.providers.every((provider: any) => provider.inputs.length === 0));
  } finally {
    await model.cleanup();
  }
});

test("trace marks ambiguous data entry unresolved", async () => {
  const model = await fixture("entry", ambiguousEntryModel());
  try {
    const result = await runCli([
      "trace",
      model.path,
      "--module",
      "consumer",
      "--field",
      "field",
      "--json",
    ]);
    assert.equal(result.code, 2, result.stderr);
    const body = JSON.parse(result.stdout);
    assert.equal(body.unresolved[0].code, "AMBIGUOUS_ENTRY");
    assert.equal(body.unresolved[0].candidates.length, 2);
  } finally {
    await model.cleanup();
  }
});

test("trace detects cycles and stops without inventing a provider", async () => {
  const model = await fixture("cycle", cycleModel());
  try {
    const result = await runCli([
      "trace",
      model.path,
      "--module",
      "a",
      "--field",
      "x",
      "--depth",
      "5",
      "--json",
    ]);
    assert.equal(result.code, 0, result.stderr);
    const body = JSON.parse(result.stdout);
    assert.equal(body.status, "resolved");
    assert.equal(body.cycles.length, 1);
    assert.deepEqual(body.cycles[0].modules, ["a", "b", "a"]);
    assert.equal(body.tree.providers[0].provider.id, "b");
    assert.equal(body.tree.providers[0].inputs[0].provider.id, "a");
    assert.equal(body.tree.providers[0].inputs[0].state, "cycle");
  } finally {
    await model.cleanup();
  }
});

test("trace honors the depth limit and reports it as a gap", async () => {
  const result = await runCli([
    "trace",
    "examples/system.json",
    "--module",
    "mapper",
    "--field",
    "record",
    "--depth",
    "1",
    "--json",
  ]);
  assert.equal(result.code, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.tree.providers[0].provider.id, "service");
  assert.equal(body.tree.providers[0].inputs[0].provider.id, "controller");
  assert.equal(body.tree.providers[0].inputs[0].state, "depth-limit");
  assert.ok(body.gaps.some((gap: any) => gap.code === "DEPTH_LIMIT"));
});

test("trace follows two provider levels with real flow evidence", async () => {
  const result = await runCli([
    "trace",
    "examples/system.json",
    "--module",
    "mapper",
    "--field",
    "record",
    "--depth",
    "2",
    "--json",
  ]);
  assert.equal(result.code, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.tree.providers[0].provider.id, "service");
  assert.equal(body.tree.providers[0].inputs[0].provider.id, "controller");
  assert.equal(body.tree.providers[0].record.evidence.flowId, "F-record");
  assert.equal(body.tree.providers[0].inputs[0].record.evidence.flowId, "F-command");
  assert.equal(body.tree.providers[0].inputs[0].record.field, "订单命令");
});

test("trace rejects duplicate flow ids as a model error", async () => {
  const model = await fixture("duplicate", duplicateFlowModel());
  try {
    const result = await runCli([
      "trace",
      model.path,
      "--module",
      "consumer",
      "--field",
      "payload",
      "--json",
    ]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Duplicate flow ID duplicate/);
  } finally {
    await model.cleanup();
  }
});

test("trace is read-only: the model hash is unchanged", async () => {
  const modelPath = join(packageRoot, "model", "system.json");
  const before = sha256(await readFile(modelPath));
  const result = await runCli([
    "trace",
    modelPath,
    "--module",
    "trip-persistence",
    "--field",
    "出差持久化记录",
    "--depth",
    "2",
    "--json",
  ]);
  const after = sha256(await readFile(modelPath));
  assert.equal(result.code, 0, result.stderr);
  assert.equal(before, after);
});

test("trace and query JSON are byte-stable across runs", async () => {
  const first = await runCli([
    "trace",
    "examples/system.json",
    "--module",
    "mapper",
    "--field",
    "record",
    "--json",
  ]);
  const second = await runCli([
    "trace",
    "examples/system.json",
    "--module",
    "mapper",
    "--field",
    "record",
    "--json",
  ]);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout, second.stdout);

  const moduleOne = await runCli(["query", "module", "examples/system.json", "--id", "service"]);
  const moduleTwo = await runCli(["query", "module", "examples/system.json", "--id", "service"]);
  assert.equal(moduleOne.code, 0, moduleOne.stderr);
  assert.equal(moduleOne.stdout, moduleTwo.stdout);
});

test("query module maps external endpoints to internal entries and exits", async () => {
  const model = await fixture("nested", nestedModel());
  try {
    const result = await runCli(["query", "module", model.path, "--id", "container"]);
    assert.equal(result.code, 0, result.stderr);
    const body = JSON.parse(result.stdout);
    assert.equal(body.incoming.length, 1);
    assert.equal(body.outgoing.length, 1);
    const incoming = body.internalBoundaries.incoming[0];
    assert.equal(incoming.endpoint.portId, "in");
    assert.equal(incoming.internal.bound, true);
    assert.deepEqual(
      incoming.internal.entries.map((entry: any) => [entry.moduleId, entry.portId]),
      [["inner-in", "in"]],
    );
    const outgoing = body.internalBoundaries.outgoing[0];
    assert.equal(outgoing.endpoint.portId, "out");
    assert.deepEqual(
      outgoing.internal.entries.map((entry: any) => [entry.moduleId, entry.portId]),
      [["inner-out", "out"]],
    );
  } finally {
    await model.cleanup();
  }
});

test("query flow exposes internal entry and exit mappings on real edges only", async () => {
  const model = await fixture("nested-flow", nestedModel());
  try {
    const result = await runCli(["query", "flow", model.path, "--id", "f-out"]);
    assert.equal(result.code, 0, result.stderr);
    const body = JSON.parse(result.stdout);
    assert.equal(body.chains[0].edges.length, 1);
    const edge = body.chains[0].edges[0];
    assert.equal(edge.from.moduleId, "container");
    assert.equal(edge.from.portId, "out");
    assert.deepEqual(
      edge.from.internal.entries.map((entry: any) => entry.moduleId),
      ["inner-out"],
    );
    assert.equal(edge.to.moduleId, "ext-out");
    assert.equal(edge.to.internal.bound, false);
  } finally {
    await model.cleanup();
  }
});

test("trace records the internal entry of an external input flow", async () => {
  const model = await fixture("nested-trace", nestedModel());
  try {
    const result = await runCli([
      "trace",
      model.path,
      "--module",
      "container",
      "--field",
      "input payload",
      "--json",
    ]);
    assert.equal(result.code, 0, result.stderr);
    const body = JSON.parse(result.stdout);
    assert.equal(body.tree.providers[0].provider.id, "ext-in");
    assert.equal(body.tree.providers[0].state, "external-boundary");
    assert.equal(body.tree.providers[0].entry.moduleId, "inner-in");
    assert.equal(body.boundaries[0].reason, "external-input-flow");

    const outgoing = await runCli([
      "trace",
      model.path,
      "--module",
      "ext-out",
      "--field",
      "output payload",
      "--json",
    ]);
    assert.equal(outgoing.code, 0, outgoing.stderr);
    const outgoingBody = JSON.parse(outgoing.stdout);
    assert.equal(outgoingBody.tree.providers[0].provider.id, "inner-out");
    assert.equal(outgoingBody.tree.providers[0].exit.moduleId, "inner-out");
    assert.equal(outgoingBody.tree.providers[0].entry, null);
  } finally {
    await model.cleanup();
  }
});

test("query commands reject unknown selectors with exit 1", async () => {
  const moduleResult = await runCli(["query", "module", "examples/system.json", "--id", "missing"]);
  assert.equal(moduleResult.code, 1);
  assert.match(moduleResult.stderr, /unknown module id/);

  const flowResult = await runCli(["query", "flow", "examples/system.json", "--id", "missing"]);
  assert.equal(flowResult.code, 1);
  assert.match(flowResult.stderr, /unknown flow id/);
});

test("query works on a projected business model and keeps cross-application unconnected", async () => {
  const flowResult = await runCli([
    "query",
    "flow",
    "examples/business-model.json",
    "--id",
    "F-C-DF-ORDER-CREATE",
  ]);
  assert.equal(flowResult.code, 0, flowResult.stderr);
  const flowBody = JSON.parse(flowResult.stdout);
  assert.equal(flowBody.model.format, "business");
  assert.equal(flowBody.flow.data.name, "OrderCommand");
  assert.deepEqual(
    flowBody.chains[0].chain.map((step: any) => step.moduleId),
    ["system:ordercontroller-7b33a699", "system:orderservice-pay-43318f39"],
  );

  const crossResult = await runCli([
    "query",
    "module",
    "examples/business-model.json",
    "--id",
    "cross:X-CUSTOMER",
  ]);
  assert.equal(crossResult.code, 0, crossResult.stderr);
  const crossBody = JSON.parse(crossResult.stdout);
  assert.equal(crossBody.module.name, "customers");
  assert.deepEqual(crossBody.incoming, []);
  assert.deepEqual(crossBody.outgoing, []);
  assert.deepEqual(crossBody.internal, []);
});
