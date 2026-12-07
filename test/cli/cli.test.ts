import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { validateBusinessModel } from "../../src/project/business-model.js";
import { serializeAuthoredModel } from "../../src/project/convert.js";
import {
  businessFixture,
  issueWith,
  mutateJson,
  packageRoot,
  parseIssues,
  rawRequest,
  readJson,
  runCli,
  runCliAt,
  runProcess,
  sha256,
  startServe,
} from "./helpers.js";

const exampleBusiness = join(packageRoot, "examples", "business-model.json");
const exampleViewer = join(packageRoot, "examples", "system.json");

test("validate accepts a valid business model and a valid viewer model", async () => {
  const directBusiness = await runCli(["validate", "examples/business-model.json", "--json"]);
  assert.equal(directBusiness.code, 0, directBusiness.stderr + directBusiness.stdout);
  assert.ok(parseIssues(directBusiness.stdout).every((item) => item.severity === "warning"));

  const business = await runCli(["validate", "examples/business-model.json", "--root", "examples", "--json"]);
  assert.equal(business.code, 0, business.stderr + business.stdout);
  const businessIssues = parseIssues(business.stdout);
  assert.ok(businessIssues.length > 0, "the example should exercise a warning");
  assert.ok(businessIssues.every((item) => item.severity === "warning"));
  assert.ok(businessIssues.some((item) => item.code === "CROSS_APPLICATION_UNCONNECTED"));

  const viewer = await runCli(["validate", "examples/system.json", "--json"]);
  assert.equal(viewer.code, 0, viewer.stderr + viewer.stdout);
  assert.deepEqual(parseIssues(viewer.stdout), []);
});

