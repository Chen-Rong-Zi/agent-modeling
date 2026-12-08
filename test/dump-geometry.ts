import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const baseUrl = process.env.DUMP_URL;
const out = process.env.DUMP_OUT ?? "geometry-dump.json";
const expand = (process.env.DUMP_EXPAND ?? "1") !== "0";
const drag = (process.env.DUMP_DRAG ?? "1") !== "0";
const moduleId = process.env.DUMP_MODULE ?? "cash-advance-application";
const width = Number(process.env.DUMP_WIDTH ?? 1440);
const height = Number(process.env.DUMP_HEIGHT ?? 900);
if (!baseUrl) throw new Error("DUMP_URL is required");

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}),
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage({ viewport: { width, height } });
await page.goto(baseUrl, { waitUntil: "load", timeout: 20000 });
for (let attempt = 0; attempt < 400; attempt++) {
  if (
    (await page.evaluate(
      () =>
        (document.querySelector("#status") as HTMLElement | null)?.dataset
          .state,
    )) === "ready"
  )
    break;
  await new Promise((resolve) => setTimeout(resolve, 100));
}
await page.evaluate(() => {
  for (const key of [
    "system-model-viewer:view",
    "system-model-viewer:view:scale",
    "system-model-viewer:node-offsets:v1",
    "system-model-viewer:reactflow-viewport",
  ])
    sessionStorage.removeItem(key);
});
await page.goto(`${baseUrl}?dump=${Date.now()}`, { waitUntil: "load" });
for (let attempt = 0; attempt < 400; attempt++) {
  if (
    (await page.evaluate(
      () =>
        (document.querySelector("#status") as HTMLElement | null)?.dataset
          .state,
    )) === "ready"
  )
    break;
  await new Promise((resolve) => setTimeout(resolve, 100));
}
await new Promise((resolve) => setTimeout(resolve, 600));
if (expand) {
  await page.click("#expand-all");
  for (let attempt = 0; attempt < 900; attempt++) {
    const counts = await page.evaluate(() => ({
      nodes: document.querySelectorAll(".react-flow__node").length,
      edges: document.querySelectorAll(".react-flow__edge").length,
    }));
    if (counts.nodes > 6 && counts.edges > 76) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await page
    .waitForFunction(
      () =>
        (window as unknown as { __edgeLabelLayout?: unknown })
          .__edgeLabelLayout !== undefined,
      undefined,
      { timeout: 30000 },
    )
    .catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 1500));
}

const capture = async () =>
  page.evaluate(() => {
    const groups = [
      ...document.querySelectorAll<SVGGElement>(".react-flow__edge"),
    ];
    return {
      edges: groups.map((group) => {
        const path = group.querySelector<SVGPathElement>(
          ".react-flow__edge-path",
        );
        const label = group.querySelector<SVGGElement>(
          ".react-flow__edge-textwrapper",
        );
        const anchor = group.querySelector<SVGGElement>(
          ".flow-edge-label-anchor",
        );
        const read = (value: string | null | undefined) => {
          const match =
            /translate\(\s*(-?[\d.]+)(?:px)?[\s,]+(-?[\d.]+)(?:px)?\s*\)/.exec(
              value ?? "",
            );
          return match
            ? { x: Number(match[1]), y: Number(match[2]) }
            : { x: 0, y: 0 };
        };
        const labelAnchor = read(anchor?.getAttribute("transform"));
        const labelOffset = read(label?.getAttribute("transform"));
        const labelPosition = {
          x: labelAnchor.x + labelOffset.x,
          y: labelAnchor.y + labelOffset.y,
        };
        return {
          id: group.dataset.id,
          d: path?.getAttribute("d") ?? null,
          label: `translate(${labelPosition.x} ${labelPosition.y})`,
          source: group.querySelector<SVGElement>(".flow-edge-content")
            ?.dataset.sourceNode,
          target: group.querySelector<SVGElement>(".flow-edge-content")
            ?.dataset.targetNode,
          sourceHandle: group.querySelector<SVGElement>(".flow-edge-content")
            ?.dataset.sourceHandle,
          targetHandle: group.querySelector<SVGElement>(".flow-edge-content")
            ?.dataset.targetHandle,
        };
      }),
    };
  });

const before = await capture();
const labelJobsBefore = await page.evaluate(
  () =>
    (window as unknown as { __viewerPerf?: { labelJobsDone?: number } })
      .__viewerPerf
      ?.labelJobsDone ?? -1,
);
let point:
  | { x: number; y: number; hit: string | null }
  | undefined;
if (drag) {
  const found = await page.evaluate((id) => {
    const node = document.querySelector(
      `.react-flow__node[data-id="module:${id}"]`,
    ) as HTMLElement | null;
    if (!node) return { hit: null, x: 0, y: 0 };
    node.scrollIntoView({ block: "center" });
    const rect = node.getBoundingClientRect();
    for (const [fx, fy] of [
      [0.08, 0.08],
      [0.2, 0.08],
      [0.08, 0.2],
      [0.35, 0.12],
      [0.5, 0.5],
      [0.2, 0.5],
      [0.5, 0.2],
    ]) {
      const x = rect.left + rect.width * fx!;
      const y = rect.top + rect.height * fy!;
      const target = document.elementFromPoint(x, y);
      if (
        target?.closest(".react-flow__node")?.getAttribute("data-id") ===
        node.dataset.id
      )
        return { x, y, hit: node.dataset.id };
    }
    return { hit: null, x: 0, y: 0 };
  }, moduleId);
  point = { x: found.x, y: found.y, hit: found.hit ?? null };
  if (point.hit) {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step++) {
      await page.mouse.move(
        point.x + (48 * step) / 6,
        point.y + (28 * step) / 6,
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    await page.mouse.up();
  }
  if (labelJobsBefore >= 0) {
    await page
      .waitForFunction(
        (before) =>
          ((window as unknown as { __viewerPerf?: { labelJobsDone?: number } })
            .__viewerPerf?.labelJobsDone ?? 0) > before,
        labelJobsBefore,
        { timeout: 20000 },
      )
      .catch(() => undefined);
  } else {
    await new Promise((resolve) => setTimeout(resolve, 3200));
  }
  await new Promise((resolve) =>
    setTimeout(resolve, Number(process.env.DUMP_SETTLE_MS ?? 400)),
  );
}
const after = await capture();
await writeFile(
  out,
  JSON.stringify(
    { baseUrl, expand, drag, moduleId, point, before, after },
    null,
    2,
  ),
);
console.log(
  JSON.stringify({
    out,
    edges: before.edges.length,
    dragged: Boolean(point?.hit),
  }),
);
await browser.close();
