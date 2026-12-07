import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { createReadOnlyServer } from "../src/cli/serve.js";

const root = resolve(new URL("../..", import.meta.url).pathname);

interface NodeBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

async function main() {
  const evidence =
    process.env.PERSISTENCE_EVIDENCE_DIR ??
    join(root, "evidence", "integration-20261207", "persistence");
  await mkdir(evidence, { recursive: true });
  const model = await readFile(join(root, "model", "system.json"));
  const server = createReadOnlyServer(model, root);
  await new Promise<void>((resolveListen) =>
    server.listen(0, "127.0.0.1", resolveListen),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_BIN
      ? { executablePath: process.env.CHROME_BIN }
      : {}),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const errors: string[] = [];
  const methods: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => methods.push(request.method()));

  const readState = () =>
    page.evaluate(() => {
      const rawView = sessionStorage.getItem("system-model-viewer:view");
      const rawViewport = sessionStorage.getItem(
        "system-model-viewer:reactflow-viewport",
      );
      const rawOffsets = sessionStorage.getItem(
        "system-model-viewer:node-offsets:v1",
      );
      const viewport = rawViewport ? JSON.parse(rawViewport) : undefined;
      const view = rawView ? JSON.parse(rawView) : undefined;
      const offsets = rawOffsets ? JSON.parse(rawOffsets) : {};
      const transform =
        document.querySelector<HTMLElement>(".react-flow__viewport")?.style
          .transform ?? "";
      return {
        transform,
        viewport,
        expandedModules: Array.isArray(view?.expandedModules)
          ? view.expandedModules.length
          : 0,
        offsetIds: Object.keys(offsets),
      };
    });

  const nodeBox = (id: string): Promise<NodeBox | undefined> =>
    page.evaluate((moduleId) => {
      const node = document.querySelector<HTMLElement>(
        `.module-node[data-id="${CSS.escape(moduleId)}"]`,
      );
      if (!node) return undefined;
      const rect = node.getBoundingClientRect();
      return {
        id: moduleId,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
    }, id);

  try {
    await page.goto(baseUrl, { waitUntil: "load", timeout: 20_000 });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>("#status")?.dataset.state ===
        "ready",
      undefined,
      { timeout: 20_000 },
    );
    await page.click("#expand-all");
    await page.waitForTimeout(300);

    const target = await page.evaluate(() => {
      const canvas = document
        .querySelector<HTMLElement>(".react-flow-canvas")!
        .getBoundingClientRect();
      const nodes = [...document.querySelectorAll<HTMLElement>(".module-node")];
      const node = nodes.find((candidate) => {
        const rect = candidate.getBoundingClientRect();
        return (
          rect.x > canvas.x + 80 &&
          rect.y > canvas.y + 80 &&
          rect.right < canvas.right - 80 &&
          rect.bottom < canvas.bottom - 80
        );
      });
      if (!node) return undefined;
      const rect = node.getBoundingClientRect();
      return {
        id: node.dataset.id!,
        x: rect.x + rect.width / 2,
        y: rect.y + rect.height / 2,
      };
    });
    assert.ok(target, "a visible module can be dragged");

    const before = await nodeBox(target.id);
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await page.mouse.move(target.x + 48, target.y + 32, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => {
      const raw = sessionStorage.getItem(
        "system-model-viewer:node-offsets:v1",
      );
      return Boolean(raw && Object.keys(JSON.parse(raw)).length > 0);
    });
    const afterDrag = await nodeBox(target.id);
    assert.ok(before && afterDrag);
    assert.ok(
      Math.abs(afterDrag.x - before.x) > 10 ||
        Math.abs(afterDrag.y - before.y) > 10,
      "dragging changes the module screen position",
    );

    const canvas = await page
      .locator(".react-flow-canvas")
      .boundingBox();
    assert.ok(canvas);
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction(() =>
      Boolean(sessionStorage.getItem("system-model-viewer:reactflow-viewport")),
    );
    await page.waitForTimeout(300);

    const saved = await readState();
    const offsetKey = `module:${target.id}`;
    assert.ok(
      saved.offsetIds.includes(offsetKey),
      `module offset is persisted: ${saved.offsetIds.join(",")}`,
    );
    assert.ok(saved.expandedModules > 0, "expanded modules are persisted");
    assert.ok(saved.transform.length > 0, "viewport transform is active");
    const savedBox = await nodeBox(target.id);
    assert.ok(savedBox);
    await page.screenshot({ path: join(evidence, "persistence-before-reload.png") });

    await page.reload({ waitUntil: "load", timeout: 20_000 });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLElement>("#status")?.dataset.state ===
        "ready",
      undefined,
      { timeout: 20_000 },
    );
    await page.waitForTimeout(500);
    const restored = await readState();
    const restoredBox = await nodeBox(target.id);
    assert.ok(restoredBox);
    assert.equal(restored.transform, saved.transform, "viewport transform is restored");
    assert.ok(
      restored.offsetIds.includes(offsetKey),
      "module offset survives reload",
    );
    assert.ok(
      Math.abs(restoredBox.x - savedBox.x) < 2 &&
        Math.abs(restoredBox.y - savedBox.y) < 2,
      "dragged module returns to its persisted screen position",
    );
    assert.ok(restored.expandedModules > 0, "expanded scene survives reload");
    await page.screenshot({ path: join(evidence, "persistence-after-reload.png") });

    const summary = {
      viewport: "1440x900",
      draggedModule: target.id,
      before,
      afterDrag,
      savedBox,
      restoredBox,
      saved: {
        transform: saved.transform,
        offsetIds: saved.offsetIds,
        expandedModules: saved.expandedModules,
      },
      restored: {
        transform: restored.transform,
        offsetIds: restored.offsetIds,
        expandedModules: restored.expandedModules,
      },
      requests: Object.fromEntries(
        methods.reduce((map, method) => {
          map.set(method, (map.get(method) ?? 0) + 1);
          return map;
        }, new Map<string, number>()),
      ),
      errors,
    };
    await writeFile(
      join(evidence, "persistence-summary.json"),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    assert.deepEqual(errors, [], "no console errors or page exceptions");
    assert.deepEqual(
      [...new Set(methods)].filter((method) => method !== "GET"),
      [],
      "persistence verification issues no write requests",
    );
  } finally {
    await browser.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
