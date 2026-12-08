import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "../src/server.js";

const root = resolve(new URL("../..", import.meta.url).pathname);
const sleep = (ms: number) =>
  new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));

function distribution(values: number[]) {
  if (!values.length) return { count: 0, p50: null, p75: null, p95: null, max: null };
  const sorted = [...values].sort((left, right) => left - right);
  const at = (ratio: number) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * ratio))]! * 10) / 10;
  return {
    count: sorted.length,
    p50: at(0.5),
    p75: at(0.75),
    p95: at(0.95),
    max: Math.round(sorted.at(-1)! * 10) / 10,
  };
}

async function main() {
  const modelName = process.env.PERF_MODEL ?? "model/system.json";
  const width = Number(process.env.PERF_WIDTH ?? 1440);
  const height = Number(process.env.PERF_HEIGHT ?? 900);
  const legacy = process.env.PERF_LEGACY === "1";
  const expectedEdges = Number(process.env.PERF_EXPECT_EDGES ?? 237);
  const mode = process.env.PERF_RUN_LABEL ?? "expand";
  const evidence =
    process.env.PERF_EVIDENCE_DIR ??
    (await mkdtemp(join(tmpdir(), "smv-expand-perf-")));
  await mkdir(evidence, { recursive: true });
  const temp = await mkdtemp(join(tmpdir(), "smv-expand-model-"));
  const modelPath = join(temp, "model.json");
  await writeFile(modelPath, await readFile(join(root, modelName)));
  const server = createServer(modelPath);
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
    args: [
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ],
  });
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });
  await page.bringToFront();
  const result: Record<string, unknown> = {
    mode,
    model: modelName,
    viewport: { width, height },
    generatedAt: new Date().toISOString(),
  };
  try {
    await page.goto(baseUrl, { waitUntil: "load", timeout: 20000 });
    await page.waitForFunction(
      () =>
        (document.querySelector("#status") as HTMLElement | null)?.dataset
          .state === "ready",
      undefined,
      { timeout: 20000 },
    );
    await page.evaluate(() => {
      for (const key of [
        "system-model-viewer:view",
        "system-model-viewer:view:scale",
        "system-model-viewer:node-offsets:v1",
        "system-model-viewer:reactflow-viewport",
      ])
        sessionStorage.removeItem(key);
    });
    await page.goto(`${baseUrl}?expand=${Date.now()}`, {
      waitUntil: "load",
      timeout: 20000,
    });
    await page.waitForFunction(
      () =>
        (document.querySelector("#status") as HTMLElement | null)?.dataset
          .state === "ready",
      undefined,
      { timeout: 20000 },
    );
    await sleep(500);
    const before = await page.evaluate(() => ({
      nodes: document.querySelectorAll(".react-flow__node").length,
      edges: document.querySelectorAll(".react-flow__edge").length,
    }));
    await page.evaluate(() => {
      const probe = { longTasks: [] as number[], frames: [] as number[] };
      (window as never as { __expandProbe: typeof probe }).__expandProbe =
        probe;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          probe.longTasks.push(Math.round(entry.duration));
      }).observe({ type: "longtask", buffered: false });
      let on = true;
      const tick = (time: number) => {
        if (!on) return;
        probe.frames.push(time);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      (window as never as { __stopExpand: () => void }).__stopExpand = () => {
        on = false;
      };
    });
    const clickAt = await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>("#expand-all");
      const at = performance.now();
      button?.click();
      return at;
    });
    const firstFeedbackMs = await page.evaluate(
      (clicked) =>
        new Promise<number>((resolveFeedback) => {
          requestAnimationFrame(() =>
            resolveFeedback(performance.now() - clicked),
          );
        }),
      clickAt,
    );
    await page.waitForFunction(
      (nodes) => document.querySelectorAll(".react-flow__node").length > nodes,
      before.nodes,
      { timeout: 30000 },
    );
    if (legacy) {
      await page.waitForFunction(
        (edges) => document.querySelectorAll(".react-flow__edge").length > edges,
        before.edges,
        { timeout: 60000 },
      );
      await sleep(1500);
    } else {
      await page.waitForFunction(
        () =>
          document
            .querySelector("#expand-all")
            ?.getAttribute("aria-busy") === "false",
        undefined,
        { timeout: 30000 },
      );
    }
    const edgesMountedMs = await page.evaluate(
      (clicked) => performance.now() - clicked,
      clickAt,
    );
    if (legacy) {
      await page
        .waitForFunction(
          () =>
            (window as unknown as { __edgeLabelLayout?: unknown })
              .__edgeLabelLayout !== undefined,
          undefined,
          { timeout: 60000 },
        )
        .catch(() => undefined);
      await sleep(1500);
    } else {
      const labelsBefore = await page.evaluate(
        () =>
          (window as never as { __viewerPerf?: { labelJobsDone?: number } })
            .__viewerPerf?.labelJobsDone ?? 0,
      );
      await page
        .waitForFunction(
          (beforeCount) =>
            ((window as never as {
              __viewerPerf?: { labelJobsDone?: number };
            }).__viewerPerf?.labelJobsDone ?? 0) > beforeCount,
          labelsBefore,
          { timeout: 30000 },
        )
        .catch(() => undefined);
      await sleep(150);
    }
    const labelsDoneMs = await page.evaluate(
      (clicked) => performance.now() - clicked,
      clickAt,
    );
    const probe = await page.evaluate(() => {
      (window as never as { __stopExpand: () => void }).__stopExpand();
      const current = (
        window as never as {
          __expandProbe: { longTasks: number[]; frames: number[] };
        }
      ).__expandProbe;
      const intervals: number[] = [];
      for (let index = 1; index < current.frames.length; index++)
        intervals.push(current.frames[index]! - current.frames[index - 1]!);
      return {
        longTasks: current.longTasks,
        frames: intervals,
        runtimeMetrics:
          (window as never as { __viewerPerf?: Record<string, number> })
            .__viewerPerf ?? {},
        edgePerf:
          (window as never as { __edgePerf?: Record<string, number> })
            .__edgePerf ?? {},
        expanded: {
          nodes: document.querySelectorAll(".react-flow__node").length,
          edges: document.querySelectorAll(".react-flow__edge").length,
          labels: document.querySelectorAll(".react-flow__edge-textwrapper")
            .length,
        },
      };
    });
    assert.equal(probe.expanded.edges, expectedEdges, `${mode}: edge count`);
    result.before = before;
    result.expanded = probe.expanded;
    result.firstFeedbackMs = Math.round(firstFeedbackMs * 10) / 10;
    result.edgesMountedMs = Math.round(edgesMountedMs * 10) / 10;
    result.labelsDoneMs = Math.round(labelsDoneMs * 10) / 10;
    result.longTasks = probe.longTasks;
    result.longTaskCountOver200 = probe.longTasks.filter(
      (value) => value > 200,
    ).length;
    result.frameIntervals = distribution(probe.frames);
    result.longestFrameIntervals = [...probe.frames]
      .sort((left, right) => right - left)
      .slice(0, 12)
      .map((value) => Math.round(value * 10) / 10);
    result.runtimeMetrics = probe.runtimeMetrics;
    result.edgePerf = probe.edgePerf;
    const screenshot = await page.screenshot({ animations: "disabled" });
    await writeFile(
      join(evidence, `${mode}-${width}x${height}.png`),
      screenshot,
    );
  } finally {
    await browser.close();
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    );
    await rm(temp, { recursive: true, force: true });
  }
  const summaryPath = join(evidence, `expand-${mode}-${width}x${height}.json`);
  await writeFile(summaryPath, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ summaryPath, ...result }, null, 2));
}

await main();
