import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import test from "node:test";
import { createServer } from "../src/server.js";

function rawRequest(baseUrl: string, path: string) {
  const url = new URL(baseUrl);
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
    const req = request({
      hostname: url.hostname,
      port: url.port,
      method: "GET",
      path,
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function withServer(run: (baseUrl: string, modelPath: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "model-viewer-"));
  const modelPath = join(directory, "system.json");
  const bytes = Buffer.from('{"id":"temporary"}\n');
  await writeFile(modelPath, bytes);
  const server = createServer(modelPath);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}`, modelPath);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}

test("serves only the configured model with no-store and leaves bytes unchanged", async () => {
  await withServer(async (baseUrl, modelPath) => {
    const before = await readFile(modelPath);
    const response = await fetch(`${baseUrl}/model`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), before);
    assert.deepEqual(await readFile(modelPath), before);
  });
});

test("rejects non-GET methods with 405", async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/model`, { method: "POST" });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET");
  });
});

test("returns 404 for unknown and traversal paths", async () => {
  await withServer(async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/missing`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/%2e%2e/package.json`)).status, 404);
  });
});

test("rejects raw and repeatedly encoded traversal before URL normalization", async () => {
  await withServer(async (baseUrl, modelPath) => {
    const before = await readFile(modelPath);
    for (const path of [
      "/../model",
      "/%2e%2e/model",
      "/%2E%2E/model",
      "/%252e%252e/model",
      "/model/..%2f..%2fetc/passwd",
      "/model/..%5c..%5cetc/passwd",
    ]) {
      const response = await rawRequest(baseUrl, path);
      assert.equal(response.status, 404, `${path} returns 404`);
      assert.equal(response.body.length, 0, `${path} does not return the model`);
    }
    const model = await rawRequest(baseUrl, "/model");
    assert.equal(model.status, 200);
    assert.equal(model.headers["cache-control"], "no-store");
    assert.deepEqual(model.body, before);
    for (const path of ["/", "/app.js", "/style.css"]) {
      assert.equal((await rawRequest(baseUrl, path)).status, 200, `${path} stays available`);
    }
  });
});
