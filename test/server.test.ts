import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../src/server.js";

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
  });
});

test("returns 404 for unknown and traversal paths", async () => {
  await withServer(async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/missing`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/%2e%2e/package.json`)).status, 404);
  });
});
