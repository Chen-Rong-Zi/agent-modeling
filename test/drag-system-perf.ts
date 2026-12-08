import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { createServer } from "../src/server.js";

const root = resolve(new URL("../..", import.meta.url).pathname);
const sleep = (ms: number) =>
  new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));

type Distribution = {
  count: number;
  p50: number | null;
  p75: number | null;
  p95: number | null;
  max: number | null;
};

function distribution(values: number[]): Distribution {
  if (!values.length) {
    return { count: 0, p50: null, p75: null, p95: null, max: null };
  }
  const sorted = [...values].sort((left, right) => left - right);
  const at = (ratio: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * ratio))]!;
  return {
    count: sorted.length,
    p50: Math.round(at(0.5) * 10) / 10,
    p75: Math.round(at(0.75) * 10) / 10,
    p95: Math.round(at(0.95) * 10) / 10,
    max: Math.round(sorted.at(-1)! * 10) / 10,
  };
}

type ProfileNode = {
  id: number;
  callFrame: {
    functionName: string;
    url: string;
    lineNumber: number;
  };
};

function profileSelfTimes(profile: {
  nodes: ProfileNode[];
  samples?: number[];
  timeDeltas?: number[];
}) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map<string, number>();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  for (let index = 0; index < samples.length; index++) {
    const node = byId.get(samples[index]!);
    if (!node) continue;
    const name = node.callFrame.functionName || "(anonymous)";
    const micros = Math.max(0, deltas[index] ?? 0);
    self.set(name, (self.get(name) ?? 0) + micros);
  }
  return [...self]
    .map(([name, micros]) => ({ name, ms: Math.round(micros / 100) / 10 }))
    .sort((left, right) => right.ms - left.ms)
    .slice(0, 20);
}

