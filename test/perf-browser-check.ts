import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "../src/server.js";
import { launchCDP } from "./browser-cdp.js";

const root = resolve(new URL("../..", import.meta.url).pathname);
const sleep = (ms: number) =>
  new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));

type PointerEntry = {
  name: string;
  startTime: number;
  duration: number;
  processingStart: number;
  processingEnd: number;
  interactionId: number;
};

type DragSample = {
  name: string;
  moduleId: string;
  plannedDurationMs: number;
  actualDurationMs: number;
  moveCount: number;
  dispatchedMoveCount: number;
  pointerListenerCount: number;
  pointerListenerIntervalsMs: number[];
  pointerDispatchDelaysMs: number[];
  longTasksMs: number[];
  frameIntervalsMs: number[];
  pointerEvents: PointerEntry[];
  interactionDurationsMs: number[];
  runtimeMetrics: Record<string, number>;
  settleLongTasksMs: number[];
  settleRuntimeMetrics: Record<string, number>;
  nodeScreenDelta: { x: number; y: number };
  screenshot: string;
};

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
    p50: at(0.5),
    p75: at(0.75),
    p95: at(0.95),
    max: sorted.at(-1)!,
  };
}

function roundedDistribution(values: number[]): Distribution {
  const result = distribution(values);
  return {
    count: result.count,
    p50: result.p50 === null ? null : Math.round(result.p50 * 10) / 10,
    p75: result.p75 === null ? null : Math.round(result.p75 * 10) / 10,
    p95: result.p95 === null ? null : Math.round(result.p95 * 10) / 10,
    max: result.max === null ? null : Math.round(result.max * 10) / 10,
  };
}

function summarizeDrag(sample: DragSample) {
  return {
    ...sample,
    actualDurationMs: Math.round(sample.actualDurationMs * 10) / 10,
    pointerListenerIntervalsMs: roundedDistribution(
      sample.pointerListenerIntervalsMs,
    ),
    pointerDispatchDelaysMs: roundedDistribution(
      sample.pointerDispatchDelaysMs,
    ),
    longTasksMs: roundedDistribution(sample.longTasksMs),
    frameIntervalsMs: roundedDistribution(sample.frameIntervalsMs),
    settleLongTasksMs: roundedDistribution(sample.settleLongTasksMs),
    pointerEvents: roundedDistribution(
      sample.pointerEvents.map((event) => event.duration),
    ),
    interactionDurationsMs: roundedDistribution(
      sample.interactionDurationsMs,
    ),
    longTaskCountOver50: sample.longTasksMs.length,
    longTaskCountOver200: sample.longTasksMs.filter((value) => value > 200)
      .length,
  };
}

