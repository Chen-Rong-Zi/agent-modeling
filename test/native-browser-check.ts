import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "../src/server.js";
import { stopBrowser } from "./browser-cleanup.js";
import { decodePng } from "./browser-pixels.js";

const root = resolve(new URL("../..", import.meta.url).pathname);

const uploadAlpha = {
  id: "upload-alpha",
  root: {
    id: "alpha-root",
    name: "Alpha System",
    children: [
      {
        id: "alpha-source",
        name: "Alpha Source",
        ports: [{ id: "out", direction: "out", data: "alpha-payload" }],
      },
      {
        id: "alpha-sink",
        name: "Alpha Sink",
        ports: [{ id: "in", direction: "in", data: "alpha-payload" }],
      },
    ],
  },
  data: [{ id: "alpha-payload", name: "Alpha Payload" }],
  connections: [
    {
      data: "alpha-payload",
      from: ["alpha-source", "out"],
      to: [["alpha-sink", "in"]],
    },
  ],
};

const uploadBeta = {
  id: "upload-beta",
  root: {
    id: "beta-root",
    name: "Beta System",
    children: [
      {
        id: "beta-producer",
        name: "Beta Producer",
        ports: [{ id: "out", direction: "out", data: "beta-message" }],
      },
      {
        id: "beta-consumer",
        name: "Beta Consumer",
        ports: [{ id: "in", direction: "in", data: "beta-message" }],
      },
    ],
  },
  data: [{ id: "beta-message", name: "Beta Message" }],
  connections: [
    {
      data: "beta-message",
      from: ["beta-producer", "out"],
      to: [["beta-consumer", "in"]],
    },
  ],
};

type CDP = {
  call(method: string, params?: Record<string, unknown>): Promise<any>;
  on(method: string, listener: (params: any) => void): void;
  close(): void;
};

function connectCDP(url: string): Promise<CDP> {
  return new Promise((resolveConnection, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map<number, (value: any) => void>();
    const listeners = new Map<string, ((params: any) => void)[]>();
    let id = 0;
    ws.addEventListener("open", () =>
      resolveConnection({
        call(method, params = {}) {
          const callId = ++id;
          return new Promise((done) => {
            pending.set(callId, done);
            ws.send(JSON.stringify({ id: callId, method, params }));
          });
        },
        on(method, listener) {
          listeners.set(method, [...(listeners.get(method) ?? []), listener]);
        },
        close: () => ws.close(),
      }),
    );
    ws.addEventListener("error", () =>
      reject(new Error("Chrome DevTools connection failed")),
    );
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) pending.get(message.id)?.(message);
      if (message.id) pending.delete(message.id);
      for (const listener of listeners.get(message.method) ?? []) {
        listener(message.params);
      }
    });
  });
}