async function main() {
  const modelName = process.env.PERF_MODEL ?? "model/system.json";
  const moduleId =
    process.env.PERF_MODULE ?? "cash-advance-application";
  const width = Number(process.env.PERF_WIDTH ?? 1440);
  const height = Number(process.env.PERF_HEIGHT ?? 900);
  const moveCount = Number(process.env.PERF_MOVE_COUNT ?? 60);
  const dragMs = Number(process.env.PERF_DRAG_MS ?? 1500);
  const expand = (process.env.PERF_EXPAND ?? "1") !== "0";
  const legacy = process.env.PERF_LEGACY === "1";
  const mode = process.env.PERF_RUN_LABEL ?? "baseline";
  const evidence =
    process.env.PERF_EVIDENCE_DIR ??
    (await mkdtemp(join(tmpdir(), "smv-drag-perf-")));
  await mkdir(evidence, { recursive: true });

  const temp = await mkdtemp(join(tmpdir(), "smv-drag-perf-model-"));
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
    ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),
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
  const session = await page.context().newCDPSession(page);
  const result: Record<string, unknown> = {
    mode,
    model: modelName,
    moduleId,
    viewport: { width, height },
    expand,
    moveCount,
    dragMs,
    generatedAt: new Date().toISOString(),
  };

  try {
    await page.goto(baseUrl, { waitUntil: "load", timeout: 20000 });
    for (let attempt = 0; attempt < 400; attempt++) {
      const state = await page.evaluate(
        () =>
          (document.querySelector("#status") as HTMLElement | null)?.dataset
            .state,
      );
      if (state === "ready") break;
      await sleep(100);
    }
    await page.evaluate(() => {
      for (const key of [
        "system-model-viewer:view",
        "system-model-viewer:view:scale",
        "system-model-viewer:node-offsets:v1",
        "system-model-viewer:reactflow-viewport",
      ]) {
        sessionStorage.removeItem(key);
      }
    });
    await page.goto(`${baseUrl}?perf=${Date.now()}`, {
      waitUntil: "load",
      timeout: 20000,
    });
    for (let attempt = 0; attempt < 400; attempt++) {
      const state = await page.evaluate(
        () =>
          (document.querySelector("#status") as HTMLElement | null)?.dataset
            .state,
      );
      if (state === "ready") break;
      await sleep(100);
    }
    await sleep(500);

    const beforeExpand = await page.evaluate(() => ({
      nodes: document.querySelectorAll(".react-flow__node").length,
      edges: document.querySelectorAll(".react-flow__edge").length,
      labels: document.querySelectorAll(".react-flow__edge-textwrapper")
        .length,
      dom: document.querySelectorAll("*").length,
    }));
    result.beforeExpand = beforeExpand;

    if (expand) {
      await page.evaluate(() => {
        const probe = { longTasks: [] as number[], frames: [] as number[] };
        (
          window as never as { __expandProbe: typeof probe }
        ).__expandProbe = probe;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            probe.longTasks.push(Math.round(entry.duration));
          }
        }).observe({ type: "longtask", buffered: false });
        let on = true;
        const tick = (time: number) => {
          if (!on) return;
          probe.frames.push(time);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        (
          window as never as { __stopExpand: () => void }
        ).__stopExpand = () => {
          on = false;
        };
        (
          window as never as { __viewerPerf: Record<string, number> }
        ).__viewerPerf = {
          nodeChanges: 0,
          dragFlushes: 0,
          labelRuns: 0,
          labelMs: 0,
          labelSlices: 0,
          labelMaxSliceMs: 0,
          labelJobsDone: 0,
          nodeBuilds: 0,
          edgeBuilds: 0,
          edgeMountBatches: 0,
          sceneMs: 0,
          nodeMs: 0,
          edgeMs: 0,
          settleChunks: 0,
          dragAffectedEdges: 0,
          dragFastPaths: 0,
          dragFallbacks: 0,
          dragMs: 0,
        };
        (
          window as never as { __edgePerf: Record<string, number> }
        ).__edgePerf = {
          renders: 0,
          routeRuns: 0,
          routeMs: 0,
          cacheHits: 0,
        };
        (
          window as never as { __viewerSettleTrace: unknown[] }
        ).__viewerSettleTrace = [];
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
            requestAnimationFrame(() => {
              resolveFeedback(performance.now() - clicked);
            });
          }),
        clickAt,
      );
      if (!legacy) {
        await page.waitForFunction(
          () =>
            document
              .querySelector("#expand-all")
              ?.getAttribute("aria-busy") === "true",
          undefined,
          { timeout: 30000 },
        );
      }
      await page.waitForFunction(
        (nodes) =>
          document.querySelectorAll(".react-flow__node").length > nodes,
        beforeExpand.nodes,
        { timeout: 30000 },
      );
      if (legacy) {
        await page.waitForFunction(
          (edges) =>
            document.querySelectorAll(".react-flow__edge").length > edges,
          beforeExpand.edges,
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
      const labelsBefore = await page.evaluate(
        () =>
          (window as never as { __viewerPerf?: { labelJobsDone?: number } })
            .__viewerPerf?.labelJobsDone ?? 0,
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
      } else {
        await page
          .waitForFunction(
            (before) =>
              ((window as never as {
                __viewerPerf?: { labelJobsDone?: number };
              }).__viewerPerf?.labelJobsDone ?? 0) > before,
            labelsBefore,
            { timeout: 30000 },
          )
          .catch(() => undefined);
      }
      const labelsDoneMs = await page.evaluate(
        (clicked) => performance.now() - clicked,
        clickAt,
      );
      await sleep(150);
      const expandProbe = await page.evaluate(() => {
        (
          window as never as { __stopExpand: () => void }
        ).__stopExpand();
        const probe = (
          window as never as {
            __expandProbe: { longTasks: number[]; frames: number[] };
          }
        ).__expandProbe;
        const intervals: number[] = [];
        for (let index = 1; index < probe.frames.length; index++) {
          intervals.push(
            probe.frames[index]! - probe.frames[index - 1]!,
          );
        }
        return {
          longTasks: probe.longTasks,
          frames: intervals,
          runtimeMetrics: (
            window as never as { __viewerPerf: Record<string, number> }
          ).__viewerPerf,
          edgePerf: (
            window as never as { __edgePerf: Record<string, number> }
          ).__edgePerf,
        };
      });
      result.expand = {
        firstFeedbackMs: Math.round(firstFeedbackMs * 10) / 10,
        edgesMountedMs: Math.round(edgesMountedMs * 10) / 10,
        labelsDoneMs: Math.round(labelsDoneMs * 10) / 10,
        longTasks: expandProbe.longTasks,
        longTaskCountOver200: expandProbe.longTasks.filter(
          (value) => value > 200,
        ).length,
        frameIntervals: distribution(expandProbe.frames),
        longestFrameIntervals: [...expandProbe.frames]
          .sort((left, right) => right - left)
          .slice(0, 12)
          .map((value) => Math.round(value * 10) / 10),
        runtimeMetrics: expandProbe.runtimeMetrics,
        edgePerf: expandProbe.edgePerf,
      };
      await page
        .waitForFunction(
          () =>
            (window as unknown as { __edgeLabelLayout?: unknown })
              .__edgeLabelLayout !== undefined,
          undefined,
          { timeout: 30000 },
        )
        .catch(() => undefined);
      await sleep(300);
    }
    const expanded = await page.evaluate(() => ({
      nodes: document.querySelectorAll(".react-flow__node").length,
      edges: document.querySelectorAll(".react-flow__edge").length,
      labels: document.querySelectorAll(".react-flow__edge-textwrapper")
        .length,
      dom: document.querySelectorAll("*").length,
    }));
    result.expanded = expanded;

    const point = await page.evaluate((id) => {
      const node = document.querySelector(
        `.react-flow__node[data-id="module:${id}"]`,
      ) as HTMLElement | null;
      if (!node) return { hit: null as string | null };
      node.scrollIntoView({ block: "center" });
      const rect = node.getBoundingClientRect();
      const fractions = [
        [0.08, 0.08],
        [0.2, 0.08],
        [0.08, 0.2],
        [0.35, 0.12],
        [0.5, 0.5],
        [0.2, 0.5],
        [0.5, 0.2],
      ];
      for (const [fx, fy] of fractions) {
        const x = rect.left + rect.width * fx!;
        const y = rect.top + rect.height * fy!;
        const target = document.elementFromPoint(x, y);
        if (
          target?.closest(".react-flow__node")?.getAttribute("data-id") ===
          node.dataset.id
        ) {
          return { x, y, hit: node.dataset.id };
        }
      }
      return { hit: null as string | null, box: rect.toJSON() };
    }, moduleId);
    assert.equal(
      point.hit,
      `module:${moduleId}`,
      `${mode}: drag hit target`,
    );

    const beforeDrag = await page.evaluate(() => {
      const paths = [
        ...document.querySelectorAll<SVGPathElement>(
          ".react-flow__edge-path",
        ),
      ];
      const labels = [
        ...document.querySelectorAll<SVGGElement>(
          ".react-flow__edge-textwrapper",
        ),
      ];
      return {
        paths: paths.map((path) => path.getAttribute("d")),
        labels: labels.map((label) => label.getAttribute("transform")),
      };
    });

    await page.evaluate(() => {
      const probe = {
        longTasks: [] as number[],
        frameTimes: [] as number[],
        pointerDelays: [] as number[],
        longTaskDetails: [] as { d: number; at: number }[],
        frameHandle: 0,
        reset() {
          this.longTasks = [];
          this.frameTimes = [];
          this.pointerDelays = [];
          this.longTaskDetails = [];
        },
        startFrames() {
          cancelAnimationFrame(this.frameHandle);
          const tick = (time: number) => {
            this.frameTimes.push(time);
            this.frameHandle = requestAnimationFrame(tick);
          };
          this.frameHandle = requestAnimationFrame(tick);
        },
        stopFrames() {
          cancelAnimationFrame(this.frameHandle);
          this.frameHandle = 0;
        },
      };
      (window as never as { __dragProbe: typeof probe }).__dragProbe = probe;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          probe.longTasks.push(entry.duration);
          probe.longTaskDetails.push({
            d: Math.round(entry.duration),
            at:
              Math.round(
                (entry.startTime -
                  ((window as never as { __settleAt?: number }).__settleAt ??
                    entry.startTime)) *
                  10,
              ) / 10,
          });
        }
      }).observe({ type: "longtask", buffered: false });
      window.addEventListener(
        "pointermove",
        (event) => {
          probe.pointerDelays.push(
            Math.max(0, performance.now() - event.timeStamp),
          );
        },
        { capture: true, passive: true },
      );
      (
        window as never as {
          __viewerPerf: Record<string, number>;
        }
      ).__viewerPerf = {
        nodeChanges: 0,
        dragFlushes: 0,
        labelRuns: 0,
        labelMs: 0,
        labelSlices: 0,
        labelMaxSliceMs: 0,
        labelJobsDone: 0,
        nodeBuilds: 0,
        edgeBuilds: 0,
        edgeMountBatches: 0,
        sceneMs: 0,
        nodeMs: 0,
        edgeMs: 0,
        settleChunks: 0,
        dragAffectedEdges: 0,
        dragFastPaths: 0,
        dragFallbacks: 0,
        dragMs: 0,
      };
      (
        window as never as {
          __edgePerf: Record<string, number>;
        }
      ).__edgePerf = { renders: 0, routeRuns: 0, routeMs: 0, cacheHits: 0 };
      (
        window as never as {
          __dragRouteStats: {
            ok: number;
            fail: number;
            exact: number;
            rejections: unknown[];
          };
        }
      ).__dragRouteStats = { ok: 0, fail: 0, exact: 0, rejections: [] };
    });

    await session.send("Profiler.enable");
    await session.send("Profiler.setSamplingInterval", { interval: 200 });
    await session.send("Profiler.start");
    await page.evaluate(() => {
      const probe = (
        window as never as {
          __dragProbe: {
            reset(): void;
            startFrames(): void;
          };
        }
      ).__dragProbe;
      probe.reset();
      probe.startFrames();
    });

    const start = performance.now();
    let lastX = point.x!;
    let lastY = point.y!;
    await page.mouse.move(lastX, lastY);
    await page.mouse.down();
    for (let step = 1; step <= moveCount; step++) {
      const targetAt = start + (dragMs * step) / moveCount;
      const remaining = targetAt - performance.now();
      if (remaining > 0) await sleep(remaining);
      const progress = step / moveCount;
      lastX = point.x! + Math.sin(progress * Math.PI * 4) * 34 + progress * 18;
      lastY = point.y! + Math.sin(progress * Math.PI * 2) * 24 + progress * 26;
      await page.mouse.move(lastX, lastY);
    }
    const actualDurationMs = performance.now() - start;
    await page.evaluate(() => {
      (
        window as never as {
          __dragProbe: { stopFrames(): void };
        }
      ).__dragProbe.stopFrames();
    });
    const during = await page.evaluate(() => {
      const probe = (
        window as never as {
          __dragProbe: {
            longTasks: number[];
            frameTimes: number[];
            pointerDelays: number[];
          };
        }
      ).__dragProbe;
      return {
        longTasks: probe.longTasks,
        frameTimes: probe.frameTimes,
        pointerDelays: probe.pointerDelays,
        runtimeMetrics: (
          window as never as { __viewerPerf: Record<string, number> }
        ).__viewerPerf,
        edgePerf: (
          window as never as { __edgePerf: Record<string, number> }
        ).__edgePerf,
        dragRouteStats: (
          window as never as { __dragRouteStats: unknown }
        ).__dragRouteStats,
      };
    });
    const profile = await session.send("Profiler.stop");
    await page.evaluate(() => {
      const probe = (
        window as never as {
          __dragProbe: { reset(): void; startFrames(): void };
        }
      ).__dragProbe;
      probe.reset();
      probe.startFrames();
    });
    const settleLabelsBefore = await page.evaluate(
      () =>
        (window as never as { __viewerPerf?: { labelJobsDone?: number } })
          .__viewerPerf?.labelJobsDone ?? 0,
    );
    const settleStart = performance.now();
    await page.evaluate(() => {
      (window as never as { __settleAt: number }).__settleAt =
        performance.now();
    });
    await page.mouse.up();
    if (legacy) {
      await page
        .waitForFunction(
          () =>
            ((window as never as { __viewerPerf?: { labelRuns?: number } })
              .__viewerPerf?.labelRuns ?? 0) > 0,
          undefined,
          { timeout: 30000 },
        )
        .catch(() => undefined);
      await sleep(1500);
    } else {
      await page
        .waitForFunction(
          (before) =>
            ((window as never as {
              __viewerPerf?: { labelJobsDone?: number };
            }).__viewerPerf?.labelJobsDone ?? 0) > before,
          settleLabelsBefore,
          { timeout: 30000 },
        )
        .catch(() => undefined);
      await sleep(150);
    }
    const settleDurationMs = performance.now() - settleStart;
    await page.evaluate(() => {
      (
        window as never as {
          __dragProbe: { stopFrames(): void };
        }
      ).__dragProbe.stopFrames();
    });
    const afterDrag = await page.evaluate(() => {
      const paths = [
        ...document.querySelectorAll<SVGPathElement>(
          ".react-flow__edge-path",
        ),
      ];
      const labels = [
        ...document.querySelectorAll<SVGGElement>(
          ".react-flow__edge-textwrapper",
        ),
      ];
      return {
        paths: paths.map((path) => path.getAttribute("d")),
        labels: labels.map((label) => label.getAttribute("transform")),
        settleProbe: {
          longTasks: (
            window as never as { __dragProbe: { longTasks: number[] } }
          ).__dragProbe.longTasks,
          longTaskDetails: (
            window as never as {
              __dragProbe: { longTaskDetails: { d: number; at: number }[] };
            }
          ).__dragProbe.longTaskDetails,
          frameTimes: (
            window as never as { __dragProbe: { frameTimes: number[] } }
          ).__dragProbe.frameTimes,
        },
        edgePerf: (
          window as never as { __edgePerf: Record<string, number> }
        ).__edgePerf,
        runtimeMetrics: (
          window as never as { __viewerPerf: Record<string, number> }
        ).__viewerPerf,
      };
    });

    const frameIntervals: number[] = [];
    for (let index = 1; index < during.frameTimes.length; index++) {
      frameIntervals.push(
        during.frameTimes[index]! - during.frameTimes[index - 1]!,
      );
    }
    const settleFrameIntervals: number[] = [];
    for (let index = 1; index < afterDrag.settleProbe.frameTimes.length; index++) {
      settleFrameIntervals.push(
        afterDrag.settleProbe.frameTimes[index]! -
          afterDrag.settleProbe.frameTimes[index - 1]!,
      );
    }
    const geometry = {
      pathsChanged: beforeDrag.paths.filter(
        (path, index) => path !== afterDrag.paths[index],
      ).length,
      pathCountBefore: beforeDrag.paths.length,
      pathCountAfter: afterDrag.paths.length,
      labelsChanged: beforeDrag.labels.filter(
        (label, index) => label !== afterDrag.labels[index],
      ).length,
      labelCountBefore: beforeDrag.labels.length,
      labelCountAfter: afterDrag.labels.length,
      before: beforeDrag,
      after: {
        paths: afterDrag.paths,
        labels: afterDrag.labels,
      },
    };
    result.drag = {
      actualDurationMs: Math.round(actualDurationMs * 10) / 10,
      moveCount,
      frameIntervalsMs: frameIntervals.map(
        (value) => Math.round(value * 10) / 10,
      ),
      frameIntervals: distribution(frameIntervals),
      longestFrameIntervals: [...frameIntervals]
        .sort((left, right) => right - left)
        .slice(0, 12)
        .map((value) => Math.round(value * 10) / 10),
      longTasks: distribution(during.longTasks),
      longTaskList: during.longTasks.map((value) =>
        Math.round(value * 10) / 10,
      ),
      longTaskCountOver200: during.longTasks.filter((value) => value > 200)
        .length,
      pointerDelays: distribution(during.pointerDelays),
      pointerDelaysMs: during.pointerDelays.map(
        (value) => Math.round(value * 10) / 10,
      ),
      runtimeMetrics: during.runtimeMetrics,
      edgePerf: during.edgePerf,
      dragRouteStats: during.dragRouteStats,
      cpuProfileTopSelf: profileSelfTimes(profile.profile),
    };
    result.settle = {
      durationMs: Math.round(settleDurationMs * 10) / 10,
      frameIntervals: distribution(settleFrameIntervals),
      longestFrameIntervals: [...settleFrameIntervals]
        .sort((left, right) => right - left)
        .slice(0, 12)
        .map((value) => Math.round(value * 10) / 10),
      longTasks: distribution(afterDrag.settleProbe.longTasks),
      longTaskList: afterDrag.settleProbe.longTasks.map((value) =>
        Math.round(value * 10) / 10,
      ),
      longTaskDetails: afterDrag.settleProbe.longTaskDetails,
      longTaskCountOver200: afterDrag.settleProbe.longTasks.filter(
        (value) => value > 200,
      ).length,
      runtimeMetrics: afterDrag.runtimeMetrics,
      edgePerf: afterDrag.edgePerf,
    };
    result.geometry = geometry;

    // A second drag right after the first settle must reuse the routed
    // geometry. If it falls back to a fresh layout array, every edge runs the
    // orthogonal router in one commit and the drag start freezes.
    const redragPoint = await page.evaluate((id) => {
      const node = document.querySelector(
        `.react-flow__node[data-id="module:${id}"]`,
      ) as HTMLElement | null;
      if (!node) return { hit: null as string | null };
      node.scrollIntoView({ block: "center" });
      const rect = node.getBoundingClientRect();
      for (const [fx, fy] of [
        [0.2, 0.1],
        [0.08, 0.08],
        [0.5, 0.5],
      ]) {
        const x = rect.left + rect.width * fx!;
        const y = rect.top + rect.height * fy!;
        const target = document.elementFromPoint(x, y);
        if (
          target?.closest(".react-flow__node")?.getAttribute("data-id") ===
          node.dataset.id
        ) {
          return { x, y, hit: node.dataset.id };
        }
      }
      return { hit: null as string | null };
    }, moduleId);
    if (redragPoint.hit) {
      await page.evaluate(() => {
        const probe = (
          window as never as {
            __dragProbe: { reset(): void; startFrames(): void };
          }
        ).__dragProbe;
        probe.reset();
        probe.startFrames();
        (
          window as never as { __edgePerf: Record<string, number> }
        ).__edgePerf = {
          renders: 0,
          routeRuns: 0,
          routeMs: 0,
          cacheHits: 0,
        };
      });
      const redragLabelsBefore = await page.evaluate(
        () =>
          (window as never as { __viewerPerf?: { labelJobsDone?: number } })
            .__viewerPerf?.labelJobsDone ?? 0,
      );
      const redragStart = performance.now();
      await page.evaluate(() => {
        (window as never as { __settleAt: number }).__settleAt =
          performance.now();
      });
      await page.mouse.move(redragPoint.x!, redragPoint.y!);
      await page.mouse.down();
      for (let step = 1; step <= 24; step++) {
        const targetAt = redragStart + (500 * step) / 24;
        const remaining = targetAt - performance.now();
        if (remaining > 0) await sleep(remaining);
        const progress = step / 24;
        await page.mouse.move(
          redragPoint.x! - progress * 28,
          redragPoint.y! + Math.sin(progress * Math.PI * 2) * 18,
        );
      }
      await page.mouse.up();
      await page
        .waitForFunction(
          (before) =>
            ((window as never as {
              __viewerPerf?: { labelJobsDone?: number };
            }).__viewerPerf?.labelJobsDone ?? 0) > before,
          redragLabelsBefore,
          { timeout: 30000 },
        )
        .catch(() => undefined);
      await sleep(150);
      const redrag = await page.evaluate(() => {
        (
          window as never as { __dragProbe: { stopFrames(): void } }
        ).__dragProbe.stopFrames();
        const probe = (
          window as never as {
            __dragProbe: { longTasks: number[]; frameTimes: number[] };
          }
        ).__dragProbe;
        return {
          longTasks: probe.longTasks,
          longTaskDetails: (
            window as never as {
              __dragProbe: { longTaskDetails: { d: number; at: number }[] };
            }
          ).__dragProbe.longTaskDetails,
          frameTimes: probe.frameTimes,
          runtimeMetrics: (
            window as never as { __viewerPerf: Record<string, number> }
          ).__viewerPerf,
          edgePerf: (
            window as never as { __edgePerf: Record<string, number> }
          ).__edgePerf,
        };
      });
      const redragFrames: number[] = [];
      for (let index = 1; index < redrag.frameTimes.length; index++) {
        redragFrames.push(
          redrag.frameTimes[index]! - redrag.frameTimes[index - 1]!,
        );
      }
      result.redrag = {
        frames: distribution(redragFrames),
        longTasks: redrag.longTasks.map((value) =>
          Math.round(value * 10) / 10,
        ),
        longTaskDetails: redrag.longTaskDetails,
        longTaskCountOver200: redrag.longTasks.filter(
          (value) => value > 200,
        ).length,
        runtimeMetrics: redrag.runtimeMetrics,
        edgePerf: redrag.edgePerf,
      };
    }

    const screenshot = await page.screenshot({ animations: "disabled" });
    await writeFile(join(evidence, `${mode}-${width}x${height}.png`), screenshot);
  } finally {
    await browser.close();
    await new Promise<void>((resolveClose) =>
      server.close(() => resolveClose()),
    );
    await rm(temp, { recursive: true, force: true });
  }

  const summaryPath = join(evidence, `drag-${mode}-${width}x${height}.json`);
  await writeFile(summaryPath, JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ summaryPath, ...result }, null, 2));
}

await main();
