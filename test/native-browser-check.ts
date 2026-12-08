import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "../src/server.js";
import { launchCDP } from "./browser-cdp.js";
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
  let server: ReturnType<typeof createServer> | undefined;
  let cdp: Awaited<ReturnType<typeof launchCDP>> | undefined;
  try {
    const modelPath = join(temp, "system.json");
    const originalModel = await readFile(
      join(root, "test/fixtures/viewer-system.json"),
    );
    const emsModels = {
      new: await readFile(join(root, "test/fixtures/ems-new.json"), "utf8"),
      old: await readFile(join(root, "test/fixtures/ems-old.json"), "utf8"),
    };
    const mergedDefaultModel = await readFile(
      join(root, "model/system.json"),
      "utf8",
    );
    await writeFile(modelPath, originalModel);
    server = createServer(modelPath);
    await new Promise<void>((resolveListen) =>
      server!.listen(0, "127.0.0.1", resolveListen),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    cdp = await launchCDP({ width: 1440, height: 900 });
    const browserVersion = (
      await cdp.call("Browser.getVersion")
    ).result.product as string;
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
    const dragModuleAndCheckHighlight = async (id: string) => {
      const before = await evaluate(`(()=>{
        const node=document.querySelector('.react-flow__node[data-id="module:${id}"]');
        if(!node) throw new Error('Missing upload node ${id}');
        const hit=node.querySelector('.module-hit');
        const hr=hit.getBoundingClientRect();
        return {x:hr.x+hr.width/2,y:hr.y+hr.height/2,transform:node.style.transform,box:{x:node.getBoundingClientRect().x,y:node.getBoundingClientRect().y}};
      })()`);
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mousePressed",
        button: "left",
        clickCount: 1,
        x: before.x,
        y: before.y,
      });
      for (let step = 1; step <= 4; step++) {
        await cdp!.call("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          buttons: 1,
          x: before.x + (32 * step) / 4,
          y: before.y + (16 * step) / 4,
        });
        await new Promise((resolveWait) => setTimeout(resolveWait, 30));
      }
      const highlighted = await evaluate(
        `document.querySelectorAll('.react-flow__edge.highlighted').length`,
      );
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        button: "left",
        clickCount: 1,
        x: before.x + 32,
        y: before.y + 16,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      const after = await evaluate(`(()=>{
        const node=document.querySelector('.react-flow__node[data-id="module:${id}"]');
        return {transform:node.style.transform,box:{x:node.getBoundingClientRect().x,y:node.getBoundingClientRect().y}};
      })()`);
      assert.ok(highlighted > 0, `${id}: upload drag highlights associated edges`);
      assert.notEqual(after.transform, before.transform, `${id}: upload remains draggable`);
      assert.ok(
        Math.abs(after.box.x - before.box.x) > 8,
        `${id}: upload drag changes screen position`,
      );
      return { highlighted, before, after };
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
      const onTop = Math.abs(handle.cy - handle.nodeRect.top) <= 7;
      const onBottom = Math.abs(handle.cy - handle.nodeRect.bottom) <= 7;
      const onSide =
        handle.side === "left"
          ? onLeft
          : handle.side === "right"
            ? onRight
            : handle.side === "top"
              ? onTop
              : onBottom;
      assert.ok(
        onSide,
        `${handle.id}: handle sits on the ${handle.side} node boundary`,
      );
      assert.ok(
        handle.side === "left" || handle.side === "right"
          ? handle.cy >= handle.nodeRect.top - 1 &&
              handle.cy <= handle.nodeRect.bottom + 1
          : handle.cx >= handle.nodeRect.left - 1 &&
              handle.cx <= handle.nodeRect.right + 1,
        `${handle.id}: handle stays within its node boundary`,
      );
    }
    const firstScreen = JSON.parse(
      String(
        await evaluate(`JSON.stringify((()=>{
          const canvas=document.querySelector('.react-flow-canvas').getBoundingClientRect();
          const nodes=[...document.querySelectorAll('.react-flow__node')].map((node)=>({id:node.dataset.id,box:node.getBoundingClientRect().toJSON()}));
          return {
            canvas:canvas.toJSON(),
            outside:nodes.filter(({box})=>box.left<canvas.left-2||box.top<canvas.top-2||box.right>canvas.right+2||box.bottom>canvas.bottom+2).map(({id})=>id)
          };
        })())`),
      ),
    );
    assert.deepEqual(firstScreen.outside, [], "the initial layout is fully visible on first paint");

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
    // Edge label placement runs as a time-sliced job; wait for the current
    // pass to land before measuring collisions.
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await wait("window.__viewerPerf?.labelPending !== 1");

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
            const nearest=(x,y,role)=>handles.filter(h=>h.role===role).map(h=>({...h,d:distance(h,x,y)})).sort((u,v)=>u.d-v.d)[0];
            return {id, start:{x:ps.x,y:ps.y}, end:{x:pt.x,y:pt.y}, source:nearest(ps.x,ps.y,'source'), target:nearest(pt.x,pt.y,'target'), length:L};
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

    const canvasCenter = await evaluate(
      `(()=>{const r=document.querySelector('.react-flow-canvas').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`,
    );
    const wheelBefore = await zoomOf();
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: canvasCenter.x,
      y: canvasCenter.y,
      deltaX: 0,
      deltaY: -120,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    const wheelAfter = await zoomOf();
    assert.ok(
      wheelAfter! > wheelBefore!,
      `wheel zooms the canvas (${wheelBefore} -> ${wheelAfter})`,
    );
    const ctrlWheelBefore = wheelAfter;
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: canvasCenter.x,
      y: canvasCenter.y,
      deltaX: 0,
      deltaY: -120,
      modifiers: 2,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    const ctrlWheelAfter = await zoomOf();
    assert.ok(
      ctrlWheelAfter! > ctrlWheelBefore!,
      `Ctrl+wheel zooms the canvas (${ctrlWheelBefore} -> ${ctrlWheelAfter})`,
    );
    const wheelZoom = {
      before: wheelBefore,
      after: wheelAfter,
      ctrlAfter: ctrlWheelAfter,
    };
    await screenshot("native-wheel-zoomed");

    const nodeDrag = await evaluate(`(()=>{
      const hit=[...document.querySelectorAll('.module-hit')].find(n=>n.closest('.react-flow__node')?.dataset.id?.includes('parse-model')) ?? document.querySelector('.module-hit');
      const node=hit.closest('.react-flow__node'); const nr=node.getBoundingClientRect();
      const candidates=[
        [nr.left+Math.min(32,nr.width/4),nr.top+nr.height-18],
        [nr.right-Math.min(32,nr.width/4),nr.top+nr.height-18],
        [nr.left+nr.width/2,nr.top+nr.height/2],
        [hit.getBoundingClientRect().left+hit.getBoundingClientRect().width/2,hit.getBoundingClientRect().top+hit.getBoundingClientRect().height/2],
      ];
      for(const [x,y] of candidates){
        const target=document.elementFromPoint(x,y);
        if(target?.closest('.react-flow__node')?.dataset.id===node.dataset.id){
          return {x,y,nodeId:node.dataset.id,nodeTransform:node.style.transform,nodeBox:{x:nr.x,y:nr.y}};
        }
      }
      return {x:nr.left+nr.width/2,y:nr.top+nr.height/2,nodeId:node.dataset.id,nodeTransform:node.style.transform,nodeBox:{x:nr.x,y:nr.y}};
    })()`);
    const viewportBeforeNodeDrag = await transform();
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      x: nodeDrag.x,
      y: nodeDrag.y,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    for (let step = 1; step <= 3; step++) {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        buttons: 1,
        x: nodeDrag.x + (45 * step) / 3,
        y: nodeDrag.y + (25 * step) / 3,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 30));
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    const duringDrag = await evaluate(`(()=>({
      highlighted: document.querySelectorAll('.react-flow__edge.highlighted').length,
      dimmed: document.querySelectorAll('.react-flow__edge.dimmed').length,
      total: document.querySelectorAll('.react-flow__edge').length,
    }))()`);
    assert.ok(duringDrag.highlighted > 0, "dragging a module highlights associated edges");
    assert.equal(
      duringDrag.highlighted + duringDrag.dimmed,
      duringDrag.total,
      "every other edge is dimmed while dragging",
    );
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
      "dragging a node does not pan the viewport",
    );
    const nodeAfterDrag = await evaluate(
      `(()=>{const n=document.querySelector('.react-flow__node[data-id="${nodeDrag.nodeId.replace(/"/g, '\\"')}"]');return {transform:n.style.transform,box:n.getBoundingClientRect().toJSON()};})()`,
    );
    assert.notEqual(
      nodeAfterDrag.transform,
      nodeDrag.nodeTransform,
      "the dragged module moves",
    );
    assert.ok(
      Math.abs(nodeAfterDrag.box.x - nodeDrag.nodeBox.x) > 10,
      "the dragged module changes its screen position",
    );
    const afterDrag = await evaluate(`(()=>({
      highlighted: document.querySelectorAll('.react-flow__edge.highlighted').length,
      dimmed: document.querySelectorAll('.react-flow__edge.dimmed').length,
    }))()`);
    assert.equal(afterDrag.highlighted, 0, "highlight clears after drag stop");
    assert.equal(afterDrag.dimmed, 0, "dimming clears after drag stop");

    await click("#overview");
    await evaluate(`document.querySelector('.module-node[data-id="parse-model"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await wait(`document.querySelector('#refine')?.hidden === false`);
    await click("#refine");
    const requestsBeforeUpload = modelRequests.length;
    await chooseModelFile("alpha.json", JSON.stringify(uploadAlpha));
    await wait(`document.querySelector('#status')?.dataset.modelSource === 'local' && document.querySelector('#status')?.dataset.modelId === 'upload-alpha' && document.querySelector('#status')?.dataset.state === 'ready'`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 350));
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
      "a vanished selection and expansion return navigation to the replacement overview",
    );
    assert.equal(
      await evaluate(`document.querySelectorAll('.react-flow__edge').length > 0`),
      true,
      "the uploaded model renders real flow edges",
    );
    const alphaEdgeShape = await evaluate(`(()=>{
      const paths=[...document.querySelectorAll('.react-flow__edge-path')];
      return {
        edges: document.querySelectorAll('.react-flow__edge').length,
        paths: paths.length,
        allHaveLength: paths.every(path=>path.getTotalLength()>0)
      };
    })()`);
    assert.equal(alphaEdgeShape.edges, alphaEdgeShape.paths);
    assert.equal(alphaEdgeShape.allHaveLength, true, "uploaded flow paths have real geometry");
    await screenshot("native-upload-alpha");

    const alphaDrag = await evaluate(`(()=>{
      const node=document.querySelector('.react-flow__node[data-id="module:alpha-source"]');
      const hit=node.querySelector('.module-hit');
      const nr=node.getBoundingClientRect();
      const hr=hit.getBoundingClientRect();
      return {x:hr.x+hr.width/2,y:hr.y+hr.height/2,nodeId:node.dataset.id,transform:node.style.transform,box:{x:nr.x,y:nr.y}};
    })()`);
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      x: alphaDrag.x,
      y: alphaDrag.y,
    });
    for (let step = 1; step <= 3; step++) {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        buttons: 1,
        x: alphaDrag.x + (36 * step) / 3,
        y: alphaDrag.y + (18 * step) / 3,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    }
    assert.ok(
      (await evaluate(
        `document.querySelectorAll('.react-flow__edge.highlighted').length`,
      )) > 0,
      "uploaded modules keep drag-time edge highlighting",
    );
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      x: alphaDrag.x + 36,
      y: alphaDrag.y + 18,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    const alphaAfterDrag = await evaluate(
      `(()=>{const node=document.querySelector('.react-flow__node[data-id="module:alpha-source"]');return {transform:node.style.transform,box:{x:node.getBoundingClientRect().x,y:node.getBoundingClientRect().y}};})()`,
    );
    assert.notEqual(
      alphaAfterDrag.transform,
      alphaDrag.transform,
      "uploaded modules remain draggable",
    );
    assert.ok(
      Math.abs(alphaAfterDrag.box.x - alphaDrag.box.x) > 8,
      "uploaded module drag changes its screen position",
    );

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
    await new Promise((resolveWait) => setTimeout(resolveWait, 350));
    assert.deepEqual(await visibleModuleIds(), ["beta-producer", "beta-consumer"]);
    assert.equal(
      modelRequests.length,
      requestsBeforeUpload,
      "local uploads and switches never request the server",
    );
    await screenshot("native-upload-beta");

    await chooseModelFile("new-ems.json", emsModels.new);
    await wait(`document.querySelector('#status')?.dataset.modelSource === 'local' && document.querySelector('#status')?.dataset.modelId === 'ems-trip-application-viewer' && document.querySelector('#status')?.dataset.state === 'ready'`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    const newEmsModules = await visibleModuleIds();
    const newEmsDrag = await dragModuleAndCheckHighlight("shared-master-data");
    await screenshot("merged-upload-new-ems");

    await chooseModelFile("old-ems.json", emsModels.old);
    await wait(`document.querySelector('#status')?.dataset.modelSource === 'local' && document.querySelector('#status')?.dataset.modelId === 'ems-old-trip-application-viewer' && document.querySelector('#status')?.dataset.state === 'ready'`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    const oldEmsModules = await visibleModuleIds();
    const oldEmsDrag = await dragModuleAndCheckHighlight("shared-master-data");
    await screenshot("merged-upload-old-ems");

    await chooseModelFile("merged-system.json", mergedDefaultModel);
    await wait(`document.querySelector('#status')?.dataset.modelSource === 'local' && document.querySelector('#status')?.dataset.modelId === 'trip-cash-advance' && document.querySelector('#status')?.dataset.state === 'ready'`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    const mergedDefaultModules = await visibleModuleIds();
    const mergedDefaultDrag = await dragModuleAndCheckHighlight(
      "shared-master-data",
    );
    await screenshot("merged-default-model");

    await chooseModelFile("merged-invalid.json", "{ invalid merged json");
    await wait(`document.querySelector('#status')?.dataset.state === 'error' && document.querySelector('#status')?.dataset.uploading === 'false'`);
    assert.deepEqual(
      await visibleModuleIds(),
      mergedDefaultModules,
      "invalid merged upload keeps the previous default model",
    );
    await screenshot("merged-upload-invalid");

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
      const status=document.querySelector('#status');
      const toast=document.querySelector('.viewer-toast');
      const toolbar=document.querySelector('.toolbar');
      const s=status.getBoundingClientRect();
      const t=toolbar.getBoundingClientRect();
      const toastBox=toast?toast.getBoundingClientRect():null;
      const style=getComputedStyle(toolbar);
      return {
        statusHidden:s.width<=1&&s.height<=1,
        statusRole:status.getAttribute('role'),
        statusLive:status.getAttribute('aria-live'),
        statusText:status.textContent,
        toastText:toast?.textContent??null,
        toastState:toast?.dataset.state??null,
        toast:toastBox?toastBox.toJSON():null,
        toastToolbarOverlap:toastBox?!(toastBox.right<=t.left||toastBox.left>=t.right||toastBox.bottom<=t.top||toastBox.top>=t.bottom):null,
        toolbar:{left:t.left,right:t.right,top:t.top,bottom:t.bottom,background:style.backgroundColor,border:style.borderTopWidth,shadow:style.boxShadow,position:style.position},
        headerPresent:!!document.querySelector('header,.eyebrow,.intro,.status-block,.model-mode-note,.selection-note'),
        innerW:innerWidth,innerH:innerHeight
      };
    })()`);
    assert.equal(errorLayout.statusHidden, true, "live status is visually hidden");
    assert.equal(errorLayout.statusRole, "status", "live status keeps role=status");
    assert.equal(errorLayout.statusLive, "polite", "live status keeps aria-live");
    assert.match(errorLayout.statusText, /保留上次有效视图/, "live status retains the error text");
    assert.match(errorLayout.toastText, /保留上次有效视图/, "error toast exposes the failure");
    assert.equal(errorLayout.toastState, "error", "error toast carries the error state");
    assert.equal(errorLayout.toastToolbarOverlap, false, "error toast is not covered by the toolbar");
    assert.ok(
      errorLayout.toast.top >= 0 &&
        errorLayout.toast.bottom <= errorLayout.innerH &&
        errorLayout.toast.left >= 0 &&
        errorLayout.toast.right <= errorLayout.innerW,
      "error toast is fully inside the viewport",
    );
    assert.equal(errorLayout.headerPresent, false, "page header markup is removed");
    assert.equal(errorLayout.toolbar.background, "rgba(0, 0, 0, 0)", "toolbar has no card background");
    assert.equal(errorLayout.toolbar.border, "0px", "toolbar has no border");
    assert.equal(errorLayout.toolbar.shadow, "none", "toolbar has no shadow");
    assert.equal(errorLayout.toolbar.position, "absolute", "toolbar floats above the canvas");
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
          const se=document.scrollingElement;
          const canvas=document.querySelector('.canvas-panel').getBoundingClientRect();
          const toolbarEl=document.querySelector('.toolbar');
          const toolbar=toolbarEl.getBoundingClientRect();
          const guide=document.querySelector('.flow-guide')?.getBoundingClientRect();
          const controls=document.querySelector('.react-flow__controls')?.getBoundingClientRect();
          const mini=document.querySelector('.react-flow__minimap');
          const overlap=(a,b)=>!!a&&!!b&&!(a.right<=b.left||a.left>=b.right||a.bottom<=b.top||a.top>=b.bottom);
          const style=getComputedStyle(toolbarEl);
          const queryButton=document.querySelector('#query-toggle').getBoundingClientRect();
          const hit=document.elementFromPoint(queryButton.x+queryButton.width/2,queryButton.y+queryButton.height/2);
          return {
            docW:se.scrollWidth, innerW:innerWidth, docH:se.scrollHeight, innerH:innerHeight,
            canvas:{w:canvas.width,h:canvas.height,top:canvas.top,bottom:canvas.bottom},
            toolbarPos:style.position, toolbarBackground:style.backgroundColor, toolbarBorder:style.borderTopWidth, toolbarShadow:style.boxShadow,
            toolbar:{left:toolbar.left,right:toolbar.right,top:toolbar.top,bottom:toolbar.bottom,height:toolbar.height},
            guide:guide?{top:guide.top,bottom:guide.bottom}:null,
            toolbarGuideOverlap:overlap(toolbar,guide),
            controlsToolbarOverlap:overlap(toolbar,controls),
            queryButtonHit:hit===document.querySelector('#query-toggle')||document.querySelector('#query-toggle').contains(hit),
            mini:mini?getComputedStyle(mini).display:null,
            bodyOverflow:getComputedStyle(document.body).overflow,
            headerPresent:!!document.querySelector('header,.eyebrow,.intro,.status-block,.model-mode-note,.selection-note')
          };
        })())`),
      ),
    );
    assert.ok(narrow.docW <= narrow.innerW + 1, "narrow layout has no horizontal overflow");
    assert.ok(narrow.canvas.h >= 260, "narrow canvas keeps usable height");
    assert.equal(narrow.toolbarPos, "absolute", "narrow toolbar floats above the canvas");
    assert.equal(narrow.toolbarBackground, "rgba(0, 0, 0, 0)", "narrow toolbar background is transparent");
    assert.equal(narrow.toolbarBorder, "0px", "narrow toolbar has no border");
    assert.equal(narrow.toolbarShadow, "none", "narrow toolbar has no shadow");
    assert.ok(narrow.toolbar.left >= 0 && narrow.toolbar.right <= narrow.innerW, "narrow toolbar stays in viewport");
    assert.equal(narrow.toolbarGuideOverlap, false, "narrow toolbar does not cover the flow guide");
    assert.equal(narrow.controlsToolbarOverlap, false, "narrow toolbar does not cover React Flow controls");
    assert.ok(narrow.toolbar.height <= narrow.canvas.h * 0.5, "narrow toolbar leaves most of the canvas usable");
    assert.equal(narrow.queryButtonHit, true, "narrow toolbar buttons stay clickable");
    assert.equal(narrow.headerPresent, false, "narrow page header markup is removed");
    assert.equal(narrow.mini, "none", "minimap is hidden on narrow screens");
    assert.equal(narrow.bodyOverflow, "auto", "narrow page can scroll instead of clipping");
    const crumbStrip = JSON.parse(
      String(
        await evaluate(`JSON.stringify((()=>{
          const crumbs=document.querySelector('#breadcrumbs');
          const box=crumbs.getBoundingClientRect();
          const buttons=[...crumbs.querySelectorAll('button')];
          const last=buttons.length?buttons[buttons.length-1].getBoundingClientRect():null;
          const x=last?Math.min(box.right-12,last.right+40):box.left+box.width/2;
          const y=box.top+box.height/2;
          const hit=document.elementFromPoint(x,y);
          return {
            box:{left:box.left,right:box.right,top:box.top,bottom:box.bottom},
            button:last?{left:last.left,right:last.right,top:last.top,bottom:last.bottom,cx:last.left+last.width/2,cy:last.top+last.height/2}:null,
            point:{x,y},
            hitPane:!!hit?.closest('.react-flow__pane'),
            pointer:getComputedStyle(crumbs).pointerEvents,
            buttonPointer:last?getComputedStyle(crumbs.querySelector('button')).pointerEvents:null
          };
        })())`),
      ),
    );
    assert.equal(crumbStrip.pointer, "none", "breadcrumb container does not capture blank strip gestures");
    assert.equal(crumbStrip.buttonPointer, "auto", "breadcrumb buttons remain clickable");
    assert.equal(crumbStrip.hitPane, true, "breadcrumb blank strip hit-tests to the canvas pane");
    assert.ok(
      crumbStrip.point.x > crumbStrip.button.right,
      "gesture point is inside the blank breadcrumb strip",
    );
    const crumbPanBefore = await transform();
    await cdp!.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      x: crumbStrip.point.x,
      y: crumbStrip.point.y,
    });
    for (let step = 1; step <= 4; step++) {
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        buttons: 1,
        x: crumbStrip.point.x - (18 * step) / 4,
        y: crumbStrip.point.y - (11 * step) / 4,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 30));
    }
    await cdp!.call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      x: crumbStrip.point.x - 18,
      y: crumbStrip.point.y - 11,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    const crumbPanAfter = await transform();
    assert.notEqual(
      crumbPanAfter,
      crumbPanBefore,
      "drag inside the breadcrumb blank strip pans the canvas",
    );
    const crumbZoomBefore = await zoomOf();
    await cdp!.call("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: crumbStrip.point.x,
      y: crumbStrip.point.y,
      deltaX: 0,
      deltaY: 120,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    const crumbZoomAfter = await zoomOf();
    assert.notEqual(
      crumbZoomAfter,
      crumbZoomBefore,
      "wheel inside the breadcrumb blank strip zooms the canvas",
    );
    await screenshot("native-narrow-crumb-strip-gesture");
    const crumbClickBefore = await transform();
    await cdp!.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      button: "left",
      clickCount: 1,
      x: crumbStrip.button.cx,
      y: crumbStrip.button.cy,
    });
    await cdp!.call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      button: "left",
      clickCount: 1,
      x: crumbStrip.button.cx,
      y: crumbStrip.button.cy,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    const crumbClickAfter = await transform();
    assert.notEqual(
      crumbClickAfter,
      crumbClickBefore,
      "breadcrumb button still navigates the canvas",
    );
    console.log(
      `CRUMB_STRIP_METRICS=${JSON.stringify({
        pointer: crumbStrip.pointer,
        buttonPointer: crumbStrip.buttonPointer,
        blankStripWidth: Math.round(
          crumbStrip.box.right - crumbStrip.button.right,
        ),
        hitPane: crumbStrip.hitPane,
        panBefore: crumbPanBefore,
        panAfter: crumbPanAfter,
        zoomBefore: crumbZoomBefore,
        zoomAfter: crumbZoomAfter,
        clickBefore: crumbClickBefore,
        clickAfter: crumbClickAfter,
      })}`,
    );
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
      const status=document.querySelector('#status');
      const toast=document.querySelector('.viewer-toast');
      const toolbar=document.querySelector('.toolbar').getBoundingClientRect();
      const s=status.getBoundingClientRect();
      const toastBox=toast?toast.getBoundingClientRect():null;
      return {
        statusHidden:s.width<=1&&s.height<=1,
        statusText:status.textContent,
        toastText:toast?.textContent??null,
        toastState:toast?.dataset.state??null,
        toast:toastBox?toastBox.toJSON():null,
        toastToolbarOverlap:toastBox?!(toastBox.right<=toolbar.left||toastBox.left>=toolbar.right||toastBox.bottom<=toolbar.top||toastBox.top>=toolbar.bottom):null,
        innerW:innerWidth,innerH:innerHeight
      };
    })()`);
    assert.equal(narrowError.statusHidden, true, "narrow live status is visually hidden");
    assert.match(narrowError.statusText, /保留上次有效视图/, "narrow live status retains the error text");
    assert.match(narrowError.toastText, /保留上次有效视图/, "narrow error toast exposes the failure");
    assert.equal(narrowError.toastState, "error", "narrow error toast carries the error state");
    assert.equal(narrowError.toastToolbarOverlap, false, "narrow error toast is not covered by the toolbar");
    assert.ok(
      narrowError.toast.top >= 0 &&
        narrowError.toast.bottom <= narrowError.innerH &&
        narrowError.toast.left >= 0 &&
        narrowError.toast.right <= narrowError.innerW,
      "narrow error toast is fully inside the viewport",
    );
    await writeFile(modelPath, originalModel);
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);

    assert.deepEqual(
      [...methods.entries()].filter(([method]) => method !== "GET"),
      [],
      "the viewer only issues GET requests",
    );
    const viewerMethodsBeforeProbe = Object.fromEntries(methods);
    assert.deepEqual(errors, [], "no console errors or uncaught exceptions");
    const post = await evaluate(
      `fetch("/model",{method:"POST"}).then((response)=>({status:response.status,allow:response.headers.get("allow")}))`,
    );
    assert.equal(post.status, 405, "the model endpoint rejects non-GET writes");
    assert.equal(post.allow, "GET", "the model endpoint advertises GET only");

    const summary = {
      browser: browserVersion,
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
      firstScreen,
      wheelZoom,
      post,
      upload: {
        alphaModules,
        localPausedRequests: localRequestStart - requestsBeforeUpload,
        pollingResumedRequests:
          modelRequests.length - pollingResumeStart,
        restoreModelId: "system-model-viewer",
        newEms: {
          modules: newEmsModules,
          drag: newEmsDrag,
        },
        oldEms: {
          modules: oldEmsModules,
          drag: oldEmsDrag,
        },
        defaultModel: {
          modules: mergedDefaultModules,
          drag: mergedDefaultDrag,
        },
      },
      viewerMethodsBeforeProbe,
      requests: Object.fromEntries(methods),
    };
    await writeFile(
      join(evidence, "native-browser-summary.json"),
      JSON.stringify(summary, null, 2),
    );
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    if (cdp) await cdp.close();
    if (server) await new Promise<void>((done) => server!.close(() => done()));
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
