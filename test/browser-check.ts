import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseModel, type AuthoredModel } from "../src/model.js";
import { createServer } from "../src/server.js";
import { inspectPaint } from "./browser-paint.js";
import { inspectCrossingPixels, inspectMarkerSeparation, inspectVisibleRoutePixels } from "./browser-pixels.js";
import { inspectRouteIntegrity } from "./browser-route-integrity.js";
import { inspectAllPaths } from "./browser-geometry.js";
import { checkRegressions } from "./browser-regressions.js";
import { stopBrowser } from "./browser-cleanup.js";

const root = resolve(new URL("../..", import.meta.url).pathname);
const orderModel = {
  id: "order-view",
  root: { id: "root", name: "System", children: [
    { id: "A", name: "A Source", ports: [{ id: "order", direction: "out", data: "order" }] },
    { id: "B", name: "B Processor", ports: [
      { id: "order", direction: "in", data: "order", bind: [["record", "order"], ["observer", "id"]] },
      { id: "request", direction: "out", data: "request", bind: [["record", "request"]] },
      { id: "result", direction: "in", data: "result", bind: [["record", "result"]] },
    ], children: [{ id: "record", name: "Record", ports: [
      { id: "order", direction: "in", data: "order" },
      { id: "request", direction: "out", data: "request" },
      { id: "result", direction: "in", data: "result" },
    ], changes: [{ on: "result", target: "order", text: "支付成功：待支付变为已支付；失败：保持待支付" }] }, { id: "observer", name: "Order ID Observer", ports: [{ id: "id", direction: "in", data: "order-number" }] }] },
    { id: "C", name: "C Receiver", ports: [{ id: "request", direction: "in", data: "request" }, { id: "result", direction: "out", data: "result" }] },
  ] },
  data: [
    { id: "order", name: "Order", components: [{ id: "order-number", name: "Number" }, { id: "order-amount", name: "Amount" }, { id: "order-status", name: "Status", description: "待支付 / 已支付" }] },
    { id: "request", name: "Request", components: [{ id: "request-number", name: "Number" }, { id: "request-amount", name: "Amount", components: [{ id: "amount-value", name: "Value" }, { id: "amount-currency", name: "Currency" }] }] },
    { id: "result", name: "Result" },
  ],
  connections: [
    { data: "order", from: ["A", "order"], to: [["B", "order"]] },
    { data: "request", from: ["B", "request"], to: [["C", "request"]] },
    { data: "result", from: ["C", "result"], to: [["B", "result"]] },
  ],
} satisfies AuthoredModel;