test("validate falls back to the model directory while an explicit --root stays first", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-model-dir-"));
  try {
    const modelDirectory = join(directory, "models");
    await mkdir(join(modelDirectory, "evidence"), { recursive: true });
    await writeFile(join(modelDirectory, "model.json"), await readFile(exampleBusiness));
    await writeFile(
      join(modelDirectory, "evidence", "sample.txt"),
      await readFile(join(packageRoot, "examples", "evidence", "sample.txt")),
    );

    const fallback = await runCli(["validate", "models/model.json", "--json"], { cwd: directory });
    assert.equal(fallback.code, 0, fallback.stderr + fallback.stdout);
    assert.ok(parseIssues(fallback.stdout).every((item) => item.severity === "warning"));

    const explicitModelDirectory = await runCli(
      ["validate", "models/model.json", "--root", "models", "--json"],
      { cwd: directory },
    );
    assert.equal(explicitModelDirectory.code, 0, explicitModelDirectory.stderr + explicitModelDirectory.stdout);

    await mkdir(join(directory, "evidence"), { recursive: true });
    await writeFile(join(directory, "evidence", "sample.txt"), "one line only\n");
    const explicitRootWins = await runCli(
      ["validate", "models/model.json", "--root", ".", "--json"],
      { cwd: directory },
    );
    assert.equal(explicitRootWins.code, 1, explicitRootWins.stderr + explicitRootWins.stdout);
    assert.ok(
      parseIssues(explicitRootWins.stdout).some((item) => item.code === "EVIDENCE_LINE_OUT_OF_RANGE"),
      explicitRootWins.stdout,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("validate defaults --root to the current working directory", async () => {
  const result = await runCli(["validate", "business-model.json", "--json"], {
    cwd: join(packageRoot, "examples"),
  });
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.ok(parseIssues(result.stdout).every((item) => item.severity === "warning"));
});

test("validate reports malformed JSON as exit 2 and missing top-level fields as exit 1", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-parse-"));
  try {
    const malformed = join(directory, "malformed.json");
    await writeFile(malformed, "{", "utf8");
    const malformedResult = await runCli(["validate", malformed, "--json"]);
    assert.equal(malformedResult.code, 2);
    const malformedIssues = parseIssues(malformedResult.stdout);
    assert.equal(malformedIssues[0]?.code, "JSON_PARSE");
    assert.equal(typeof malformedIssues[0]?.path, "string");
    assert.equal(typeof malformedIssues[0]?.hint, "string");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }

  const fixture = await businessFixture();
  try {
    await mutateJson(fixture.modelPath, (model) => {
      delete model.entities;
    });
    const result = await runCli(["validate", fixture.modelPath, "--root", fixture.root, "--json"]);
    assert.equal(result.code, 1);
    const issue = issueWith(
      parseIssues(result.stdout),
      (item) => item.code === "MISSING_TOP_LEVEL" && item.path === "entities",
    );
    assert.match(String(issue.message), /entities/);
    assert.equal(typeof issue.hint, "string");
  } finally {
    await fixture.cleanup();
  }
});

test("validate locates duplicate ids, dangling refs and evidence failures", async () => {
  const cases: Array<{
    name: string;
    mutate: (model: any) => void;
    code: string;
    path: string;
  }> = [
    {
      name: "duplicate id",
      mutate: (model) => {
        model.actors.splice(1, 0, { ...model.actors[0], name: "客户副本" });
      },
      code: "DUPLICATE_ID",
      path: "actors[1].id",
    },
    {
      name: "dangling evidence reference",
      mutate: (model) => {
        model.actors[0].evidence[0] = "E999";
      },
      code: "EVIDENCE_REF_UNKNOWN",
      path: "actors[0].evidence[0]",
    },
    {
      name: "missing evidence file",
      mutate: (model) => {
        model.evidence[0].file = "evidence/missing.txt";
      },
      code: "EVIDENCE_FILE_MISSING",
      path: "evidence[0].file",
    },
    {
      name: "evidence line out of range",
      mutate: (model) => {
        model.evidence[0].lineEnd = 9999;
      },
      code: "EVIDENCE_LINE_OUT_OF_RANGE",
      path: "evidence[0].lineEnd",
    },
    {
      name: "evidence path escape",
      mutate: (model) => {
        model.evidence[0].file = "../outside.txt";
      },
      code: "EVIDENCE_PATH_ESCAPE",
      path: "evidence[0].file",
    },
  ];

  for (const item of cases) {
    const fixture = await businessFixture();
    try {
      await mutateJson(fixture.modelPath, item.mutate);
      const result = await runCli(["validate", fixture.modelPath, "--root", fixture.root, "--json"]);
      assert.equal(result.code, 1, `${item.name}: ${result.stderr}${result.stdout}`);
      const issues = parseIssues(result.stdout);
      const issue = issueWith(issues, (candidate) => candidate.code === item.code && candidate.path === item.path);
      assert.equal(typeof issue.message, "string");
      assert.equal(typeof issue.hint, "string");
      assert.ok(String(issue.message).length > 0, item.name);
    } finally {
      await fixture.cleanup();
    }
  }
});

test("validate rejects unknown viewer chain references and duplicate chain ids", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-chains-"));
  try {
    const unknown = join(directory, "unknown.json");
    await writeFile(unknown, await readFile(exampleViewer));
    await mutateJson(unknown, (model) => {
      model.connections[0].flow.chains[0].id = "missing-chain";
    });
    const unknownResult = await runCli(["validate", unknown, "--json"]);
    assert.equal(unknownResult.code, 1);
    const unknownIssue = issueWith(
      parseIssues(unknownResult.stdout),
      (item) => item.path === "connections[0].flow.chains[0].id",
    );
    assert.match(String(unknownIssue.message), /Unknown flow chain/);

    const duplicate = join(directory, "duplicate.json");
    await writeFile(duplicate, await readFile(exampleViewer));
    await mutateJson(duplicate, (model) => {
      model.chains.push({ id: "chain-command", name: "重复链" });
    });
    const duplicateResult = await runCli(["validate", duplicate, "--json"]);
    assert.equal(duplicateResult.code, 1);
    const duplicateIssue = issueWith(
      parseIssues(duplicateResult.stdout),
      (item) => item.path === "chains[2].id",
    );
    assert.match(String(duplicateIssue.message), /Duplicate chain ID/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("validate --json emits complete issue objects and only JSON on stdout", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-json-issues-"));
  try {
    const modelPath = join(directory, "schema-invalid.json");
    await writeFile(modelPath, JSON.stringify({
      id: "model",
      root: { id: "root", name: "Root" },
      data: [],
      connections: [],
      unexpected: true,
    }), "utf8");
    const result = await runCli(["validate", modelPath, "--json"]);
    assert.equal(result.code, 1, result.stderr + result.stdout);
    const issues = parseIssues(result.stdout);
    assert.ok(issues.length > 0);
    for (const item of issues) {
      for (const key of ["code", "message", "path", "file", "line", "hint", "severity"]) {
        assert.ok(key in item, `missing ${key}: ${JSON.stringify(item)}`);
      }
      assert.equal(item.severity, "error");
      assert.equal(item.file, null);
      assert.equal(item.line, null);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("serve projects a business model and enforces the read-only boundary", async () => {
  const serve = await startServe(["examples/business-model.json", "--port", "0"]);
  try {
    const root = await rawRequest(serve.port, "GET", "/");
    assert.equal(root.status, 200);
    assert.match(String(root.headers["content-type"]), /text\/html/);

    const response = await rawRequest(serve.port, "GET", "/model");
    assert.equal(response.status, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    const source = await readJson(exampleBusiness);
    const validation = await validateBusinessModel(source, { checkEvidence: false });
    assert.ok(validation.authored, JSON.stringify(validation.errors));
    const expected = Buffer.from(serializeAuthoredModel(validation.authored), "utf8");
    assert.equal(sha256(response.body), sha256(expected));
    assert.deepEqual(response.body, expected);

    const post = await rawRequest(serve.port, "POST", "/model");
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, "GET, HEAD");

    const missing = await rawRequest(serve.port, "GET", "/missing");
    assert.equal(missing.status, 404);

    const traversalPaths = [
      "/../package.json",
      "/%2e%2e/package.json",
      "/%2e%2e%2fpackage.json",
      "/..%2fpackage.json",
      "/%252e%252e/package.json",
      "/..%5cpackage.json",
    ];
    for (const path of traversalPaths) {
      const traversal = await rawRequest(serve.port, "GET", path);
      assert.equal(traversal.status, 404, path);
      assert.ok(!traversal.body.includes("order-payment-example"), path);
    }

    const head = await rawRequest(serve.port, "HEAD", "/model");
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    assert.equal(head.headers["cache-control"], "no-store");
    assert.ok(Number(head.headers["content-length"]) > 0);

    assert.equal((await rawRequest(serve.port, "GET", "/app.js")).status, 200);
    assert.equal((await rawRequest(serve.port, "GET", "/style.css")).status, 200);
  } finally {
    assert.equal(await serve.stop(), 0);
  }
});

test("serve exits 2 before listening for missing or malformed model files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-serve-load-"));
  const blocker = createNetServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const address = blocker.address();
  assert.ok(address && typeof address === "object");
  try {
    const missing = await runCli(["serve", join(directory, "missing.json"), "--port", String(address.port)]);
    assert.equal(missing.code, 2, missing.stderr + missing.stdout);
    assert.match(missing.stderr, /not found|read/i);
    assert.doesNotMatch(missing.stderr, /already in use/i);
    assert.equal(missing.stdout, "");

    const malformedPath = join(directory, "malformed.json");
    await writeFile(malformedPath, "{", "utf8");
    const malformed = await runCli(["serve", malformedPath, "--port", String(address.port)]);
    assert.equal(malformed.code, 2, malformed.stderr + malformed.stdout);
    assert.match(malformed.stderr, /JSON/i);
    assert.doesNotMatch(malformed.stderr, /already in use/i);
    assert.equal(malformed.stdout, "");
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test("serve keeps an AuthoredModel byte-for-byte", async () => {
  const serve = await startServe(["examples/system.json", "--port", "0"]);
  try {
    const response = await rawRequest(serve.port, "GET", "/model");
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, await readFile(exampleViewer));
  } finally {
    assert.equal(await serve.stop(), 0);
  }
});

test("serve --port 0 prints the assigned port and exits 0 on SIGINT", async () => {
  const serve = await startServe(["examples/system.json", "--port", "0"]);
  assert.ok(serve.port > 0);
  assert.match(serve.stdout(), new RegExp(`http://127\\.0\\.0\\.1:${serve.port}`));
  assert.equal(await serve.stop(), 0);
});

test("serve refuses to silently change an occupied port", async () => {
  const blocker = createNetServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const address = blocker.address();
  assert.ok(address && typeof address === "object");
  try {
    const result = await runCli(["serve", "examples/system.json", "--port", String(address.port)]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /already in use/);
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }
});

test("serve projects a model with a shared integration and dataFlow id", async () => {
  const fixture = await businessFixture();
  try {
    await mutateJson(fixture.modelPath, (model) => {
      const sharedId = model.dataFlows[0].id;
      model.integrations[0].id = sharedId;
      model.coverage[1].modelRefs[0] = `integrations.${sharedId}`;
    });

    const validation = await runCli(["validate", fixture.modelPath, "--root", fixture.root, "--json"]);
    assert.equal(validation.code, 0, validation.stderr + validation.stdout);

    const serve = await startServe([fixture.modelPath, "--port", "0"]);
    try {
      const response = await rawRequest(serve.port, "GET", "/model");
      assert.equal(response.status, 200);
      const projected = JSON.parse(response.body.toString("utf8")) as {
        chains: Array<{ id: string }>;
        connections: Array<{ flow?: { id: string; chains: Array<{ id: string }> } }>;
      };
      const chainIds = projected.chains.map((chain) => chain.id);
      assert.equal(new Set(chainIds).size, chainIds.length);
      const flowIds = projected.connections.flatMap((connection) => connection.flow === undefined ? [] : [connection.flow.id]);
      assert.equal(new Set(flowIds).size, flowIds.length);
      const referencedChains = projected.connections.flatMap(
        (connection) => connection.flow?.chains.map((chain) => chain.id) ?? [],
      );
      assert.equal(new Set(referencedChains).size, referencedChains.length);
    } finally {
      assert.equal(await serve.stop(), 0);
    }
  } finally {
    await fixture.cleanup();
  }
});

test("serve --help and validate --help exit 0", async () => {
  for (const args of [["serve", "--help"], ["serve", "-h"], ["validate", "--help"], ["validate", "-h"]]) {
    const result = await runCli(args);
    assert.equal(result.code, 0, `${args.join(" ")}: ${result.stderr}${result.stdout}`);
    assert.match(result.stdout, /Usage: system-model-viewer/);
  }
});

test("npm pack contains only runtime files and runs from the extracted tarball", { timeout: 180_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-pack-"));
  try {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const packed = await runProcess(npm, ["pack", "--pack-destination", directory], {
      cwd: packageRoot,
      timeout: 120_000,
    });
    assert.equal(packed.code, 0, packed.stderr + packed.stdout);
    const tarballs = (await readdir(directory)).filter((name) => name.endsWith(".tgz"));
    assert.equal(tarballs.length, 1, packed.stderr + packed.stdout);
    const tarball = join(directory, tarballs[0]!);

    const listing = await runProcess("tar", ["-tzf", tarball], { cwd: packageRoot });
    assert.equal(listing.code, 0, listing.stderr);
    const entries = listing.stdout.split(/\r?\n/).filter(Boolean);
    for (const required of [
      "package/dist/cli.js",
      "package/dist/public/app.js",
      "package/dist/public/style.css",
      "package/public/index.html",
      "package/bin/system-model-viewer.js",
      "package/examples/business-model.json",
      "package/LICENSE",
      "package/README.md",
    ]) {
      assert.ok(entries.includes(required), `tarball is missing ${required}`);
    }
    for (const forbidden of ["node_modules", "/.audit", "docs/acceptance", "dist/test", ".png"]) {
      assert.ok(!listing.stdout.includes(forbidden), `tarball contains ${forbidden}`);
    }

    const extract = join(directory, "extract");
    await mkdir(extract, { recursive: true });
    const unpacked = await runProcess("tar", ["-xzf", tarball, "-C", extract], { cwd: packageRoot });
    assert.equal(unpacked.code, 0, unpacked.stderr);
    const packageDirectory = join(extract, "package");
    const executable = join(packageDirectory, "bin", "system-model-viewer.js");

    const validation = await runCliAt(
      executable,
      ["validate", "examples/business-model.json", "--json"],
      { cwd: packageDirectory },
    );
    assert.equal(validation.code, 0, validation.stderr + validation.stdout);

    const serve = await startServe(["examples/system.json", "--port", "0"], {
      cwd: packageDirectory,
      executable,
    });
    try {
      const root = await rawRequest(serve.port, "GET", "/");
      assert.equal(root.status, 200);
      assert.match(String(root.headers["content-type"]), /text\/html/);
      assert.ok(root.body.includes("系统模型查看器"));
      assert.equal((await rawRequest(serve.port, "GET", "/app.js")).status, 200);
      assert.equal((await rawRequest(serve.port, "GET", "/style.css")).status, 200);
      const response = await rawRequest(serve.port, "GET", "/model");
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, await readFile(join(packageDirectory, "examples", "system.json")));
    } finally {
      assert.equal(await serve.stop(), 0);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