interface Probe {
  edge: string;
  x: number;
  y: number;
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), "system-model-native-browser-"));
  const evidence =
    process.env.NATIVE_EVIDENCE_DIR ??
    (await mkdtemp(join(tmpdir(), "native-flow-evidence-")));
  let browser: ReturnType<typeof spawn> | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  let cdp: CDP | undefined;
  try {
    const modelPath = join(temp, "system.json");
    const originalModel = await readFile(join(root, "model/system.json"));
    await writeFile(modelPath, originalModel);
    server = createServer(modelPath);
    await new Promise<void>((resolveListen) =>
      server!.listen(0, "127.0.0.1", resolveListen),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const profile = join(temp, "chrome");
    browser = spawn(
      "google-chrome",
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--no-first-run",
        "--no-default-browser-check",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      { stdio: "ignore", detached: true },
    );
    let debuggingPort = "";
    for (let i = 0; i < 100; i++) {
      try {
        debuggingPort = (
          await readFile(join(profile, "DevToolsActivePort"), "utf8")
        ).split("\n")[0]!;
        break;
      } catch {
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
    }
    assert.ok(debuggingPort, "Chrome did not open its DevTools port");
    const targetResponse = await fetch(
      `http://127.0.0.1:${debuggingPort}/json/new?about:blank`,
      { method: "PUT" },
    );
    assert.equal(targetResponse.status, 200);
    const target = (await targetResponse.json()) as {
      webSocketDebuggerUrl: string;
    };
    cdp = await connectCDP(target.webSocketDebuggerUrl);
    const methods = new Map<string, number>();
    const modelRequests: { at: number; method: string; url: string }[] = [];
    const errors: string[] = [];
    cdp.on(
      "Network.requestWillBeSent",
      ({ request }: { request: { method: string; url: string } }) => {
        methods.set(request.method, (methods.get(request.method) ?? 0) + 1);
        if (request.url.endsWith("/model")) {
          modelRequests.push({
            at: Date.now(),
            method: request.method,
            url: request.url,
          });
        }
      },
    );
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }: any) =>
      errors.push(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      ),
    );
    cdp.on("Log.entryAdded", ({ entry }: any) => {
      if (entry.level === "error") errors.push(entry.text);
    });
    await cdp.call("Network.enable");
    await cdp.call("Runtime.enable");
    await cdp.call("Log.enable");
    await cdp.call("Page.enable");
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await mkdir(evidence, { recursive: true });

    const evaluate = async (expression: string) => {
      const result = await cdp!.call("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        timeout: 15000,
      });
      if (result.error) throw new Error(result.error.message);
      if (result.result?.exceptionDetails) {
        throw new Error(JSON.stringify(result.result.exceptionDetails));
      }
      return result.result?.result?.value;
    };
    const wait = async (expression: string) => {
      for (let i = 0; i < 150; i++) {
        if (await evaluate(expression)) return true;
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      throw new Error(`Timed out waiting for ${expression}`);
    };
    const screenshot = async (name: string) => {
      const result = await cdp!.call("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      const png = Buffer.from(result.result.data, "base64");
      await writeFile(join(evidence, `${name}.png`), png);
      return png;
    };
    const click = async (selector: string) => {
      const point = await evaluate(
        `(() => {const n=document.querySelector(${JSON.stringify(selector)}); if(!n) throw new Error('Missing click target'); n.scrollIntoView({block:'nearest'}); const r=n.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`,
      );
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mousePressed",
        button: "left",
        clickCount: 1,
        x: point.x,
        y: point.y,
      });
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        button: "left",
        clickCount: 1,
        x: point.x,
        y: point.y,
      });
    };
    const chooseModelFile = async (name: string, text: string) => {
      await evaluate(`(() => {
        const input = document.querySelector('#model-file');
        if (!input) throw new Error('Missing model file input');
        const transfer = new DataTransfer();
        transfer.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, {type: 'application/json'}));
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', {bubbles: true}));
        return true;
      })()`);
    };
    const visibleModuleIds = () =>
      evaluate(
        `[...document.querySelectorAll('.module-node')].map(node => node.dataset.id)`,
      );
    const clickElement = async (selector: string) => {
      await evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
    };
    const transform = () =>
      evaluate(
        `document.querySelector('.react-flow__viewport').style.transform`,
      );
    const zoomOf = async () => {
      const matrix = await evaluate(
        `document.querySelector('.react-flow__viewport').style.transform`,
      );
      const match = /scale\(([^)]+)\)/.exec(String(matrix));
      return match ? Number(match[1]) : undefined;
    };

    await cdp.call("Page.navigate", { url: baseUrl });
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 600));
    await screenshot("native-desktop");

    const shape = JSON.parse(
      String(
        await evaluate(`JSON.stringify((()=>{
          const svg = document.querySelector('.react-flow__edges');
          const sr = svg.getBoundingClientRect();
          const renderer = document.querySelector('.react-flow__renderer').getBoundingClientRect();
          const style = getComputedStyle(svg);
          const nodes = [...document.querySelectorAll('.react-flow__node')];
          const handles = [...document.querySelectorAll('.react-flow__handle')];
          const edgeGroups = [...document.querySelectorAll('.react-flow__edge')];
          const handleRows = handles.map(h=>{
            const r=h.getBoundingClientRect(); const node=h.closest('.react-flow__node'); const nr=node.getBoundingClientRect();
            return {id:h.dataset.handleKey, role:h.dataset.handleRole, side:h.dataset.handleSide, cx:r.x+r.width/2, cy:r.y+r.height/2, node:node.dataset.id, nodeRect:{left:nr.left,right:nr.right,top:nr.top,bottom:nr.bottom}};
          });
          return {
            status: document.querySelector('#status').textContent,
            edgesSvg: {rect:{w:sr.width,h:sr.height}, style:{w:style.width,h:style.height}, renderer:{w:renderer.width,h:renderer.height}},
            nodes: document.querySelectorAll('.react-flow__node').length,
            modules: document.querySelectorAll('.react-flow__node-module').length,
            bands: document.querySelectorAll('.react-flow__node-dataBand').length,
            edges: edgeGroups.length,
            paths: document.querySelectorAll('.react-flow__edge-path').length,
            markers: document.querySelectorAll('marker').length,
            minimap: !!document.querySelector('.react-flow__minimap'),
            controls: !!document.querySelector('.react-flow__controls'),
            background: !!document.querySelector('.react-flow__background'),
            handles: handleRows,
          };
        })())`),
      ),
    );
    assert.ok(shape.modules >= 4, "modules render as React Flow nodes");
    assert.equal(shape.bands, 0, "data bands are not rendered as React Flow nodes");
    assert.equal(
      shape.nodes,
      shape.modules,
      "node count corresponds to modules",
    );
    assert.equal(shape.edges, shape.paths, "every flow edge has a rendered path");
    assert.ok(shape.edges >= 5, "all declared data flows render");
    assert.ok(shape.markers >= 1, "native arrow marker definitions exist");
    assert.ok(shape.minimap && shape.controls && shape.background, "Controls/MiniMap/Background mount");
    assert.ok(shape.edgesSvg.rect.w > 200 && shape.edgesSvg.rect.h > 120, "edge SVG has non-zero on-screen size");
    assert.ok(parseFloat(shape.edgesSvg.style.w) > 300, "edge SVG CSS width is not 0");
    assert.ok(parseFloat(shape.edgesSvg.style.h) > 200, "edge SVG CSS height is not 0");
    assert.ok(
      Math.abs(parseFloat(shape.edgesSvg.style.w) - shape.edgesSvg.renderer.w) < 1,
      "edge SVG width matches the renderer",
    );
    for (const handle of shape.handles) {
      const onLeft = Math.abs(handle.cx - handle.nodeRect.left) <= 7;
      const onRight = Math.abs(handle.cx - handle.nodeRect.right) <= 7;
      assert.ok(
        handle.side === "left" ? onLeft : onRight,
        `${handle.id}: handle sits on the ${handle.side} node boundary`,
      );
      assert.ok(
        handle.cy >= handle.nodeRect.top - 1 &&
          handle.cy <= handle.nodeRect.bottom + 1,
        `${handle.id}: handle stays within node height`,
      );
    }

    const measureClick = async (action: string) => {
      await evaluate(`(() => {
        window.__clickLatency = null;
        const stamp = () => {
          const start = performance.now();
          window.__clickLatency = { start, duration: null };
          requestAnimationFrame(() => {
            if (window.__clickLatency) {
              window.__clickLatency.duration = performance.now() - start;
            }
          });
        };
        document.addEventListener("click", stamp, { capture: true, once: true });
      })()`);
      await evaluate(action);
      await wait(`window.__clickLatency?.duration != null`);
      return Number(await evaluate(`window.__clickLatency.duration`));
    };
    const clickLatency = {
      module: await measureClick(
        `document.querySelector('.react-flow__node-module .module-hit').click()`,
      ),
      edge: await measureClick(
        `[...document.querySelectorAll('.react-flow__edge')][0].dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      ),
    };
    assert.ok(clickLatency.module < 250, `module click paints in ${clickLatency.module}ms`);
    assert.ok(clickLatency.edge < 250, `edge click paints in ${clickLatency.edge}ms`);
    assert.match(
      String(await evaluate(`document.querySelector('#inspector').textContent`)),
      /data:/,
      "clicking a data flow selects its data identity in the inspector",
    );
    await evaluate(`document.querySelector('.react-flow__pane').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));

    const labels = JSON.parse(
      String(
        await evaluate(`JSON.stringify((()=>{
          const labels=[...document.querySelectorAll('.react-flow__edge-text')];
          const nodes=[...document.querySelectorAll('.react-flow__node')].map(n=>({id:n.dataset.id,r:n.getBoundingClientRect().toJSON()}));
          const handles=[...document.querySelectorAll('.react-flow__handle')].map(h=>{const r=h.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};});
          return {
            count: labels.length,
            texts: labels.map(n=>n.textContent),
            backgrounds: document.querySelectorAll('.react-flow__edge-textbg').length,
            collisions: labels.flatMap((n,i)=>{const r=n.getBoundingClientRect();return labels.slice(i+1).filter(m=>{const s=m.getBoundingClientRect();return !(r.right<=s.left||r.left>=s.right||r.bottom<=s.top||r.top>=s.bottom);}).map(m=>[n.textContent,m.textContent]);}),
            overlaps: labels.flatMap(n=>{const r=n.getBoundingClientRect();return nodes.filter(node=>!(r.right<=node.r.left||r.left>=node.r.right||r.bottom<=node.r.top||r.top>=node.r.bottom)).map(node=>({label:n.textContent,node:node.id}));}),
            handleHits: labels.map(n=>{const r=n.getBoundingClientRect();return handles.filter(h=>h.x>=r.left&&h.x<=r.right&&h.y>=r.top&&h.y<=r.bottom).length;}).reduce((a,b)=>a+b,0),
          };
        })())`),
      ),
    ) as { count: number; texts: string[]; backgrounds: number; collisions: unknown[]; overlaps: unknown[]; handleHits: number };
    assert.equal(labels.count, shape.edges, "every flow edge renders a data label");
    assert.ok(labels.texts.every((text: string) => text.trim().length > 0), "data labels are non-empty");
    assert.equal(labels.backgrounds, shape.edges, "every data label uses labelShowBg");
    assert.deepEqual(labels.collisions, [], "data labels do not overlap each other");
    assert.deepEqual(labels.overlaps, [], "data labels do not cover module nodes");
    assert.equal(labels.handleHits, 0, "data labels do not cover handles");

    const attachments = JSON.parse(
      String(
        await evaluate(`JSON.stringify((()=>{
          const handles=[...document.querySelectorAll('.react-flow__handle')].map(h=>{const r=h.getBoundingClientRect();return {id:h.dataset.handleKey,role:h.dataset.handleRole,cx:r.x+r.width/2,cy:r.y+r.height/2,rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom},node:h.closest('.react-flow__node').dataset.id}});
          return [...document.querySelectorAll('.react-flow__edge')].map(g=>{
            const id=g.dataset.id; const p=g.querySelector('.react-flow__edge-path'); const m=p.getScreenCTM(); const L=p.getTotalLength();
            const a=p.getPointAtLength(0), b=p.getPointAtLength(L);
            const ps=new DOMPoint(a.x,a.y).matrixTransform(m), pt=new DOMPoint(b.x,b.y).matrixTransform(m);
            const distance=(h,x,y)=>Math.max(0,h.rect.left-x,x-h.rect.right,h.rect.top-y,y-h.rect.bottom);
            const nearest=(x,y)=>handles.map(h=>({...h,d:distance(h,x,y)})).sort((u,v)=>u.d-v.d)[0];
            return {id, start:{x:ps.x,y:ps.y}, end:{x:pt.x,y:pt.y}, source:nearest(ps.x,ps.y), target:nearest(pt.x,pt.y), length:L};
          });
        })())`),
      ),
    );
    assert.ok(attachments.length > 0);
    for (const edge of attachments) {
      assert.ok(edge.source.d <= 2.5, `${edge.id}: path starts on a rendered handle`);
      assert.ok(edge.target.d <= 2.5, `${edge.id}: path ends on a rendered handle`);
      assert.equal(edge.source.role, "source", `${edge.id}: start uses a source handle`);
      assert.equal(edge.target.role, "target", `${edge.id}: end uses a target handle`);
      assert.notEqual(edge.source.node, edge.target.node, `${edge.id}: connects two nodes`);
    }

    const probes = JSON.parse(
      String(
        await evaluate(`JSON.stringify((()=>{
          return [...document.querySelectorAll('.react-flow__edge')].map(g=>{
            const id=g.dataset.id; const p=g.querySelector('.react-flow__edge-path'); const L=p.getTotalLength(); const m=p.getScreenCTM();
            const list=[];
            for(let i=1;i<32;i++){
              const q=p.getPointAtLength(L*i/32), s=new DOMPoint(q.x,q.y).matrixTransform(m);
              if(s.x>=2&&s.y>=2&&s.x<=innerWidth-2&&s.y<=innerHeight-2) list.push({x:s.x,y:s.y});
            }
            return {edge:id,points:list};
          });
        })())`),
      ),
    ) as { edge: string; points: { x: number; y: number }[] }[];
    assert.equal(probes.length, shape.edges, "every flow edge produces pixel probes");
    const png = await screenshot("native-desktop-probes");
    const image = decodePng(png);
    const ink = [23, 109, 134];
    const distance = (rgb: number[]) =>
      Math.sqrt(rgb.reduce((sum, n, i) => sum + (n - ink[i]!) ** 2, 0));
    const painted = new Set<string>();
    for (const probe of probes) {
      for (const point of probe.points) {
        for (const dx of [0, -1, 1]) {
          for (const dy of [0, -1, 1]) {
            const x = point.x + dx;
            const y = point.y + dy;
            if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
            if (distance(image.rgb(x, y)) < 190) painted.add(probe.edge);
          }
        }
      }
    }
    assert.ok(
      painted.size === probes.length,
      `actual screenshot pixels show every flow (${painted.size}/${probes.length})`,
    );

    const blank = await evaluate(`(()=>{
      const c=document.querySelector('.react-flow-canvas').getBoundingClientRect();
      for(let y=c.bottom-20;y>c.top+20;y-=30){
        for(let x=c.left+20;x<c.right-20;x+=30){
          const hit=document.elementFromPoint(x,y);
          if(hit&&hit.closest('.react-flow__pane')&&!hit.closest('.react-flow__node')&&!hit.closest('.react-flow__panel')&&!hit.closest('.react-flow__controls')&&!hit.closest('.react-flow__minimap')) return {x,y};
        }
      }
      return null;
    })()`);
    assert.ok(blank, "blank pane drag point exists");
    const panBefore = await transform();
    const zoomBefore = await zoomOf();
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      x: blank.x,
      y: blank.y,
    });
    for (let step = 1; step <= 4; step++) {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        buttons: 1,
        x: blank.x - (80 * step) / 4,
        y: blank.y - (36 * step) / 4,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 35));
    }
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      x: blank.x - 80,
      y: blank.y - 36,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    assert.notEqual(await transform(), panBefore, "pane drag pans the viewport");
    assert.equal(await zoomOf(), zoomBefore, "pane drag preserves zoom");

    await clickElement(".react-flow__controls-zoomin");
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    assert.ok(
      (await zoomOf())! > zoomBefore!,
      "native zoom control changes scale",
    );
    await screenshot("native-zoomed");

    const nodeDrag = await evaluate(`(()=>{
      const hit=[...document.querySelectorAll('.module-hit')].find(n=>n.closest('.react-flow__node')?.dataset.id?.includes('parse-model')) ?? document.querySelector('.module-hit');
      const node=hit.closest('.react-flow__node'); const r=hit.getBoundingClientRect(); const nr=node.getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2,nodeId:node.dataset.id,nodeTransform:node.style.transform,nodeBox:{x:nr.x,y:nr.y}};
    })()`);
    const viewportBeforeNodeDrag = await transform();
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      x: nodeDrag.x,
      y: nodeDrag.y,
    });
    for (let step = 1; step <= 3; step++) {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        buttons: 1,
        x: nodeDrag.x + (45 * step) / 3,
        y: nodeDrag.y + (25 * step) / 3,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 30));
    }
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      x: nodeDrag.x + 45,
      y: nodeDrag.y + 25,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    assert.equal(
      await transform(),
      viewportBeforeNodeDrag,
      "dragging a read-only node does not pan the viewport",
    );
    const nodeAfterDrag = await evaluate(
      `(()=>{const n=document.querySelector('.react-flow__node[data-id="${nodeDrag.nodeId.replace(/"/g, '\\"')}"]');return {transform:n.style.transform,box:n.getBoundingClientRect().toJSON()};})()`,
    );
    assert.equal(
      nodeAfterDrag.transform,
      nodeDrag.nodeTransform,
      "read-only nodes do not move",
    );
    assert.equal(
      nodeAfterDrag.box.x,
      nodeDrag.nodeBox.x,
      "read-only node screen position is unchanged",
    );

    await click("#overview");
    await evaluate(`document.querySelector('.module-node[data-id="parse-model"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await wait(`document.querySelector('#refine')?.hidden === false`);
    await click("#refine");
    const requestsBeforeUpload = modelRequests.length;
    await chooseModelFile("alpha.json", JSON.stringify(uploadAlpha));
    await wait(`document.querySelector('#status')?.dataset.modelSource === 'local' && document.querySelector('#status')?.dataset.modelId === 'upload-alpha' && document.querySelector('#status')?.dataset.state === 'ready'`);
    const alphaModules = await visibleModuleIds();
    assert.deepEqual(alphaModules, ["alpha-source", "alpha-sink"]);
    assert.match(
      String(await evaluate(`document.querySelector('#status').textContent`)),
      /alpha\.json/,
      "local mode names the uploaded file",
    );
    assert.equal(
      await evaluate(`!!document.querySelector('#restore-default')`),
      true,
      "local mode exposes the restore-default action",
    );
    assert.equal(
      await evaluate(`document.querySelector('#refresh').disabled`),
      true,
      "server refresh is disabled while a local model is active",
    );
    assert.match(
      String(await evaluate(`document.querySelector('#breadcrumbs').textContent`)),
      /Alpha System/,
      "a vanished selection returns navigation to the replacement overview",
    );
    await screenshot("native-upload-alpha");

    const localRequestStart = modelRequests.length;
    await new Promise((resolveWait) => setTimeout(resolveWait, 2400));
    assert.equal(
      modelRequests.length,
      localRequestStart,
      "local mode pauses the two-second server polling",
    );

    await chooseModelFile("broken.json", "{");
    await wait(`document.querySelector('#status')?.dataset.state === 'error' && document.querySelector('#status')?.dataset.uploading === 'false'`);
    assert.match(
      String(await evaluate(`document.querySelector('#status').textContent`)),
      /模型根/,
      "malformed JSON reports its root/parser issue",
    );
    assert.deepEqual(
      await visibleModuleIds(),
      alphaModules,
      "malformed upload keeps the previous local model",
    );
    assert.equal(
      await evaluate(`document.querySelector('#status').dataset.modelId`),
      "upload-alpha",
    );

    await chooseModelFile(
      "schema-error.json",
      JSON.stringify({
        id: "schema-error",
        root: { id: "root" },
        data: [],
        connections: [],
      }),
    );
    await wait(`document.querySelector('#status')?.textContent?.includes('root.name')`);
    assert.match(
      String(await evaluate(`document.querySelector('#status').textContent`)),
      /root\.name: /,
      "schema errors include the exact issue path and message",
    );
    assert.deepEqual(
      await visibleModuleIds(),
      alphaModules,
      "schema failure keeps the previous local model",
    );

    await chooseModelFile(
      "semantic-error.json",
      JSON.stringify({
        id: "semantic-error",
        root: {
          id: "semantic-root",
          name: "Semantic",
          ports: [{ id: "out", direction: "out", data: "payload" }],
        },
        data: [{ id: "payload", name: "Payload" }],
        connections: [
          {
            data: "missing",
            from: ["semantic-root", "out"],
            to: [["semantic-root", "out"]],
          },
        ],
      }),
    );
    await wait(`document.querySelector('#status')?.textContent?.includes('connections.0.data')`);
    assert.match(
      String(await evaluate(`document.querySelector('#status').textContent`)),
      /connections\.0\.data: Unknown data element missing/,
      "semantic errors include the exact issue path and message",
    );
    assert.deepEqual(
      await visibleModuleIds(),
      alphaModules,
      "semantic failure keeps the previous local model",
    );
    assert.equal(
      await evaluate(`document.querySelector('#status').dataset.modelSource`),
      "local",
    );
    await screenshot("native-upload-invalid-retained");

    await chooseModelFile("beta.json", JSON.stringify(uploadBeta));
    await wait(`document.querySelector('#status')?.dataset.modelId === 'upload-beta' && document.querySelector('#status')?.dataset.state === 'ready'`);
    assert.deepEqual(await visibleModuleIds(), ["beta-producer", "beta-consumer"]);
    assert.equal(
      modelRequests.length,
      requestsBeforeUpload,
      "local uploads and switches never request the server",
    );
    await screenshot("native-upload-beta");

    await click("#restore-default");
    await wait(`document.querySelector('#status')?.dataset.modelSource === 'server' && document.querySelector('#status')?.dataset.modelId === 'system-model-viewer' && document.querySelector('#status')?.dataset.state === 'ready'`);
    assert.equal(
      await evaluate(`!!document.querySelector('#restore-default')`),
      false,
      "restore-default leaves local mode",
    );
    assert.equal(
      await evaluate(`document.querySelector('#refresh').disabled`),
      false,
      "server refresh is available after restoring the default model",
    );
    const pollingResumeStart = modelRequests.length;
    await new Promise((resolveWait) => setTimeout(resolveWait, 2500));
    assert.ok(
      modelRequests.length > pollingResumeStart,
      "restoring the default model resumes polling",
    );

    const invalidStart = await evaluate(`window.__viewerTrace.length`);
    const validIds = await evaluate(
      `[...document.querySelectorAll('.react-flow__node')].map(n=>n.dataset.id)`,
    );
    const beforeInvalid = await transform();
    await writeFile(modelPath, "{ invalid json");
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'error'`);
    assert.deepEqual(
      await evaluate(
        `[...document.querySelectorAll('.react-flow__node')].map(n=>n.dataset.id)`,
      ),
      validIds,
      "invalid refresh retains the last valid nodes",
    );
    assert.equal(
      await transform(),
      beforeInvalid,
      "invalid refresh retains the viewport",
    );
    assert.ok(
      (await evaluate(`window.__viewerTrace.length`)) > invalidStart,
      "invalid refresh is traced",
    );
    const errorLayout = await evaluate(`(()=>{
      const s=document.querySelector('#status').getBoundingClientRect();
      const t=document.querySelector('.toolbar').getBoundingClientRect();
      const overlap=!(s.right<=t.left||s.left>=t.right||s.bottom<=t.top||s.top>=t.bottom);
      const el=document.querySelector('#status');
      return {status:s.toJSON(),toolbar:t.toJSON(),overlap,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,innerW:innerWidth,innerH:innerHeight};
    })()`);
    assert.equal(errorLayout.overlap, false, "error status is not covered by the toolbar");
    assert.ok(
      errorLayout.status.top >= 0 &&
        errorLayout.status.bottom <= errorLayout.innerH &&
        errorLayout.status.left >= 0 &&
        errorLayout.status.right <= errorLayout.innerW,
      "error status is fully inside the viewport",
    );
    assert.ok(
      errorLayout.scrollHeight <= errorLayout.clientHeight + 1,
      "error status text is not clipped",
    );
    await screenshot("native-invalid-retained");
    const recoveryStart = await evaluate(`window.__viewerTrace.length`);
    await writeFile(modelPath, originalModel);
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
    assert.ok(
      (await evaluate(`window.__viewerTrace.length`)) > recoveryStart,
      "recovery refresh is traced",
    );

    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 375,
      height: 667,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    const narrow = JSON.parse(
      String(
        await evaluate(`JSON.stringify((()=>{
          const se=document.scrollingElement; const canvas=document.querySelector('.canvas-panel').getBoundingClientRect(); const toolbar=document.querySelector('.toolbar').getBoundingClientRect(); const mini=document.querySelector('.react-flow__minimap');
          return {docW:se.scrollWidth, innerW:innerWidth, docH:se.scrollHeight, innerH:innerHeight, canvas:{w:canvas.width,h:canvas.height}, toolbarPos:getComputedStyle(document.querySelector('.toolbar')).position, toolbar:{left:toolbar.left,right:toolbar.right}, mini:mini?getComputedStyle(mini).display:null, bodyOverflow:getComputedStyle(document.body).overflow};
        })())`),
      ),
    );
    assert.ok(narrow.docW <= narrow.innerW + 1, "narrow layout has no horizontal overflow");
    assert.ok(narrow.canvas.h >= 260, "narrow canvas keeps usable height");
    assert.ok(
      ["static", "relative"].includes(narrow.toolbarPos),
      "narrow toolbar stays in normal flow",
    );
    assert.ok(narrow.toolbar.left >= 0 && narrow.toolbar.right <= narrow.innerW, "narrow toolbar stays in viewport");
    assert.equal(narrow.mini, "none", "minimap is hidden on narrow screens");
    assert.equal(narrow.bodyOverflow, "auto", "narrow page can scroll instead of clipping");
    await evaluate(`window.scrollTo(0, document.scrollingElement.scrollHeight)`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    const bottom = await evaluate(`(()=>{const r=document.querySelector('.inspector').getBoundingClientRect();return {bottom:r.bottom+scrollY,doc:document.scrollingElement.scrollHeight,scrollY,innerH:innerHeight};})()`);
    assert.ok(
      bottom.scrollY + bottom.innerH >= bottom.bottom - 2,
      "narrow inspector is reachable by scrolling",
    );
    await screenshot("native-narrow-375x667");

    await evaluate(`window.scrollTo(0,0)`);
    await writeFile(modelPath, "{ invalid json");
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'error'`);
    const narrowError = await evaluate(`(()=>{
      const s=document.querySelector('#status').getBoundingClientRect();
      const t=document.querySelector('.toolbar').getBoundingClientRect();
      const el=document.querySelector('#status');
      const overlap=!(s.right<=t.left||s.left>=t.right||s.bottom<=t.top||s.top>=t.bottom);
      return {status:s.toJSON(),toolbar:t.toJSON(),overlap,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,innerW:innerWidth,innerH:innerHeight};
    })()`);
    assert.equal(narrowError.overlap, false, "narrow error status is not covered by the toolbar");
    assert.ok(
      narrowError.status.top >= 0 &&
        narrowError.status.bottom <= narrowError.innerH &&
        narrowError.status.left >= 0 &&
        narrowError.status.right <= narrowError.innerW,
      "narrow error status is fully inside the viewport",
    );
    assert.ok(
      narrowError.scrollHeight <= narrowError.clientHeight + 1,
      "narrow error status text is not clipped",
    );
    await writeFile(modelPath, originalModel);
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);

    assert.deepEqual(
      [...methods.entries()].filter(([method]) => method !== "GET"),
      [],
      "the viewer only issues GET requests",
    );
    assert.deepEqual(errors, [], "no console errors or uncaught exceptions");

    const summary = {
      status: shape.status,
      edgesSvg: shape.edgesSvg,
      modules: shape.modules,
      bands: shape.bands,
      edges: shape.edges,
      labels: labels.count,
      labelOverlaps: labels.overlaps.length,
      labelCollisions: labels.collisions.length,
      handles: shape.handles.length,
      markers: shape.markers,
      paintedEdges: painted.size,
      probes: probes.length,
      clickLatency,
      errorLayout,
      narrowError,
      narrow,
      requests: Object.fromEntries(methods),
    };
    await writeFile(
      join(evidence, "native-browser-summary.json"),
      JSON.stringify(summary, null, 2),
    );
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    if (cdp) cdp.close();
    if (browser) await stopBrowser(browser, true);
    if (server) await new Promise<void>((done) => server!.close(() => done()));
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