async function main() {
  const mode = process.env.PERF_RUN_LABEL ?? "candidate";
  const evidence =
    process.env.PERF_EVIDENCE_DIR ??
    (await mkdtemp(join(tmpdir(), "system-model-perf-evidence-")));
  const enforce = process.env.PERF_ENFORCE === "1";
  const captureTrace = process.env.PERF_TRACE !== "0";
  const verbose = process.env.PERF_VERBOSE === "1";
  const width = Number(process.env.PERF_WIDTH ?? 1440);
  const height = Number(process.env.PERF_HEIGHT ?? 1000);
  const temp = await mkdtemp(join(tmpdir(), "system-model-perf-browser-"));
  const sourceFiles = [
    "src/react/App.tsx",
    "src/react/mapping.ts",
    "src/react/label-layout.ts",
  ] as const;
  const sourceHashes: Record<string, string> = {};
  for (const file of sourceFiles) {
    sourceHashes[file] = createHash("sha256")
      .update(await readFile(join(root, file)))
      .digest("hex");
  }
  await mkdir(evidence, { recursive: true });

  let server: ReturnType<typeof createServer> | undefined;
  let cdp: Awaited<ReturnType<typeof launchCDP>> | undefined;
  const traceChunks: unknown[] = [];
  const results: Record<string, any> = {
    mode,
    enforced: enforce,
    generatedAt: new Date().toISOString(),
    chromium: null,
    viewport: { width, height },
    model: "model/login-system.json",
    sourceHashes,
    expansion: {},
    drags: {},
    thresholds: {
      p75PointerEventMs: 200,
      p95PointerEventMs: 500,
      longTaskOver200Ms: 0,
      p75PointerDispatchDelayMs: 50,
      p95PointerDispatchDelayMs: 100,
      p95FrameIntervalMs: 100,
    },
  };

  try {
    const modelPath = join(temp, "login-system.json");
    await writeFile(
      modelPath,
      await readFile(join(root, "model/login-system.json")),
    );
    server = createServer(modelPath);
    await new Promise<void>((resolveListen) =>
      server!.listen(0, "127.0.0.1", resolveListen),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    cdp = await launchCDP({ width, height });
    const version = await cdp.call("Browser.getVersion");
    results.chromium = version.result.product;

    const evaluate = async (expression: string) =>
      (
        await cdp!.call("Runtime.evaluate", {
          expression,
          returnByValue: true,
          awaitPromise: true,
        })
      ).result?.result?.value;
    const wait = async (expression: string, label: string) => {
      for (let attempt = 0; attempt < 400; attempt++) {
        if (await evaluate(expression)) return;
        await sleep(100);
      }
      throw new Error(`timeout: ${label}`);
    };
    const screenshot = async (name: string) => {
      const result = await cdp!.call("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      const path = join(evidence, `${name}.png`);
      await writeFile(path, Buffer.from(result.result.data, "base64"));
      return path;
    };
    const ready = () =>
      wait(
        `document.querySelector('#status')?.dataset.state === 'ready'`,
        "ready",
      );
    const resetPage = async () => {
      await cdp!.call("Page.navigate", { url: baseUrl });
      await ready();
      await evaluate(
        `sessionStorage.removeItem('system-model-viewer:view');sessionStorage.removeItem('system-model-viewer:view:scale');sessionStorage.removeItem('system-model-viewer:node-offsets:v1');sessionStorage.removeItem('system-model-viewer:reactflow-viewport')`,
      );
      await cdp!.call("Page.navigate", {
        url: `${baseUrl}?perf=${Date.now()}`,
      });
      await ready();
      await sleep(350);
    };
    const installProbe = async () => {
      await evaluate(`(()=>{
        if(window.__perfProbe) return true;
        const probe={
          longTasks:[],
          pointerEvents:[],
          listenerTimes:[],
          frameTimes:[],
          frameHandle:0,
          handlersInstalled:false,
          reset(){
            this.longTasks=[];
            this.pointerEvents=[];
            this.listenerTimes=[];
            this.frameTimes=[];
          },
          startFrames(){
            cancelAnimationFrame(this.frameHandle);
            const tick=(time)=>{
              this.frameTimes.push(time);
              this.frameHandle=requestAnimationFrame(tick);
            };
            this.frameHandle=requestAnimationFrame(tick);
          },
          stopFrames(){
            cancelAnimationFrame(this.frameHandle);
            this.frameHandle=0;
          }
        };
        window.__perfProbe=probe;
        new PerformanceObserver((list)=>{
          for(const entry of list.getEntries()) probe.longTasks.push({startTime:entry.startTime,duration:entry.duration});
        }).observe({type:'longtask',buffered:false});
        new PerformanceObserver((list)=>{
          for(const entry of list.getEntries()){
            if(entry.entryType!=='event'||!entry.name.startsWith('pointer')) continue;
            probe.pointerEvents.push({
              name:entry.name,
              startTime:entry.startTime,
              duration:entry.duration,
              processingStart:entry.processingStart,
              processingEnd:entry.processingEnd,
              interactionId:entry.interactionId??0
            });
          }
        }).observe({type:'event',buffered:false,durationThreshold:16});
        if(!probe.handlersInstalled){
          window.addEventListener('pointermove',(event)=>{
            const now=performance.now();
            probe.listenerTimes.push({time:now,stamp:event.timeStamp,delay:Math.max(0,now-event.timeStamp)});
          },{capture:true,passive:true});
          probe.handlersInstalled=true;
        }
        return true;
      })()`);
    };
    const readProbe = async () =>
      JSON.parse(
        String(
          await evaluate(`JSON.stringify({
            longTasks:window.__perfProbe.longTasks,
            pointerEvents:window.__perfProbe.pointerEvents,
            listenerTimes:window.__perfProbe.listenerTimes,
            frameTimes:window.__perfProbe.frameTimes,
            runtimeMetrics:window.__viewerPerf ?? {}
          })`),
        ),
      ) as {
        longTasks: { startTime: number; duration: number }[];
        pointerEvents: PointerEntry[];
      listenerTimes: { time: number; stamp: number; delay: number }[];
        frameTimes: number[];
        runtimeMetrics: Record<string, number>;
      };
    const nodePoint = async (moduleId: string) =>
      (await evaluate(`(()=>{
            const node=document.querySelector('.react-flow__node[data-id="module:${moduleId}"]');
            if(!node) return {hit:null};
            node.scrollIntoView({block:'center'});
            const r=node.getBoundingClientRect();
            const fractions=[[0.08,0.08],[0.2,0.08],[0.08,0.2],[0.35,0.12],[0.5,0.5],[0.2,0.5],[0.5,0.2]];
            for(const [fx,fy] of fractions){
              const x=r.left+r.width*fx;
              const y=r.top+r.height*fy;
              const target=document.elementFromPoint(x,y);
              if(target?.closest('.react-flow__node')?.dataset.id===node.dataset.id) return {x,y,hit:node.dataset.id,box:r.toJSON()};
            }
            return {hit:null,box:r.toJSON()};
          })()`)) as {
        hit: string | null;
        x?: number;
        y?: number;
        box?: { left: number; top: number; width: number; height: number };
      };
    const nodeScreen = async (moduleId: string) =>
      (await evaluate(`(()=>{
            const node=document.querySelector('.react-flow__node[data-id="module:${moduleId}"]');
            const r=node?.getBoundingClientRect();
            return r?{left:r.left,top:r.top,width:r.width,height:r.height}:null;
          })()`)) as
        | { left: number; top: number; width: number; height: number }
        | null;
    const expandAll = async (name: string) => {
      await installProbe();
      await evaluate("window.__perfProbe.reset()");
      const started = performance.now();
      await evaluate("document.querySelector('#expand-all')?.click()");
      await wait(
        `document.querySelectorAll('.react-flow__node').length === 21 && document.querySelectorAll('.react-flow__edge').length === 51`,
        `${name}: expanded scene`,
      );
      await sleep(1200);
      const elapsed = performance.now() - started;
      const probe = await readProbe();
      const expansionScreenshot = await screenshot(`${name}-expanded`);
      const longTasks = probe.longTasks.map((entry) => entry.duration);
      results.expansion[name] = {
        elapsedMs: Math.round(elapsed * 10) / 10,
        nodes: await evaluate("document.querySelectorAll('.react-flow__node').length"),
        edges: await evaluate("document.querySelectorAll('.react-flow__edge').length"),
        labels: await evaluate(
          "document.querySelectorAll('.react-flow__edge-textwrapper').length",
        ),
        longTasksMs: roundedDistribution(longTasks),
        longTaskCountOver200: longTasks.filter((value) => value > 200).length,
        screenshot: expansionScreenshot,
      };
    };
    const dragForThreeSeconds = async (
      name: string,
      moduleId: string,
    ): Promise<DragSample> => {
      await evaluate(
        `document.querySelector('.react-flow-canvas')?.scrollIntoView({block:'center'})`,
      );
      await sleep(250);
      const point = await nodePoint(moduleId);
      assert.equal(point.hit, `module:${moduleId}`, `${name}: drag hit target`);
      const before = await nodeScreen(moduleId);
      assert.ok(before, `${name}: node geometry before drag`);
      await installProbe();
      await evaluate(`(()=>{
        window.__perfProbe.reset();
        window.__viewerPerf={
          nodeChanges:0,
          dragFlushes:0,
          labelRuns:0,
          labelMs:0,
          nodeBuilds:0,
          edgeBuilds:0
        };
        window.__perfProbe.startFrames();
      })()`);
      const plannedDurationMs = Number(process.env.PERF_DRAG_MS ?? 3000);
      const moveCount = Number(process.env.PERF_MOVE_COUNT ?? 90);
      const start = performance.now();
      let dispatched = 0;
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mousePressed",
        button: "left",
        clickCount: 1,
        x: point.x!,
        y: point.y!,
      });
      if (verbose) console.error(`[perf] ${name}: pointer down`);
      let lastX = point.x!;
      let lastY = point.y!;
      for (let step = 1; step <= moveCount; step++) {
        const targetAt = start + (plannedDurationMs * step) / moveCount;
        // Always dispatch the full input stream. If the main thread is
        // blocked, the drag takes longer than planned; that wall-clock
        // overrun is itself part of the measurement and must not silently
        // reduce the sample size.
        const remaining = targetAt - performance.now();
        if (remaining > 0) await sleep(remaining);
        const progress = step / moveCount;
        const x =
          point.x! + Math.sin(progress * Math.PI * 4) * 34 + progress * 18;
        const y =
          point.y! + Math.sin(progress * Math.PI * 2) * 24 + progress * 26;
        await cdp!.call("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          buttons: 1,
          x,
          y,
        });
        lastX = x;
        lastY = y;
        dispatched++;
        if (verbose && (step === 1 || step === moveCount || step % 10 === 0)) {
          console.error(`[perf] ${name}: move ${step}/${moveCount}`);
        }
      }
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        button: "left",
        clickCount: 1,
        x: lastX,
        y: lastY,
      });
      if (verbose) console.error(`[perf] ${name}: pointer up`);
      const actualDurationMs = performance.now() - start;
      await evaluate("window.__perfProbe.stopFrames()");
      const duringProbe = await readProbe();
      const duringEnd = Number(await evaluate("performance.now()"));
      await sleep(650);
      const settleProbe = await readProbe();
      const after = await nodeScreen(moduleId);
      assert.ok(after, `${name}: node geometry after drag`);
      const listenerIntervals: number[] = [];
      const dispatchDelays: number[] = [];
      for (let index = 1; index < duringProbe.listenerTimes.length; index++) {
        listenerIntervals.push(
          duringProbe.listenerTimes[index]!.time -
            duringProbe.listenerTimes[index - 1]!.time,
        );
      }
      for (const listener of duringProbe.listenerTimes) {
        dispatchDelays.push(listener.delay);
      }
      const frameIntervals: number[] = [];
      for (let index = 1; index < duringProbe.frameTimes.length; index++) {
        frameIntervals.push(
          duringProbe.frameTimes[index]! - duringProbe.frameTimes[index - 1]!,
        );
      }
      const interactionDurations = new Map<number, number>();
      for (const event of duringProbe.pointerEvents) {
        if (!event.interactionId) continue;
        interactionDurations.set(
          event.interactionId,
          Math.max(interactionDurations.get(event.interactionId) ?? 0, event.duration),
        );
      }
      const dragScreenshot = await screenshot(`${name}-released`);
      return {
        name,
        moduleId,
        plannedDurationMs,
        actualDurationMs,
        moveCount,
        dispatchedMoveCount: dispatched,
        pointerListenerCount: duringProbe.listenerTimes.length,
        pointerListenerIntervalsMs: listenerIntervals,
        pointerDispatchDelaysMs: dispatchDelays,
        longTasksMs: duringProbe.longTasks.map((entry) => entry.duration),
        frameIntervalsMs: frameIntervals,
        pointerEvents: duringProbe.pointerEvents,
        interactionDurationsMs: [...interactionDurations.values()],
        runtimeMetrics: duringProbe.runtimeMetrics,
        settleLongTasksMs: settleProbe.longTasks
          .filter((entry) => entry.startTime >= duringEnd)
          .map((entry) => entry.duration),
        settleRuntimeMetrics: settleProbe.runtimeMetrics,
        nodeScreenDelta: {
          x: after.left - before.left,
          y: after.top - before.top,
        },
        screenshot: dragScreenshot,
      };
    };

    if (captureTrace) {
      cdp.on("Tracing.dataCollected", (params) => {
        if (Array.isArray(params?.value)) traceChunks.push(...params.value);
      });
      await cdp.call("Tracing.start", {
        categories:
          "devtools.timeline,blink.user_timing,v8,disabled-by-default-devtools.timeline",
        transferMode: "ReportEvents",
      });
    }

    await resetPage();
    await expandAll("top-level");
    const topLevel = await dragForThreeSeconds("top-level", "auth-service");
    results.drags.topLevel = summarizeDrag(topLevel);

    await resetPage();
    await expandAll("child");
    const child = await dragForThreeSeconds("child", "decode-cookie");
    results.drags.child = summarizeDrag(child);

    if (captureTrace) {
      const finished = new Promise<void>((resolveTrace) => {
        cdp!.on("Tracing.tracingComplete", () => resolveTrace());
      });
      await cdp.call("Tracing.end");
      await Promise.race([finished, sleep(8000)]);
      const tracePath = join(evidence, `trace-${mode}.json`);
      await writeFile(
        tracePath,
        JSON.stringify({ traceEvents: traceChunks }),
      );
      results.trace = {
        path: tracePath,
        events: traceChunks.length,
        sizeBytes: Buffer.byteLength(JSON.stringify({ traceEvents: traceChunks })),
      };
    }
  } finally {
    await cdp?.close();
    if (server) {
      await new Promise<void>((resolveClose) =>
        server!.close(() => resolveClose()),
      );
    }
    await rm(temp, { recursive: true, force: true });
  }

  const summaryPath = join(evidence, `perf-${mode}.json`);
  await writeFile(summaryPath, JSON.stringify(results, null, 2));
  const top = results.drags.topLevel;
  const child = results.drags.child;
  console.log(
    JSON.stringify(
      {
        mode,
        evidence,
        summaryPath,
        topLevel: {
          actualDurationMs: top.actualDurationMs,
          p75PointerEventMs: top.pointerEvents.p75,
          p95PointerEventMs: top.pointerEvents.p95,
          p75PointerDispatchDelayMs: top.pointerDispatchDelaysMs.p75,
          p95PointerDispatchDelayMs: top.pointerDispatchDelaysMs.p95,
          longTaskCountOver200: top.longTaskCountOver200,
          frameP50: top.frameIntervalsMs.p50,
          frameP95: top.frameIntervalsMs.p95,
        },
        child: {
          actualDurationMs: child.actualDurationMs,
          p75PointerEventMs: child.pointerEvents.p75,
          p95PointerEventMs: child.pointerEvents.p95,
          p75PointerDispatchDelayMs: child.pointerDispatchDelaysMs.p75,
          p95PointerDispatchDelayMs: child.pointerDispatchDelaysMs.p95,
          longTaskCountOver200: child.longTaskCountOver200,
          frameP50: child.frameIntervalsMs.p50,
          frameP95: child.frameIntervalsMs.p95,
        },
      },
      null,
      2,
    ),
  );

  if (enforce) {
    for (const sample of [top, child]) {
      // Chrome may report no Event Timing entries for programmatic mouse
      // moves. The direct dispatch delay (callback time - event timeStamp)
      // remains available for every delivered pointermove and catches main
      // thread starvation.
      assert.ok(
        sample.pointerDispatchDelaysMs.p75 !== null &&
          sample.pointerDispatchDelaysMs.p75 <=
            results.thresholds.p75PointerDispatchDelayMs,
        `${sample.name}: p75 pointer dispatch delay ${sample.pointerDispatchDelaysMs.p75} > ${results.thresholds.p75PointerDispatchDelayMs}ms`,
      );
      assert.ok(
        sample.pointerDispatchDelaysMs.p95 !== null &&
          sample.pointerDispatchDelaysMs.p95 <=
            results.thresholds.p95PointerDispatchDelayMs,
        `${sample.name}: p95 pointer dispatch delay ${sample.pointerDispatchDelaysMs.p95} > ${results.thresholds.p95PointerDispatchDelayMs}ms`,
      );
      if (sample.pointerEvents.count >= 5) {
        assert.ok(
          sample.pointerEvents.p75 !== null &&
            sample.pointerEvents.p75 <= results.thresholds.p75PointerEventMs,
          `${sample.name}: p75 pointer event ${sample.pointerEvents.p75} > ${results.thresholds.p75PointerEventMs}ms`,
        );
        assert.ok(
          sample.pointerEvents.p95 !== null &&
            sample.pointerEvents.p95 <= results.thresholds.p95PointerEventMs,
          `${sample.name}: p95 pointer event ${sample.pointerEvents.p95} > ${results.thresholds.p95PointerEventMs}ms`,
        );
      } else {
        console.log(
          `${sample.name}: Event Timing pointer sample count ${sample.pointerEvents.count}; enforcing dispatch delay instead`,
        );
      }
      assert.ok(
        sample.frameIntervalsMs.p95 !== null &&
          sample.frameIntervalsMs.p95 <=
            results.thresholds.p95FrameIntervalMs,
        `${sample.name}: p95 frame interval ${sample.frameIntervalsMs.p95} > ${results.thresholds.p95FrameIntervalMs}ms`,
      );
      assert.equal(
        sample.longTaskCountOver200,
        results.thresholds.longTaskOver200Ms,
        `${sample.name}: ${sample.longTaskCountOver200} long tasks above 200ms`,
      );
    }
  }
}

await main();
