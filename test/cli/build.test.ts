import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { packageRoot, runCli } from "./helpers.js";

const viewerModel = join(packageRoot, "examples", "system.json");
const businessModel = join(packageRoot, "examples", "business-model.json");

async function missing(path: string): Promise<boolean> {
  try {
    await access(path);
    return false;
  } catch {
    return true;
  }
}

test("build writes a self-contained static site with embedded model and relative assets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-static-build-"));
  try {
    const out = join(directory, "site");
    const result = await runCli([
      "build",
      viewerModel,
      "--out",
      out,
      "--title",
      "Static <Viewer> & Test",
    ]);
    assert.equal(result.code, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /Built static viewer/);

    const [index, embedded, app, style] = await Promise.all([
      readFile(join(out, "index.html"), "utf8"),
      readFile(join(out, "model-embedded.js"), "utf8"),
      readFile(join(out, "app.js"), "utf8"),
      readFile(join(out, "style.css"), "utf8"),
    ]);
    assert.ok(style.length > 1000);
    assert.match(index, /<title>Static &lt;Viewer&gt; &amp; Test<\/title>/);
    assert.match(index, /href="\.\/style.css"/);
    assert.match(index, /src="\.\/model-embedded\.js"/);
    assert.match(index, /defer src="\.\/app\.js"/);
    assert.doesNotMatch(index, /(?:href|src)="\/(?:style\.css|app\.js|model-embedded\.js)"/);
    assert.doesNotMatch(index, /type="module"/);
    assert.match(index, /content="static"/);

    assert.match(embedded, /^window\.__EMBEDDED_MODEL__ = "/);
    const sandbox: { window: Record<string, unknown> } = { window: {} };
    vm.runInNewContext(embedded, sandbox);
    const model = JSON.parse(String(sandbox.window.__EMBEDDED_MODEL__));
    assert.equal(model.id, "order-payment-example");
    const meta = sandbox.window.__EMBEDDED_MODEL_META__ as Record<string, unknown>;
    assert.equal(meta.file, "system.json");
    assert.equal(meta.title, "Static <Viewer> & Test");
    assert.match(String(meta.sha256), /^[a-f0-9]{64}$/);
    assert.match(String(meta.generator), /^system-model-viewer@/);

    assert.doesNotMatch(app, /["'`]\/model["'`]/);
    assert.doesNotMatch(app, /__SMV_STATIC__/);
    assert.doesNotMatch(app, /^import\s/m);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("build honors an explicit base path and the export alias", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-static-base-"));
  try {
    const out = join(directory, "site");
    const result = await runCli([
      "export",
      viewerModel,
      "--out",
      out,
      "--base-path",
      "/agent-modeling/",
    ]);
    assert.equal(result.code, 0, result.stderr + result.stdout);
    const index = await readFile(join(out, "index.html"), "utf8");
    assert.match(index, /href="\/agent-modeling\/style.css"/);
    assert.match(index, /src="\/agent-modeling\/model-embedded\.js"/);
    assert.match(index, /defer src="\/agent-modeling\/app\.js"/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("build rejects an invalid authored model and leaves no output directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-static-invalid-"));
  try {
    const modelPath = join(directory, "broken.json");
    await writeFile(
      modelPath,
      JSON.stringify({
        id: "broken",
        root: { id: "root" },
        data: [],
        connections: [],
      }),
    );
    const out = join(directory, "site");
    const result = await runCli(["build", modelPath, "--out", out]);
    assert.equal(result.code, 1, result.stderr + result.stdout);
    assert.match(result.stderr, /error:/);
    assert.match(result.stderr, /root/);
    assert.equal(await missing(out), true, "failed validation must not create output");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("build returns exit 2 for malformed JSON and leaves no output directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-static-json-"));
  try {
    const modelPath = join(directory, "broken.json");
    await writeFile(modelPath, "{");
    const out = join(directory, "site");
    const result = await runCli(["build", modelPath, "--out", out]);
    assert.equal(result.code, 2, result.stderr + result.stdout);
    assert.match(result.stderr, /JSON_PARSE|invalid JSON|Expected property name/);
    assert.equal(await missing(out), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("build allows warnings and prints them", async () => {
  const directory = await mkdtemp(join(tmpdir(), "smv-static-warning-"));
  try {
    const out = join(directory, "site");
    const result = await runCli(["build", businessModel, "--out", out]);
    assert.equal(result.code, 0, result.stderr + result.stdout);
    assert.match(result.stderr, /warning/);
    const embedded = await readFile(join(out, "model-embedded.js"), "utf8");
    assert.match(embedded, /__EMBEDDED_MODEL__/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("build requires --out", async () => {
  const result = await runCli(["build", viewerModel]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /requires --out/);
});