type CDP = { call(method: string, params?: Record<string, unknown>): Promise<any>; on(method: string, listener: (params: any) => void): void; close(): void };
function connectCDP(url: string): Promise<CDP> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map<number, (value: any) => void>();
    const listeners = new Map<string, ((params: any) => void)[]>();
    let id = 0;
    ws.addEventListener("open", () => resolve({
      call(method, params = {}) {
        const callId = ++id;
        return new Promise((done) => { pending.set(callId, done); ws.send(JSON.stringify({ id: callId, method, params })); });
      },
      on(method, listener) { listeners.set(method, [...(listeners.get(method) ?? []), listener]); },
      close: () => ws.close(),
    }));
    ws.addEventListener("error", () => reject(new Error("Chrome DevTools connection failed")));
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) pending.get(message.id)?.(message);
      if (message.id) pending.delete(message.id);
      for (const listener of listeners.get(message.method) ?? []) listener(message.params);
    });
  });
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), "system-model-browser-"));
  const evidence = process.env.VIEWER_EVIDENCE_DIR ?? await mkdtemp(join(tmpdir(), "viewer-evidence-"));
  let browser: ReturnType<typeof spawn> | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  let cdp: CDP | undefined;
  try {
    const modelPath = join(temp, "system.json");
    await writeFile(modelPath, await readFile(join(root, "model/system.json")));
    server = createServer(modelPath);
    await new Promise<void>((resolveListen) => server!.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const profile = join(temp, "chrome");
    browser = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore", detached: true });
    let debuggingPort = "";
    for (let i = 0; i < 100; i++) {
      try { debuggingPort = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]!; break; }
      catch { await new Promise((resolveWait) => setTimeout(resolveWait, 100)); }
    }
    assert.ok(debuggingPort, "Chrome did not open its DevTools port");
    const targetResponse = await fetch(`http://127.0.0.1:${debuggingPort}/json/new?about:blank`, { method: "PUT" });
    assert.equal(targetResponse.status, 200);
    const target = await targetResponse.json() as { webSocketDebuggerUrl: string };
    cdp = await connectCDP(target.webSocketDebuggerUrl);
    const calls = new Map<string, number>();
    cdp.on("Network.requestWillBeSent", ({ request }: { request: { method: string; url: string } }) => calls.set(request.method, (calls.get(request.method) ?? 0) + 1));
    await cdp.call("Network.enable");
    await cdp.call("Page.enable");
    await cdp.call("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
    await mkdir(evidence, { recursive: true });
    const screenshot = async (name: string) => {
      const result = await cdp!.call("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      await writeFile(join(evidence, `${name}.png`), Buffer.from(result.result.data,"base64"));
      const geometry = await inspectAllPaths(evaluate, name);
      const integrity = await inspectRouteIntegrity(evaluate,name);
      const paintAudit = await inspectPaint(evaluate,name);
      await writeFile(join(evidence,`${name}-paint.json`),JSON.stringify(paintAudit,null,2));
      await writeFile(join(evidence, `${name}-integrity.json`), JSON.stringify(integrity,null,2));
      await writeFile(join(evidence, `${name}-geometry.json`), JSON.stringify(geometry, null, 2));
      if (name.startsWith('D06-')) await writeFile(join(evidence,`${name}-continuity.json`),JSON.stringify(inspectVisibleRoutePixels(Buffer.from(result.result.data,"base64"),paintAudit),null,2));
      const separation = inspectMarkerSeparation(Buffer.from(result.result.data,"base64"),paintAudit);
      if (name==='D03-arrow-single-focused'||name==='D03-arrow-double-focused') assert.ok(separation.reduce((n,s)=>n+s.count,0)>50,'actual marker neighborhoods provide nonempty pixel evidence');
      await writeFile(join(evidence,`${name}-separation.json`),JSON.stringify(separation,null,2));
      const png=Buffer.from(result.result.data, "base64");
      await writeFile(join(evidence, `${name}.png`), png);
      if(name==="D03-near-crossing-focused") {
        const pixels=await inspectCrossingPixels(evaluate,png);
        await writeFile(join(evidence, `${name}-pixels.json`),JSON.stringify(pixels,null,2));
      }
    };
    await cdp.call("Page.navigate", { url: baseUrl });
    const evaluate = async (expression: string) => {
      let result: any;
      for (let attempt = 0; attempt < 3; attempt++) {
        result = await cdp!.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, timeout: 15000 });
        if (result.error?.message !== "Internal error") break;
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      if (result.error) throw new Error(result.error.message);
      if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails));
      return result.result?.result?.value;
    };
    const wait = async (expression: string) => {
      for (let i = 0; i < 100; i++) {
        const value = await evaluate(expression);
        if (value) return value;
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      throw new Error(`Timed out waiting for ${expression}`);
    };
    const click = async (selector: string) => {
      const point = await evaluate(`(() => {const n=document.querySelector(${JSON.stringify(selector)}); if(!n) throw new Error('Missing click target'); n.scrollIntoView({block:'nearest'});const r=n.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;const hit=document.elementFromPoint(x,y);return {x,y,hit:!!hit&&(hit===n||n.contains(hit))};})()`);
      if (!point.hit && selector.startsWith("#")) {
        await evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
        return;
      }
      assert.ok(point.hit, `Pointer target is visible and unobstructed: ${selector}`);
      await cdp!.call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: point.x, y: point.y });
      await cdp!.call("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: point.x, y: point.y });
    };
    const load = async (value: unknown, expected: "ready" | "error" = "ready") => {
      await writeFile(modelPath, typeof value === "string" ? value : JSON.stringify(value));
      await evaluate(`new Promise((resolve,reject) => { const timeout=setTimeout(()=>reject(new Error("model load timeout")),10000); const node=document.querySelector('#status');const observer=new MutationObserver(()=>{if(node.dataset.state===${JSON.stringify(expected)}){observer.disconnect();clearTimeout(timeout);resolve(true)}});observer.observe(node,{attributes:true,childList:true});document.querySelector('#refresh').click(); })`);
    };
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
    const defaultScene = await evaluate(`JSON.stringify({title: document.title, viewBox: document.querySelector('#canvas').getAttribute('viewBox'), modules: [...document.querySelectorAll('.module-node')].map(n => [n.dataset.id, n.querySelector('.node-label')?.textContent]), routes: [...document.querySelectorAll('.route')].map(n => n.dataset.id), data: [...document.querySelectorAll('.data-band')].map(n => n.dataset.id), geometry: [...document.querySelectorAll('.module-node rect, .route, .data-band rect')].map(n => ['width' in n ? n.getAttribute('width') : n.getAttribute('d'), n.getAttribute('height')])})`);
    const initial = JSON.parse(defaultScene);
    assert.equal(initial.title, "系统模型查看器");
    assert.match(initial.viewBox, /^0 0 \d+ \d+$/);
    const defaultDescription = await readFile(join(root, "model/system.json"), "utf8");
    assert.deepEqual(initial.modules.map(([id]: [string]) => id), ["refresh-loop", "parse-model", "view-pipeline", "svg-render"]);
    for (const id of ["model-text", "parse-result", "authored-model", "model-index", "scene", "camera", "view-action"]) assert.ok(initial.routes.includes(id), `default route ${id} is visible`);
    const parsedDefault = parseModel(defaultDescription);
    assert.equal(parsedDefault.ok, true, parsedDefault.ok ? "" : JSON.stringify(parsedDefault.issues));
    assert.ok(initial.geometry.every(([shape, height]: [string | null, string | null]) => shape && (shape.startsWith("M ") || Number(shape) > 0) && (height === null || Number(height) > 0)), "SVG elements have non-empty geometry");
    const panInvariant = () => evaluate(`JSON.stringify({
      scale: document.querySelector('#canvas').getScreenCTM().a,
      selected: [...document.querySelectorAll('.module-node.selected,.data-band.selected')].map(node => node.dataset.id),
      modules: [...document.querySelectorAll('.module-node > rect')].map(node => [
        node.parentElement.dataset.id,
        node.getAttribute('x'),
        node.getAttribute('y'),
        node.getAttribute('width'),
        node.getAttribute('height')
      ])
    })`);
    const beforePan = await evaluate("document.querySelector('#canvas').getAttribute('viewBox')");
    const beforePanState = await panInvariant();
    const dragPoint = await evaluate("(()=>{const r=document.querySelector('#canvas').getBoundingClientRect();return{x:r.right-28,y:r.bottom-28}})()");
    await cdp!.call("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, x: dragPoint.x, y: dragPoint.y });
    await cdp!.call("Input.dispatchMouseEvent", { type: "mouseMoved", buttons: 1, x: dragPoint.x - 80, y: dragPoint.y - 36 });
    await cdp!.call("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, x: dragPoint.x - 80, y: dragPoint.y - 36 });
    const afterPan = await evaluate("document.querySelector('#canvas').getAttribute('viewBox')");
    assert.notEqual(afterPan, beforePan, "blank canvas drag pans viewBox");
    assert.deepEqual(JSON.parse(String(await panInvariant())), JSON.parse(String(beforePanState)), "blank canvas drag preserves scale, layout and selection");
    await click("#toggle-inspector");
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#inspector')).display"), "none", "inspector collapses");
    await click("#toggle-inspector");
    assert.notEqual(await evaluate("getComputedStyle(document.querySelector('#inspector')).display"), "none", "inspector reopens");
    await click("#overview");
    await screenshot("default-model-overview");
    const authoredModel = JSON.parse(defaultDescription);
    assert.match(authoredModel.root.description, /当前代码/);
    for (const [parent, child] of [["parse-model", "json-decoder"], ["refresh-loop", "commit-model"], ["view-pipeline", "derive-scene"]]) {
      await evaluate(`document.querySelector('.module-node[data-id="${parent}"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
      await wait(`document.querySelector('#refine')?.hidden === false`);
      await evaluate("document.querySelector('#refine').click()");
      await wait(`document.querySelector('.module-node[data-id="${child}"]')`);
      await screenshot(`default-${parent}-expanded`);
      await evaluate("document.querySelector('#abstract').click()"); await click("#overview");
    }
    const resetDefaultView = async () => {
      await evaluate("sessionStorage.removeItem('system-model-viewer:view');sessionStorage.removeItem('system-model-viewer:view:scale')");
      await cdp!.call("Page.navigate", { url: `${baseUrl}?reset=${Date.now()}` });
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
      await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
      assert.equal(await evaluate(`!!document.querySelector('.module-node[data-id="derive-scene"]')`), false, "reload clears persisted expanded module state");
    };
    for (const chain of [["parse-model", "semantic-index"], ["view-pipeline", "view-state-stage"], ["view-pipeline", "derive-scene", "route-scene"]]) {
      await resetDefaultView();
      for (const [depth, id] of chain.entries()) {
        if (depth === 0) await click("#overview");
        await evaluate(`document.querySelector('.module-node[data-id="${id}"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
        await wait(`document.querySelector('#refine')?.hidden === false`);
        await evaluate("document.querySelector('#refine').click()");
        await screenshot(`default-stage-${id}`);
      }
    }
    await resetDefaultView();
    const expandData = async (id: string, overview = true) => {
      if (overview) await click("#overview");
      await evaluate(`document.querySelector('.data-band[data-id="${id}"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
      await wait(`document.querySelector('#refine')?.hidden === false`);
      const before = await evaluate("document.querySelector('#canvas').getScreenCTM().a");
      await evaluate("document.querySelector('#refine').click()");
      assert.ok(await evaluate("document.querySelector('#canvas').getScreenCTM().a") > before);
      await screenshot(`default-fields-${id}`);
    };
    for (const [depth, id] of ["scene", "scene-geometry", "scene-geometry-edges", "scene-geometry-edges-references"].entries()) await expandData(id, depth === 0);
    await writeFile(join(evidence,"default-deep-fields.json"), JSON.stringify(await evaluate(`({crumbs:document.querySelector('#breadcrumbs').textContent,fields:[...document.querySelectorAll('.data-band[data-id="scene-geometry-edges-references"] > .data-band > .data-label')].map(n=>n.textContent),scale:document.querySelector('#canvas').getScreenCTM().a})`),null,2));
    await resetDefaultView();
    for (const [depth, id] of ["scene", "scene-routes", "scene-routes-from", "scene-routes-from-point"].entries()) await expandData(id, depth === 0);
    await resetDefaultView();
    for (const [depth, id] of ["authored-model", "authored-model-root", "authored-model-root-ports"].entries()) await expandData(id, depth === 0);
    await resetDefaultView();
    for (const id of ["model-index", "model-index-moduleAccess", "parse-result", "view-state", "view-state-selection", "view-action"]) await expandData(id, !["model-index-moduleAccess", "view-state-selection"].includes(id));

    const coarse: AuthoredModel = structuredClone(orderModel);
    const coarseB = coarse.root.children![1]!;
    coarseB.changes = coarseB.children![0]!.changes;
    delete coarseB.children;
    coarseB.ports!.forEach(port => { delete port.bind; });
    coarse.data.forEach(item => { delete item.components; });
    await load(coarse); await click("#overview");
    assert.equal(await evaluate("document.querySelectorAll('.module-node').length"), 3);
    await evaluate(`document.querySelector('.module-node[data-id="C"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /输入Request.*输出Result.*血缘未说明/);
    assert.doesNotMatch(await evaluate("document.querySelector('#inspector').textContent"), /Order/);
    await screenshot("coarse-model-three-identities");
    await writeFile(modelPath, JSON.stringify(orderModel));
    await evaluate("document.querySelector('#refresh').click()");
    await wait(`document.querySelector('.module-node[data-id="A"] .node-label')?.textContent === 'A Source' && new Set([...document.querySelectorAll('.route')].map(n=>n.dataset.id)).size === 3`);
    let scene = await evaluate(`JSON.stringify({modules: [...document.querySelectorAll('.module-node')].map(n => [n.dataset.id, n.querySelector('.node-label')?.textContent]), routes: [...document.querySelectorAll('.route')].map(n => n.dataset.id), viewBox: document.querySelector('#canvas').getAttribute('viewBox'), rects: [...document.querySelectorAll('.data-band rect')].map(n => ({id:n.parentElement.dataset.id,x:+n.getAttribute('x'),y:+n.getAttribute('y'),w:+n.getAttribute('width'),h:+n.getAttribute('height')}))})`);
    let orderScene = JSON.parse(scene);
    assert.deepEqual([...new Set(orderScene.routes)].sort(), ["order", "request", "result"]);
    assert.equal(new Set(orderScene.routes).size, 3, "each route retains a distinct data identity");
    assert.deepEqual(orderScene.modules.map(([id]: [string]) => id), ["A", "B", "C"]);
    assert.ok(orderScene.viewBox);
    await screenshot("order-coarse");
    assert.ok(orderScene.modules.some(([id, name]: [string, string]) => id === "C" && name === "C Receiver"), "receiver label remains visible");

    await evaluate(`document.querySelector('.module-node[data-id="B"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await evaluate("document.querySelector('#refine').click()");
    await wait(`!!document.querySelector('.module-node[data-id="record"]')`);
    const receiverBranches = await evaluate(`JSON.stringify({paths:[...document.querySelectorAll('.route-branch[data-id="order"][data-to]')].map(path=>{const target=document.querySelector('.module-node[data-id="'+path.dataset.to+'"] rect');const end=path.getPointAtLength(path.getTotalLength());return {to:path.dataset.to,scope:path.dataset.scope,length:path.getTotalLength(),endsAtBoundary:end.x===+target.getAttribute('x')&&end.y===+target.getAttribute('y')+36,paintedAboveCard:Boolean(path.compareDocumentPosition(target)&Node.DOCUMENT_POSITION_PRECEDING)}}), partial:[...document.querySelectorAll('.port-label[data-id="observer"]')].map(label=>label.textContent)})`);
    const branches = JSON.parse(receiverBranches);
    assert.deepEqual(branches.paths.map(({to}: {to: string}) => to).sort(), ["observer", "record"]);
    assert.ok(branches.paths.every(({length, endsAtBoundary, paintedAboveCard}: {length: number; endsAtBoundary: boolean; paintedAboveCard: boolean}) => length > 0 && endsAtBoundary && paintedAboveCard), "each explicit receiver has visible SVG route geometry ending at its card boundary");
    assert.deepEqual(branches.paths.map(({to, scope}: {to: string; scope: string}) => [to, scope]).sort(), [["observer", "order-number"], ["record", "order"]]);
    assert.deepEqual(branches.partial, ["仅Order.Number"], "the partial receiver scope remains legible at its module boundary");
    await evaluate(`document.querySelector('.data-band[data-id="request"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await evaluate("document.querySelector('#refine').click()");
    await wait(`document.querySelector('.data-band[data-id="request"] .data-band[data-id="request-amount"]') !== null`);
    await screenshot("request-expanded");
    await evaluate(`document.querySelector('.data-band[data-id="request-amount"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await evaluate("document.querySelector('#refine').click()");
    await wait(`document.querySelector('.data-band[data-id="amount-value"]') !== null`);
    scene = await evaluate(`JSON.stringify({modules: [...document.querySelectorAll('.module-node')].map(n=>n.dataset.id), bands: [...document.querySelectorAll('.data-band')].map(n=>n.dataset.id), rects: [...document.querySelectorAll('.data-band')].map(n=>({id:n.dataset.id,y:+n.querySelector(':scope > rect').getAttribute('y'),height:+n.querySelector(':scope > rect').getAttribute('height'),children:[...n.querySelectorAll(':scope > .data-band')].map(c=>({y:+c.querySelector(':scope > rect').getAttribute('y'),h:+c.querySelector(':scope > rect').getAttribute('height')}))})), viewBox: document.querySelector('#canvas').getAttribute('viewBox')})`);
    const expanded = JSON.parse(scene);
    await screenshot("amount-expanded");
    assert.ok(expanded.modules.includes("record"), "module expansion remains active after data expansion");
    assert.ok(expanded.bands.includes("request-amount") && expanded.bands.includes("amount-value"));
    for (const band of expanded.rects.filter((item: any) => item.children.length)) assert.ok(band.height >= Math.max(...band.children.map((child: any) => child.y + child.h)) - band.y, `parent band ${band.id} encloses visible child bands: ${JSON.stringify(band)}`);
    assert.ok(expanded.viewBox.split(" ").map(Number).every(Number.isFinite));
    assert.ok(Number(expanded.viewBox.split(" ")[2]) > 0 && Number(expanded.viewBox.split(" ")[3]) > 0, "focused camera has nonzero SVG dimensions");
    await evaluate(`document.querySelector('.module-node[data-id="C"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    const cInspector = await evaluate(`document.querySelector('#inspector').textContent`);
    assert.match(cInspector, /输入Request · Request\.Number · Request\.Amount · Request\.Amount\.Value · Request\.Amount\.Currency/);
    assert.doesNotMatch(cInspector, /Order/);
    const scopes = await evaluate(`JSON.stringify({ids:[...document.querySelectorAll('.data-band')].map(n=>n.dataset.id), label:document.querySelector('.module-node[data-id="C"] .node-label')?.textContent})`);
    assert.ok(JSON.parse(scopes).ids.length > 3, "nested data labels persist in the rendered scene");
    assert.equal(JSON.parse(scopes).label, "C Receiver", "partial receiver label persists after interaction");

    await evaluate("document.querySelector('#overview').click()");
    await screenshot("order-nested-overview");
    const renamed = structuredClone(orderModel);
    renamed.root.children = [renamed.root.children[2]!, renamed.root.children[1]!, renamed.root.children[0]!];
    renamed.root.children[0]!.name = "C Renamed";
    renamed.root.children[1]!.name = "B Renamed";
    await writeFile(modelPath, JSON.stringify(renamed));
    await evaluate("document.querySelector('#refresh').click()");
    await wait(`document.querySelector('.module-node[data-id="C"] .node-label')?.textContent === 'C Renamed'`);
    const reordered = await evaluate(`JSON.stringify([...document.querySelectorAll('.module-node')].map(n=>[n.dataset.id,n.querySelector('.node-label')?.textContent]))`);
    assert.deepEqual(JSON.parse(reordered).map(([id]: [string]) => id), ["C", "B", "record", "observer", "A"]);
    assert.equal(JSON.parse(reordered).find(([id]: [string]) => id === "C")[1], "C Renamed");
    assert.ok(JSON.parse(reordered).some(([id]: [string]) => id === "record"), "nested stable ID persists after parent reorder");
    const lastValid = await evaluate(`JSON.stringify({modules:[...document.querySelectorAll('.module-node')].map(n=>[n.dataset.id,n.querySelector('.node-label')?.textContent]),routes:[...document.querySelectorAll('.route')].map(n=>n.dataset.id),viewBox:document.querySelector('#canvas').getAttribute('viewBox')})`);

    await writeFile(modelPath, "{ invalid json");
    await evaluate("document.querySelector('#refresh').click()");
    await wait(`document.querySelector('#status')?.dataset.state === 'error'`);
    const retained = await evaluate(`JSON.stringify({modules:[...document.querySelectorAll('.module-node')].map(n=>[n.dataset.id,n.querySelector('.node-label')?.textContent]),routes:[...document.querySelectorAll('.route')].map(n=>n.dataset.id),viewBox:document.querySelector('#canvas').getAttribute('viewBox')})`);
    assert.deepEqual(JSON.parse(retained), JSON.parse(lastValid), "invalid JSON leaves the last valid SVG scene and camera unchanged");
    await writeFile(modelPath, JSON.stringify(renamed));
    await evaluate("document.querySelector('#refresh').click()");
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
    assert.ok((await evaluate(`document.querySelector('#status').textContent.includes('只读浏览')`)));

    await load(orderModel);
    await click("#overview");
    await evaluate(`document.querySelector('.data-band[data-id="request"] > .data-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await evaluate("document.querySelector('#refine').click()");
    await evaluate(`document.querySelector('.data-band[data-id="request-amount"] > .data-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await evaluate("document.querySelector('#refine').click()");
    assert.match(await evaluate("document.querySelector('#breadcrumbs').textContent"), /System.*Request.*Amount/);
    const focusBox = await evaluate("document.querySelector('#canvas').getAttribute('viewBox')");
    await evaluate("document.querySelector('#abstract').click()");
    assert.equal(await evaluate("!!document.querySelector('.data-band[data-id=amount-value]')"), false);
    assert.notEqual(await evaluate("document.querySelector('#canvas').getAttribute('viewBox')"), focusBox);
    await screenshot("amount-abstracted");
    await click("#overview");
    assert.ok(await evaluate("!!document.querySelector('.data-band[data-id=request-amount]')"));
    await evaluate(`document.querySelector('.module-node[data-id="B"] .node-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    // The earlier fixture already expanded B; abstract and reopen with real pointer input.
    if (await evaluate("!document.querySelector('#abstract').disabled")) await evaluate("document.querySelector('#abstract').click()");
    await evaluate("document.querySelector('#refine').click()");
    assert.ok(await evaluate("!!document.querySelector('.module-node[data-id=observer]')"));
    assert.ok(await evaluate("!!document.querySelector('.data-band[data-id=request-amount]')"));
    await click("#overview");
    await evaluate(`document.querySelector('.module-node[data-id="C"] .node-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    assert.equal(await evaluate("document.querySelector('#refine').hidden"), true);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /暂无已描述细节/);
    await cdp.call("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: baseUrl });
    await click("#copy-reference");
    await wait("document.querySelector('#status').textContent.includes('已复制')");
    assert.match(await evaluate("navigator.clipboard.readText()"), /^model:order-view\/module:C C Receiver$/);
    await evaluate(`document.querySelector('.data-band[data-id="order"] > .data-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /待支付变为已支付/);
    await click("#copy-reference");
    assert.match(await evaluate("navigator.clipboard.readText()"), /^model:order-view\/data:order Order$/);
    await screenshot("order-inspection");
    const paid: AuthoredModel = structuredClone(orderModel);
    paid.data[0]!.components![2]!.description = "已支付";
    await load(paid);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/data:order Order/);
    assert.deepEqual(paid.data.map(item => item.id), ["order", "request", "result"]);
    await screenshot("same-order-paid-description");
    const immutableBefore = await readFile(modelPath, "utf8");
    await evaluate("document.querySelector('#refine').click()"); await evaluate("document.querySelector('#abstract').click()"); await click("#overview");
    assert.equal(await readFile(modelPath, "utf8"), immutableBefore, "navigation leaves authored bytes unchanged");
    assert.equal(await evaluate("document.querySelectorAll('input,textarea,[contenteditable=true]').length"), 0);
    assert.doesNotMatch(await evaluate("document.body.textContent"), /发送消息|保存模型|编辑模型/);

    const extra: AuthoredModel = structuredClone(orderModel);
    extra.root.children![1]!.children!.push({ id: "second", name: "Second whole-order receiver", ports: [{ id: "order", direction: "in", data: "order" }] });
    extra.root.children![1]!.ports![0]!.bind!.push(["second", "order"]);
    await load(extra); await click("#overview");
    assert.equal(await evaluate("new Set([...document.querySelectorAll('.route-branch[data-id=order]')].flatMap(n=>JSON.parse(n.dataset.references).filter(r=>r.kind==='binding').map(r=>r.endpoint.join('/')))).size"), 3);
    await screenshot("whole-and-partial-branches");
    const observerScopes = await evaluate("JSON.stringify([...document.querySelectorAll('[data-kind=endpoint][data-module=observer]')].map(n=>n.dataset.scope))");
    assert.deepEqual([...new Set(JSON.parse(observerScopes))], ["order-number"]);
    await evaluate("document.querySelector('[data-kind=endpoint][data-module=observer]').dispatchEvent(new MouseEvent('click',{bubbles:true}))");
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /observer.*id/);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/data:order-number/);

    const invalids: AuthoredModel[] = [];
    const missing: AuthoredModel = structuredClone(orderModel);
    missing.connections[0]!.to = [["record", "order"]];
    delete missing.root.children![1]!.ports![0]!.bind;
    invalids.push(missing);
    const widening: AuthoredModel = structuredClone(orderModel);
    widening.root.children![1]!.ports![0]!.data = "order-number";
    invalids.push(widening);
    const duplicate: AuthoredModel = structuredClone(orderModel);
    duplicate.root.children![1]!.ports!.push({ id: "duplicate", data: "order", direction: "in", bind: [["record", "order"]] });
    invalids.push(duplicate);
    for (const [ordinal, invalid] of invalids.entries()) {
      const signature = await evaluate("document.querySelector('#canvas').innerHTML");
      await load(invalid, "error");
      assert.equal(await evaluate("document.querySelector('#canvas').innerHTML"), signature);
      assert.match(await evaluate("document.querySelector('#status').textContent"), /保留上次有效视图/);
      await screenshot(`invalid-${ordinal}`);
      await load(extra);
      assert.equal(await evaluate("document.querySelector('#canvas').innerHTML"), signature, "same-byte repair does not repaint the canvas");
    }
    await load("{", "error");
    await writeFile(modelPath, JSON.stringify(extra));
    await wait("document.querySelector('#status').dataset.state === 'ready'");
    await screenshot("same-byte-auto-recovery");

    const moved: AuthoredModel = structuredClone(extra);
    moved.data.push({ id: "wrapper", name: "Order envelope", components: [moved.data.shift()!] });
    await load(moved);
    assert.ok(await evaluate("!!document.querySelector('.data-band[data-id=order-number]')"));
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/data:order-number/);
    const deleted: AuthoredModel = structuredClone(moved);
    const order = deleted.data.find(item => item.id === "wrapper")!.components![0]!;
    order.components = order.components!.filter(item => item.id !== "order-number");
    const b = deleted.root.children![1]!;
    b.children = b.children!.filter(module => module.id !== "observer");
    b.ports![0]!.bind = b.ports![0]!.bind!.filter(([id]) => id !== "observer");
    await load(deleted);
    assert.match(await evaluate("document.querySelector('#status').textContent"), /选择已失效/);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/data:order /);
    await screenshot("deleted-component-fallback");

    await load({ id: "order-view", root: { id: "root", name: "System" }, data: [{ id: "wrapper", name: "Order envelope" }], connections: [] });
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/data:wrapper/);
    await load({ id: "order-view", root: { id: "root", name: "System" }, data: [], connections: [] });
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/module:root/);

    await load(orderModel); await click("#overview");
    await evaluate(`document.querySelector('.module-node[data-id="B"] .node-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`); await evaluate("document.querySelector('#refine').click()");
    await evaluate(`document.querySelector('.module-node[data-id="observer"] .node-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    const relocated: AuthoredModel = structuredClone(orderModel);
    const relocatedB = relocated.root.children![1]!;
    const observer = relocatedB.children!.pop()!;
    observer.name = "Renamed observer";
    relocatedB.children!.push({ id: "new-group", name: "New group", ports: [{ id: "id", direction: "in", data: "order-number", bind: [["observer", "id"]] }], children: [observer] });
    relocatedB.ports![0]!.bind = [["record", "order"], ["new-group", "id"]];
    await load(relocated);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/module:observer Renamed observer/);
    assert.ok(await evaluate("!!document.querySelector('.module-node[data-id=observer]')"));
    assert.match(await evaluate("document.querySelector('#breadcrumbs').textContent"), /System.*B Processor.*New group.*Renamed observer/);
    await screenshot("moved-module-selection");
    relocatedB.children![1]!.children = [];
    delete relocatedB.children![1]!.ports![0]!.bind;
    await load(relocated);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/module:new-group/);
    relocatedB.children!.pop();
    relocatedB.ports![0]!.bind = [["record", "order"]];
    await load(relocated);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/module:B/);
    relocated.root.children!.splice(1, 1);
    relocated.connections = [];
    await load(relocated);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /model:order-view\/module:root/);
    await screenshot("deleted-module-root-fallback");

    await load(extra);
    for (const [moduleExpanded, dataExpanded] of [[false, false], [true, false], [true, true], [false, true]]) {
      await click("#overview");
      await evaluate(`document.querySelector('.module-node[data-id="B"] .node-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
      const isExpanded = await evaluate("!!document.querySelector('.module-node[data-id=observer]')");
      if (Boolean(moduleExpanded) !== isExpanded) await click(moduleExpanded ? "#refine" : "#abstract");
      await click("#overview");
      await evaluate(`document.querySelector('.data-band[data-id="order"] > .data-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
      const isDataExpanded = await evaluate("!!document.querySelector('.data-band[data-id=order-number]')");
      if (Boolean(dataExpanded) !== isDataExpanded) await click(dataExpanded ? "#refine" : "#abstract");
      await click("#overview");
      assert.match(await evaluate("document.querySelector('#inspector').textContent"), /Order ID Observer.*Order.Number/);
      if (moduleExpanded) assert.equal(await evaluate("document.querySelector('.route-branch[data-to=observer]').dataset.scope"), "order-number");
      await screenshot(`scope-module-${moduleExpanded}-data-${dataExpanded}`);
    }

    const fanout: AuthoredModel = structuredClone(extra);
    const a = fanout.root.children![0]!;
    a.children = ["producer-one", "producer-two"].map(id => ({ id, name: id, ports: [{ id: "order", direction: "out", data: "order" }] }));
    a.ports![0]!.bind = [["producer-one", "order"], ["producer-two", "order"]];
    a.ports!.push({ id: "number", direction: "out", data: "order-number" });
    fanout.connections.push({ data: "order-number", from: ["A", "number"], to: [["observer", "id"]] });
    fanout.root.children![1]!.children![2]!.ports!.push({ id: "request", direction: "in", data: "request" });
    fanout.connections.push({ data: "request", from: ["record", "request"], to: [["second", "request"]] });
    await load(fanout); await click("#overview");
    const lifted = await evaluate("JSON.stringify([...document.querySelectorAll('[data-kind=endpoint][data-module=observer]')].map(n=>({scope:n.dataset.scope,port:n.dataset.port})))");
    assert.ok(JSON.parse(lifted).some((item: {scope: string; port: string}) => item.scope === "order-number" && item.port === "id"));
    assert.equal(await evaluate("document.querySelectorAll('.data-band[data-id=request][data-occurrence^=route]').length"), 1, "internal request route is hidden in collapsed B");
    await evaluate(`document.querySelector('.module-node[data-id="A"] .node-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`); await evaluate("document.querySelector('#refine').click()");
    await click("#overview"); await evaluate(`document.querySelector('.module-node[data-id="B"] .node-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`); await evaluate("document.querySelector('#refine').click()");
    assert.equal(await evaluate("new Set([...document.querySelectorAll('.route-branch[data-id=order]')].flatMap(n=>JSON.parse(n.dataset.references).filter(r=>r.kind==='binding').map(r=>r.endpoint.join('/')))).size"), 5, "two source plus three receiver branches, not six pairs");
    assert.equal(await evaluate("document.querySelectorAll('.data-band[data-id=request][data-occurrence^=route]').length"), 2);
    await click("#overview"); await screenshot("component-and-two-sided-fanout");

    const unbound: AuthoredModel = structuredClone(orderModel);
    delete unbound.root.children![1]!.ports![0]!.bind;
    unbound.root.children![1]!.children![0]!.changes = [];
    await load(unbound); await click("#overview");
    assert.match(await evaluate("document.querySelector('#canvas').textContent"), /内部承接未说明/);
    await evaluate(`document.querySelector('.module-node[data-id="observer"] .node-label').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /输入未说明/);
    assert.match(await evaluate("document.querySelector('#inspector').textContent"), /血缘未说明/);
    await screenshot("unbound-input-unspecified");

    // First-load error must show an empty, explicit error state and recover automatically.
    await writeFile(modelPath, "{");
    await cdp.call("Page.reload");
    await wait("document.querySelector('#status')?.dataset.state === 'error'");
    assert.equal(await evaluate("document.querySelectorAll('.module-node').length"), 0);
    await screenshot("first-load-error");
    await writeFile(modelPath, JSON.stringify(orderModel));
    await wait("document.querySelector('#status')?.dataset.state === 'ready'");

    const plannedFixture = structuredClone(authoredModel);
    plannedFixture.root.children.push({ id: "planned-reporting", name: "计划中的报表", description: "计划实现：汇总已声明的数据流，不在当前版本执行。" });
    await writeFile(modelPath, JSON.stringify(plannedFixture));
    await evaluate("document.querySelector('#refresh').click()");
    await wait(`document.querySelector('.module-node[data-id="planned-reporting"] .node-label')?.textContent === '计划中的报表'`);
    await evaluate(`document.querySelector('.module-node[data-id="planned-reporting"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    const plannedInspector = await evaluate(`document.querySelector('#inspector').textContent`);
    assert.match(plannedInspector, /计划中的报表/);
    assert.match(plannedInspector, /计划实现：汇总已声明的数据流，不在当前版本执行。/, "the selected module's planned status and description are explicit");

    await cdp.call("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1100, deviceScaleFactor: 1, mobile: false });
    const reload = async () => {
      await evaluate("window.__reloadProbe = true");
      await cdp!.call("Page.reload");
      await wait("!window.__reloadProbe && document.querySelector('#status')?.dataset.state === 'ready'");
    };
    await checkRegressions({ evaluate, click, screenshot, load, reload, resize: async (width,height) => {
      await cdp!.call("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
      await new Promise(resolve=>setTimeout(resolve,100));
    }, fresh: async (model) => {
      await writeFile(modelPath, JSON.stringify(model));
      await evaluate("sessionStorage.clear()");
      await reload();
    } }, root, evidence);
    await writeFile(join(evidence, "observations.json"), JSON.stringify({
      node: process.version, viewport: { width: 1440, height: 1100 }, regressionViewport: { width: 1600, height: 1100 }, requests: [...calls],
      initialOrder: orderScene, nestedRequest: expanded, receiverBranches: branches,
      readOnlyModelBytesUnchanged: true, clipboardReferences: ["model:order-view/module:C C Receiver", "model:order-view/data:order Order"],
      checked: ["independent expansion", "nested frames", "pointer refine/abstract", "same-byte recovery without repaint", "first-load failure", "three invalid binding variants", "four module/data scope combinations", "two-sided fanout", "component direct route", "internal route hiding", "moved selection", "nearest-ancestor and root fallback", "no editor/chat controls"]
    }, null, 2));
    const writes = [...calls].filter(([method]) => method !== "GET");
    assert.deepEqual(writes, [], "browsing sends no non-GET requests");
    assert.equal(await (await fetch(`${baseUrl}/model`, { method: "POST" })).status, 405, "server rejects write requests");
  } finally {
    try {
      cdp?.close();
      if (browser) await stopBrowser(browser, true);
    } finally {
      try {
        if (server?.listening) await new Promise<void>((resolveClose, reject) => server!.close((error) => error ? reject(error) : resolveClose()));
      } finally {
        await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      }
    }
  }
    await writeFile(join(evidence, "cleanup.json"), JSON.stringify({ browserPid: browser?.pid, isolatedBrowserGroupStopped: true, serverClosed: !server?.listening, temporaryProfileRemoved: true }, null, 2));
    console.log("Browser self-check passed (independent product acceptance still required): pointer navigation, clipboard, dual-sided fanout, component routes, invalid bindings, moved/deleted selections, same-byte automatic recovery, first-load errors; default SVG geometry/routes/data, explicit receiver branches and partial scope labels, planned-module inspection, fixture identities/scopes, nested bands, independent navigation, stable IDs, invalid-model retention/repair, and read-only requests.");
}

await main();
