import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "../src/server.js";
import { launchCDP } from "./browser-cdp.js";
import { decodePng } from "./browser-pixels.js";

const root = resolve(new URL("../..", import.meta.url).pathname);

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), "system-model-edge-repair-"));
  const evidence =
    process.env.EDGE_REPAIR_EVIDENCE_DIR ??
    (await mkdtemp(join(tmpdir(), "edge-repair-evidence-")));
  let server: ReturnType<typeof createServer> | undefined;
  let cdp: Awaited<ReturnType<typeof launchCDP>> | undefined;
  const results: Record<string, unknown> = {};
  try {
    const modelPath = join(temp, "system.json");
    const originalModel = await readFile(
      join(root, "test/fixtures/viewer-system.json"),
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
    const errors: string[] = [];
    cdp.on(
      "Network.requestWillBeSent",
      ({ request }: { request: { method: string } }) =>
        methods.set(request.method, (methods.get(request.method) ?? 0) + 1),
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
    const wait = async (expression: string, timeout = 20000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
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
    const clickElement = async (selector: string) => {
      await evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
    };
    const navigate = async (url: string) => {
      await cdp!.call("Page.navigate", { url });
      await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    };
    const snapshot = async () =>
      JSON.parse(
        String(
          await evaluate(`JSON.stringify((()=>{
            const edges=[...document.querySelectorAll('.react-flow__edge')];
            const labels=[...document.querySelectorAll('.react-flow__edge-text')];
            const handles=[...document.querySelectorAll('.react-flow__handle')].map(h=>{
              const r=h.getBoundingClientRect();
              return {id:h.dataset.handleKey,role:h.dataset.handleRole,cx:r.x+r.width/2,cy:r.y+r.height/2,rect:{left:r.left,right:r.right,top:r.top,bottom:r.bottom},node:h.closest('.react-flow__node').dataset.id};
            });
            const nodes=[...document.querySelectorAll('.react-flow__node')].map(n=>({id:n.dataset.id,r:n.getBoundingClientRect().toJSON()}));
            const canvas=document.querySelector('.react-flow-canvas')?.getBoundingClientRect();
            const selected=document.querySelector('.module-node.selected')?.closest('.react-flow__node')?.getBoundingClientRect();
            const attachments=edges.map(g=>{
              const p=g.querySelector('.react-flow__edge-path'); const m=p.getScreenCTM(); const L=p.getTotalLength();
              const a=p.getPointAtLength(0), b=p.getPointAtLength(L);
              const ps=new DOMPoint(a.x,a.y).matrixTransform(m), pt=new DOMPoint(b.x,b.y).matrixTransform(m);
              const distance=(h,x,y)=>Math.max(0,h.rect.left-x,x-h.rect.right,h.rect.top-y,y-h.rect.bottom);
              const nearest=(x,y,role)=>handles.filter(h=>h.role===role).map(h=>({...h,d:distance(h,x,y)})).sort((u,v)=>u.d-v.d)[0];
              const labelElement=g.querySelector('.react-flow__edge-text');
              const content=g.querySelector('.flow-edge-content');
              const declared=(handleId,node,x,y,role)=>{
                const handle=handleId?handles.find((item)=>item.id===handleId&&item.node===node):undefined;
                return handle?{...handle,d:distance(handle,x,y)}:nearest(x,y,role);
              };
              return {
                id:g.dataset.id,
                start:{x:ps.x,y:ps.y},
                end:{x:pt.x,y:pt.y},
                source:declared(content?.dataset.sourceHandle,content?.dataset.sourceNode,ps.x,ps.y,'source'),
                target:declared(content?.dataset.targetHandle,content?.dataset.targetNode,pt.x,pt.y,'target'),
                length:L,
                labelRect:labelElement?labelElement.getBoundingClientRect().toJSON():null,
                labelText:labelElement?.textContent??'',
                dataId:content?.dataset.dataId??null,
                segmentKind:content?.dataset.segmentKind??null,
                flowId:content?.dataset.flowId??null,
                sourceNode:content?.dataset.sourceNode??null,
                sourceHandle:content?.dataset.sourceHandle??null,
                targetNode:content?.dataset.targetNode??null,
                targetHandle:content?.dataset.targetHandle??null,
              };
            });
            return {
              status:document.querySelector('#status')?.dataset.state,
              labelsShown:document.querySelector('.react-flow-canvas')?.dataset.labels,
              edgeVariant:document.querySelector('.react-flow-canvas')?.dataset.edgeVariant,
              nodes:nodes.length,
              edges:edges.length,
              labels:labels.length,
              labelTexts:labels.map(n=>n.textContent),
              labelBackgrounds:document.querySelectorAll('.react-flow__edge-textbg').length,
              labelCollisions:labels.flatMap((n,i)=>{const r=n.getBoundingClientRect();return labels.slice(i+1).filter(m=>{const s=m.getBoundingClientRect();return !(r.right<=s.left||r.left>=s.right||r.bottom<=s.top||r.top>=s.bottom);}).length;}),
              labelNodeOverlaps:labels.flatMap(n=>{const r=n.getBoundingClientRect();return nodes.filter(node=>!(r.right<=node.r.left||r.left>=node.r.right||r.bottom<=node.r.top||r.top>=node.r.bottom)).map(node=>node.id);}),
              labelHandleHits:labels.map(n=>{const r=n.getBoundingClientRect();return handles.filter(h=>h.cx>=r.left&&h.cx<=r.right&&h.cy>=r.top&&h.cy<=r.bottom).length;}).reduce((a,b)=>a+b,0),
              handles:handles.length,
              canvas:canvas?canvas.toJSON():null,
              nodeBBox:nodes.length?{left:Math.min(...nodes.map(n=>n.r.left)),top:Math.min(...nodes.map(n=>n.r.top)),right:Math.max(...nodes.map(n=>n.r.right)),bottom:Math.max(...nodes.map(n=>n.r.bottom))}:null,
              selected:selected?selected.toJSON():null,
              attachments,
            };
          })())`),
        ),
      ) as {
        status: string;
        labelsShown: string;
        edgeVariant: string;
        nodes: number;
        edges: number;
        labels: number;
        labelTexts: string[];
        labelBackgrounds: number;
        labelCollisions: number[];
        labelNodeOverlaps: string[];
        labelHandleHits: number;
        handles: number;
        canvas: { left: number; top: number; right: number; bottom: number } | null;
        nodeBBox: { left: number; top: number; right: number; bottom: number } | null;
        selected: { left: number; top: number; right: number; bottom: number } | null;
        attachments: {
          id: string;
          start: { x: number; y: number };
          end: { x: number; y: number };
          source: { id: string; d: number; role: string; node: string };
          target: { id: string; d: number; role: string; node: string };
          length: number;
          labelRect: { x: number; y: number; width: number; height: number } | null;
          labelText: string;
          dataId: string | null;
          segmentKind: string | null;
          flowId: string | null;
          sourceNode: string | null;
          sourceHandle: string | null;
          targetNode: string | null;
          targetHandle: string | null;
        }[];
      };
    const moduleGeometry = async () =>
      JSON.parse(
        String(
          await evaluate(`JSON.stringify((()=>[
            ...document.querySelectorAll('.react-flow__node')
          ].map((node)=>{
            const data=node.querySelector('.module-node');
            const rect=node.getBoundingClientRect();
            const match=/translate\\(\\s*([-\\d.]+)px(?:,\\s*|\\s+)([-\\d.]+)px\\s*\\)/.exec(node.style.transform);
            return {
              id:data?.dataset.id ?? node.dataset.id?.replace(/^module:/,''),
              parentId:data?.dataset.parentId ?? 'root',
              depth:Number(data?.dataset.depth ?? 0),
              flow:{x:match?Number(match[1]):0,y:match?Number(match[2]):0},
              screen:rect.toJSON(),
              transform:node.style.transform,
            };
          }))())`),
        ),
      ) as {
        id: string;
        parentId: string;
        depth: number;
        flow: { x: number; y: number };
        screen: {
          left: number;
          top: number;
          right: number;
          bottom: number;
          width: number;
          height: number;
        };
        transform: string;
      }[];
    const subtreeIds = (
      modules: Awaited<ReturnType<typeof moduleGeometry>>,
      moduleId: string,
    ) => {
      const ids = new Set([moduleId]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const module of modules) {
          if (ids.has(module.parentId) && !ids.has(module.id)) {
            ids.add(module.id);
            changed = true;
          }
        }
      }
      return ids;
    };
    const assertNear = (
      actual: number,
      expected: number,
      tolerance: number,
      message: string,
    ) => {
      assert.ok(
        Math.abs(actual - expected) <= tolerance,
        `${message}: expected ${expected}, got ${actual}`,
      );
    };
    const verifyParseResultChain = (
      snap: Awaited<ReturnType<typeof snapshot>>,
      label: string,
      strictSides = true,
    ) => {
      const candidates = snap.attachments.filter(
        (edge) => edge.dataId === "parse-result",
      );
      const internal = candidates.find(
        (edge) =>
          edge.segmentKind === "source-binding" &&
          edge.sourceNode === "module:parse-return" &&
          edge.targetNode === "module:parse-model",
      );
      const external = candidates.find(
        (edge) =>
          edge.segmentKind === "trunk" &&
          edge.sourceNode === "module:parse-model" &&
          edge.targetNode === "module:refresh-loop",
      );
      assert.ok(internal, `${label}: internal source-binding edge exists`);
      assert.ok(external, `${label}: external trunk edge exists`);
      assert.equal(
        internal!.targetNode,
        external!.sourceNode,
        `${label}: parse-model joins the internal and external segments`,
      );
      assert.equal(
        internal!.flowId,
        external!.flowId,
        `${label}: both segments keep the same normalized flow identity`,
      );
      assert.ok(
        internal!.length > 20 && external!.length > 20,
        `${label}: both chain segments have visible path length`,
      );
      assert.ok(
        internal!.labelText.trim() && external!.labelText.trim(),
        `${label}: both chain segments keep their data-name labels`,
      );
      if (strictSides) {
        assert.match(
          internal!.sourceHandle ?? "",
          /^out:top:/,
          `${label}: vertical child edge leaves through top`,
        );
        assert.match(
          internal!.targetHandle ?? "",
          /^in:bottom:/,
          `${label}: vertical child edge enters parent through bottom`,
        );
        assert.match(
          external!.sourceHandle ?? "",
          /^out:left:/,
          `${label}: external edge leaves horizontally`,
        );
        assert.match(
          external!.targetHandle ?? "",
          /^in:right:/,
          `${label}: external edge enters horizontally`,
        );
      }
      return {
        dataId: "parse-result",
        flowId: internal!.flowId,
        connected:
          internal!.targetNode === external!.sourceNode &&
          internal!.flowId === external!.flowId,
        internal: {
          id: internal!.id,
          sourceNode: internal!.sourceNode,
          sourceHandle: internal!.sourceHandle,
          targetNode: internal!.targetNode,
          targetHandle: internal!.targetHandle,
          label: internal!.labelText,
          start: internal!.start,
          end: internal!.end,
          labelRect: internal!.labelRect,
        },
        external: {
          id: external!.id,
          sourceNode: external!.sourceNode,
          sourceHandle: external!.sourceHandle,
          targetNode: external!.targetNode,
          targetHandle: external!.targetHandle,
          label: external!.labelText,
          start: external!.start,
          end: external!.end,
          labelRect: external!.labelRect,
        },
      };
    };

    const verifyAuthoredModelChain = (
      snap: Awaited<ReturnType<typeof snapshot>>,
      label: string,
    ) => {
      const chain = snap.attachments.filter(
        (edge) => edge.dataId === "authored-model",
      );
      assert.ok(
        chain.length >= 3,
        `${label}: AuthoredModel chain has at least three segments`,
      );
      const internal = chain.find(
        (edge) =>
          edge.segmentKind === "trunk" &&
          edge.sourceNode === "module:schema-check" &&
          (edge.targetNode === "module:parse-return" ||
            edge.targetNode === "module:semantic-index"),
      );
      const sourceBinding = chain.find(
        (edge) =>
          edge.segmentKind === "source-binding" &&
          edge.sourceNode === "module:parse-return" &&
          edge.targetNode === "module:parse-model",
      );
      const trunk = chain.find(
        (edge) =>
          edge.segmentKind === "trunk" &&
          edge.sourceNode === "module:parse-model" &&
          edge.targetNode === "module:refresh-loop",
      );
      const external = chain.filter(
        (edge) =>
          edge.segmentKind === "trunk" &&
          edge.sourceNode === "module:refresh-loop" &&
          (edge.targetNode === "module:view-pipeline" ||
            edge.targetNode === "module:svg-render"),
      );
      assert.ok(
        internal,
        `${label}: schema-check -> parse-return AuthoredModel edge exists`,
      );
      assert.ok(
        sourceBinding,
        `${label}: parse-return -> parse-model AuthoredModel source-binding edge exists`,
      );
      assert.ok(
        trunk,
        `${label}: parse-model -> refresh-loop AuthoredModel trunk edge exists`,
      );
      assert.ok(
        external.length >= 1,
        `${label}: external AuthoredModel consumer edge exists`,
      );
      const flowIds = [...new Set(chain.map((edge) => edge.flowId))];
      assert.ok(
        flowIds.length >= 3,
        `${label}: AuthoredModel chain keeps distinct segment flow ids`,
      );
      for (const edge of chain) {
        assert.equal(
          edge.dataId,
          "authored-model",
          `${label}: ${edge.id} keeps dataId authored-model across layers`,
        );
        assert.ok(
          edge.labelText.trim(),
          `${label}: ${edge.id} keeps a readable data-name label`,
        );
      }
      return {
        dataId: "authored-model",
        connected: Boolean(internal && sourceBinding && trunk && external.length),
        flowIds,
        segments: chain.map((edge) => ({
          id: edge.id,
          segmentKind: edge.segmentKind,
          flowId: edge.flowId,
          sourceNode: edge.sourceNode,
          sourceHandle: edge.sourceHandle,
          targetNode: edge.targetNode,
          targetHandle: edge.targetHandle,
          label: edge.labelText,
        })),
      };
    };
    const assertAttachments = (snap: Awaited<ReturnType<typeof snapshot>>, label: string) => {
      assert.ok(snap.edges > 0, `${label}: edges exist`);
      for (const edge of snap.attachments) {
        assert.ok(edge.source.d <= 2.5, `${label}/${edge.id}: starts on a handle`);
        assert.ok(edge.target.d <= 2.5, `${label}/${edge.id}: ends on a handle`);
        assert.equal(edge.source.role, "source", `${label}/${edge.id}: source role`);
        assert.equal(edge.target.role, "target", `${label}/${edge.id}: target role`);
        if (edge.sourceHandle) {
          assert.equal(
            edge.source.id,
            edge.sourceHandle,
            `${label}/${edge.id}: declared source handle is attached`,
          );
        }
        if (edge.targetHandle) {
          assert.equal(
            edge.target.id,
            edge.targetHandle,
            `${label}/${edge.id}: declared target handle is attached`,
          );
        }
        assert.notEqual(edge.source.node, edge.target.node, `${label}/${edge.id}: two nodes`);
      }
    };
    const assertPainted = async (snap: Awaited<ReturnType<typeof snapshot>>, name: string, label: string) => {
      const probes = JSON.parse(
        String(
          await evaluate(`JSON.stringify((()=>[...document.querySelectorAll('.react-flow__edge')].map(g=>{
            const id=g.dataset.id; const p=g.querySelector('.react-flow__edge-path'); const L=p.getTotalLength(); const m=p.getScreenCTM();
            const list=[];
            for(let i=1;i<32;i++){
              const q=p.getPointAtLength(L*i/32), s=new DOMPoint(q.x,q.y).matrixTransform(m);
              if(s.x>=2&&s.y>=2&&s.x<=innerWidth-2&&s.y<=innerHeight-2) list.push({x:s.x,y:s.y});
            }
            return {edge:id,points:list};
          }))())`),
        ),
      ) as { edge: string; points: { x: number; y: number }[] }[];
      const png = await screenshot(name);
      const image = decodePng(png);
      const ink = [23, 109, 134];
      const distance = (rgb: number[]) =>
        Math.sqrt(rgb.reduce((sum, n, i) => sum + (n - ink[i]!) ** 2, 0));
      const painted = new Set<string>();
      for (const probe of probes) {
        for (const point of probe.points) {
          for (const dx of [-1, 0, 1]) {
            for (const dy of [-1, 0, 1]) {
              const x = Math.round(point.x + dx);
              const y = Math.round(point.y + dy);
              if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
              if (distance(image.rgb(x, y)) < 190) painted.add(probe.edge);
            }
          }
        }
      }
      assert.equal(painted.size, snap.edges, `${label}: every edge is visible in pixels`);
    };

    const routeMetrics = async () =>
      JSON.parse(
        String(
          await evaluate(`JSON.stringify((()=>{
            const edges=[...document.querySelectorAll('.react-flow__edge')];
            const nodes=[...document.querySelectorAll('.react-flow__node')].map(n=>({id:n.dataset.id,r:n.getBoundingClientRect()}));
            const labels=[...document.querySelectorAll('.react-flow__edge-text')];
            let totalLength=0, through=0, throughEdges=0;
            let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
            for(const g of edges){
              const p=g.querySelector('.react-flow__edge-path'); const L=p.getTotalLength(); const m=p.getScreenCTM(); const scale=m.a;
              totalLength += L*scale;
              let edgeThrough=0;
              for(let i=2;i<48;i++){
                const q=p.getPointAtLength(L*i/50), s=new DOMPoint(q.x,q.y).matrixTransform(m);
                minX=Math.min(minX,s.x);minY=Math.min(minY,s.y);maxX=Math.max(maxX,s.x);maxY=Math.max(maxY,s.y);
                if(nodes.some(n=>s.x>n.r.left+2&&s.x<n.r.right-2&&s.y>n.r.top+2&&s.y<n.r.bottom-2)) edgeThrough++;
              }
              if(edgeThrough) throughEdges++;
              through+=edgeThrough;
            }
            return {
              edges:edges.length,
              totalLength:Math.round(totalLength),
              bbox:{width:Math.round(maxX-minX),height:Math.round(maxY-minY),area:Math.round((maxX-minX)*(maxY-minY))},
              throughPoints:through,
              throughEdges,
              labels:labels.length,
              labelCollisions:labels.flatMap((n,i)=>{const r=n.getBoundingClientRect();return labels.slice(i+1).filter(m=>{const s=m.getBoundingClientRect();return !(r.right<=s.left||r.left>=s.right||r.bottom<=s.top||r.top>=s.bottom);}).length;}),
              labelNodeOverlaps:labels.flatMap(n=>{const r=n.getBoundingClientRect();return nodes.filter(node=>!(r.right<=node.r.left||r.left>=node.r.right||r.bottom<=node.r.top||r.top>=node.r.bottom)).length;}),
            };
          })())`),
        ),
      );

    const routingAudit = async () =>
      JSON.parse(
        String(
          await evaluate(`JSON.stringify((()=>{
            const rectOf=(element)=>{const box=element.getBoundingClientRect();return {left:box.left,top:box.top,right:box.right,bottom:box.bottom,width:box.width,height:box.height,cx:box.x+box.width/2,cy:box.y+box.height/2};};
            const viewportScale=Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('.react-flow__viewport').style.transform)?.[1]??1);
            const intersects=(left,right)=>Boolean(left&&right)&&!(left.right<=right.left||left.left>=right.right||left.bottom<=right.top||left.top>=right.bottom);
            const contains=(outer,inner)=>Boolean(outer&&inner)&&inner.left>=outer.left-1&&inner.top>=outer.top-1&&inner.right<=outer.right+1&&inner.bottom<=outer.bottom+1;
            const nodes=[...document.querySelectorAll('.react-flow__node')].map((node)=>({id:node.dataset.id,box:rectOf(node)}));
            const containers=nodes.map((outer)=>nodes.some((inner)=>inner!==outer&&contains(outer.box,inner.box)));
            const handles=[...document.querySelectorAll('.react-flow__handle')].map((handle)=>({id:handle.dataset.handleKey,role:handle.dataset.handleRole,side:handle.dataset.handleSide,node:handle.closest('.react-flow__node')?.dataset.id,box:rectOf(handle)}));
            const distanceToRect=(box,x,y)=>Math.max(0,box.left-x,x-box.right,box.top-y,y-box.bottom);
            const nearest=(x,y,role)=>handles.filter((handle)=>handle.role===role).map((handle)=>({...handle,d:distanceToRect(handle.box,x,y)})).sort((left,right)=>left.d-right.d)[0];
            const edges=[...document.querySelectorAll('.react-flow__edge')].map((group)=>{
              const path=group.querySelector('.react-flow__edge-path');
              const content=group.querySelector('.flow-edge-content');
              const matrix=path.getScreenCTM();
              const length=path.getTotalLength();
              const samples=[];
              for(let index=0;index<=96;index++){
                const point=path.getPointAtLength(length*index/96);
                const screen=new DOMPoint(point.x,point.y).matrixTransform(matrix);
                samples.push({x:screen.x,y:screen.y});
              }
              const source=handles.find((handle)=>handle.id===content?.dataset.sourceHandle)??nearest(samples[0].x,samples[0].y,'source');
              const target=handles.find((handle)=>handle.id===content?.dataset.targetHandle)??nearest(samples.at(-1).x,samples.at(-1).y,'target');
              const sourceNode=nodes.find((node)=>node.id===source?.node);
              const targetNode=nodes.find((node)=>node.id===target?.node);
              const frames=nodes.filter((node)=>node.id!==source?.node&&node.id!==target?.node&&((sourceNode&&contains(node.box,sourceNode.box))||(targetNode&&contains(node.box,targetNode.box))));
              const excluded=new Set([source?.node,target?.node,...frames.map((node)=>node.id)]);
              const collisionNodes=nodes.filter((node)=>!excluded.has(node.id)&&samples.some((sample)=>sample.x>node.box.left+2&&sample.x<node.box.right-2&&sample.y>node.box.top+2&&sample.y<node.box.bottom-2)).map((node)=>node.id);
              const endpointNodes=[sourceNode,targetNode].filter(Boolean);
              const endpointAncestors=endpointNodes.filter((node)=>endpointNodes.some((other)=>other!==node&&contains(node.box,other.box)));
              const checkedEndpoints=endpointNodes.filter((node)=>!endpointAncestors.includes(node));
              const endpointSamples=samples.slice(1,-1).map((sample)=>{
                const depths=checkedEndpoints.map((node)=>{const inset=Math.min(sample.x-node.box.left,node.box.right-sample.x,sample.y-node.box.top,node.box.bottom-sample.y);return inset>2?inset:0;});
                return Math.max(0,...depths);
              });
              const endpointIntrusions=endpointSamples.filter((depth)=>depth>0).length;
              const endpointIntrusionMaxDepth=Math.max(0,...endpointSamples);
              const label=group.querySelector('.react-flow__edge-text');
              const labelBox=label?rectOf(label):null;
              const labelDistance=labelBox?Math.min(...samples.map((sample)=>Math.hypot(sample.x-labelBox.cx,sample.y-labelBox.cy))):null;
              const labelOverlaps=labelBox?nodes.filter((node)=>intersects(labelBox,node.box)).map((node)=>({id:node.id,container:containers[nodes.indexOf(node)]})):[];
              return {
                id:group.dataset.id,
                text:label?.textContent??'',
                sourceSide:source?.side??null,
                targetSide:target?.side??null,
                sourceHandle:source?.id??null,
                targetHandle:target?.id??null,
                sourceNode:source?.node??null,
                targetNode:target?.node??null,
                sourceDistance:source?.d??null,
                targetDistance:target?.d??null,
                path:path.getAttribute('d')??'',
                collisionNodes,
                endpointIntrusions,
                endpointIntrusionMaxDepth,
                endpointAncestors:endpointAncestors.map((node)=>node.id),
                labelBox,
                labelDistance,
                labelOverlaps,
              };
            });
            const labelCollisions=[];
            edges.forEach((left,index)=>edges.slice(index+1).forEach((right,offset)=>{
              if(intersects(left.labelBox,right.labelBox)) labelCollisions.push([left.id,right.id]);
            }));
            const sideViolations=[];
            for(const edge of edges){
              const source=nodes.find((node)=>node.id===edge.sourceNode);
              const target=nodes.find((node)=>node.id===edge.targetNode);
              if(!source||!target) continue;
              const overlapX=Math.min(source.box.right,target.box.right)-Math.max(source.box.left,target.box.left);
              const overlapY=Math.min(source.box.bottom,target.box.bottom)-Math.max(source.box.top,target.box.top);
              const sameColumn=overlapX>Math.min(source.box.width,target.box.width)*0.25;
              const sameRow=overlapY>Math.min(source.box.height,target.box.height)*0.25;
              const dx=target.box.cx-source.box.cx;
              const dy=target.box.cy-source.box.cy;
              const vertical=sameColumn&&Math.abs(dy)>Math.max(18*viewportScale,Math.min(source.box.height,target.box.height)*0.35)&&(!sameRow||Math.abs(dy)>=Math.abs(dx)*0.8);
              if(vertical){
                const expected=['top','bottom'];
                if(!expected.includes(edge.sourceSide)||!expected.includes(edge.targetSide)) sideViolations.push({id:edge.id,kind:'vertical',actual:[edge.sourceSide,edge.targetSide],expected});
              }else{
                const expected=['left','right'];
                if(!expected.includes(edge.sourceSide)||!expected.includes(edge.targetSide)) sideViolations.push({id:edge.id,kind:'horizontal',actual:[edge.sourceSide,edge.targetSide],expected});
              }
            }
            return {
              nodes:nodes.length,
              containers:nodes.filter((node,index)=>containers[index]).map((node)=>node.id),
              edges:edges.length,
              edgeCollisionCount:edges.filter((edge)=>edge.collisionNodes.length).length,
              edgeCollisions:edges.filter((edge)=>edge.collisionNodes.length).map((edge)=>({id:edge.id,text:edge.text,nodes:edge.collisionNodes})),
              endpointIntrusionCount:edges.filter((edge)=>edge.endpointIntrusions>0).length,
              endpointIntrusions:edges.filter((edge)=>edge.endpointIntrusions>0).map((edge)=>({id:edge.id,text:edge.text,count:edge.endpointIntrusions})),
              endpointIntrusionMaxDepth:Math.max(0,...edges.map((edge)=>edge.endpointIntrusionMaxDepth)),
              labelChildOverlaps:edges.flatMap((edge)=>edge.labelOverlaps.filter((overlap)=>!overlap.container).map((overlap)=>({edge:edge.id,text:edge.text,node:overlap.id}))),
              labelFrameOverlaps:edges.flatMap((edge)=>edge.labelOverlaps.filter((overlap)=>overlap.container).map((overlap)=>({edge:edge.id,text:edge.text,node:overlap.id}))),
              labelCollisions,
              sideViolations,
              verticalEdges:edges.filter((edge)=>['top','bottom'].includes(edge.sourceSide)).length,
              horizontalEdges:edges.filter((edge)=>['left','right'].includes(edge.sourceSide)).length,
              maxLabelDistance:Math.max(...edges.filter((edge)=>edge.labelDistance!=null).map((edge)=>edge.labelDistance)),
              edgeDetails:edges,
            };
          })())`),
        ),
      );

    const assertTargetedRoutes = (audit: any, phase: string, ids: string[]) => {
      const collected: any[] = [];
      for (const id of ids) {
        const edge = audit.edgeDetails.find((item: any) => item.id === id);
        assert.ok(edge, `${phase}: ${id} is rendered`);
        assert.deepEqual(
          edge.collisionNodes,
          [],
          `${phase}: ${id} does not cross unrelated modules`,
        );
        assert.equal(
          edge.endpointIntrusions,
          0,
          `${phase}: ${id} leaves its own endpoint nodes`,
        );
        assert.ok(
          !audit.sideViolations.some(
            (violation: any) => violation.id === id,
          ),
          `${phase}: ${id} keeps its vertical handle pair`,
        );
        collected.push({
          id: edge.id,
          sourceNode: edge.sourceNode,
          sourceHandle: edge.sourceHandle,
          targetNode: edge.targetNode,
          targetHandle: edge.targetHandle,
          sourceSide: edge.sourceSide,
          targetSide: edge.targetSide,
          path: edge.path,
          collisionNodes: edge.collisionNodes,
          endpointIntrusions: edge.endpointIntrusions,
          endpointIntrusionMaxDepth: edge.endpointIntrusionMaxDepth,
          endpointAncestors: edge.endpointAncestors,
          labelText: edge.text,
          labelBox: edge.labelBox,
        });
      }
      return collected;
    };

    await navigate(baseUrl);
    const initial = await snapshot();
    assert.equal(initial.status, "ready");
    assert.equal(initial.nodes, 4, "initial module count");
    assertAttachments(initial, "labels-present");
    assert.equal(initial.labels, initial.edges, "names present: every edge has a label");
    assert.equal(initial.labelBackgrounds, initial.edges, "labels use official backgrounds");
    assert.ok(initial.labelTexts.every((text) => text.trim().length > 0));
    assert.equal(
      initial.labelCollisions.reduce((sum, count) => sum + count, 0),
      0,
      "labels do not collide",
    );
    assert.deepEqual(initial.labelNodeOverlaps, [], "labels do not cover modules");
    assert.equal(initial.labelHandleHits, 0, "labels do not cover handles");
    assert.equal(initial.edgeVariant, "bezier", "default routing uses a curve");
    const initialAudit = await routingAudit();
    assert.equal(
      initialAudit.edgeCollisionCount,
      0,
      `initial curved edges avoid unrelated nodes: ${JSON.stringify(initialAudit.edgeCollisions)}`,
    );
    assert.equal(
      initialAudit.endpointIntrusionCount,
      0,
      `initial curves leave their own nodes after the Handle: ${JSON.stringify(
        initialAudit.endpointIntrusions,
      )}`,
    );
    assert.deepEqual(
      initialAudit.labelChildOverlaps,
      [],
      "initial labels stay off child content",
    );
    assert.deepEqual(
      initialAudit.sideViolations,
      [],
      "handles follow initial edge geometry",
    );
    assert.deepEqual(initialAudit.labelCollisions, [], "curved labels do not collide");
    assert.ok(
      initialAudit.maxLabelDistance <= 110,
      `initial labels stay near their edges (${initialAudit.maxLabelDistance})`,
    );
    assert.ok(
      initialAudit.edgeDetails.every(
        (edge: any) => edge.path.includes("C") || edge.path.includes("Q"),
      ),
      "default edges are curves",
    );
    results.initialRouting = {
      edgeCollisionCount: initialAudit.edgeCollisionCount,
      endpointIntrusionCount: initialAudit.endpointIntrusionCount,
      labelChildOverlaps: initialAudit.labelChildOverlaps.length,
      sideViolations: initialAudit.sideViolations.length,
      maxLabelDistance: initialAudit.maxLabelDistance,
      verticalEdges: initialAudit.verticalEdges,
      horizontalEdges: initialAudit.horizontalEdges,
    };
    await assertPainted(initial, "01-labels-present", "labels-present");
    results.labelsPresent = initial;

    await clickElement("#toggle-labels");
    await wait(`document.querySelectorAll('.react-flow__edge-text').length === 0`);
    const hidden = await snapshot();
    assert.equal(hidden.labelsShown, "hidden");
    assert.equal(hidden.edges, initial.edges, "hidden names keep every edge");
    assert.equal(hidden.labels, 0, "hidden names render no label");
    assertAttachments(hidden, "labels-hidden");
    await assertPainted(hidden, "02-labels-hidden", "labels-hidden");
    results.labelsHidden = hidden;

    await clickElement("#toggle-labels");
    await wait(`document.querySelectorAll('.react-flow__edge-text').length === ${initial.edges}`);
    assert.equal((await snapshot()).labels, initial.edges, "labels can be shown again");

    await navigate(`${baseUrl}/?labels=empty`);
    const emptyLabels = await snapshot();
    assert.equal(emptyLabels.labelsShown, "hidden");
    assert.equal(emptyLabels.edges, initial.edges, "empty label mode keeps every edge");
    assert.equal(emptyLabels.labels, 0, "empty label mode renders no label");
    assertAttachments(emptyLabels, "labels-empty");
    await assertPainted(emptyLabels, "03-labels-empty", "labels-empty");
    results.labelsEmpty = emptyLabels;

    const blankModel = JSON.parse(originalModel.toString()) as {
      data: { name: string; components?: unknown[] }[];
    };
    const blank = (items: typeof blankModel.data) => {
      for (const item of items) {
        item.name = "";
        if (item.components) blank(item.components as typeof blankModel.data);
      }
    };
    blank(blankModel.data);
    await writeFile(modelPath, JSON.stringify(blankModel));
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    const emptyNames = await snapshot();
    assert.equal(emptyNames.edges, initial.edges, "empty authored names keep every edge");
    assert.equal(emptyNames.labels, 0, "empty authored names render no label");
    assertAttachments(emptyNames, "empty-authored-names");
    await assertPainted(emptyNames, "04-empty-authored-names", "empty-authored-names");
    results.emptyAuthoredNames = emptyNames;
    await writeFile(modelPath, originalModel);
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));
    if (
      (await evaluate(
        `document.querySelector('.react-flow-canvas')?.dataset.labels`,
      )) === "hidden"
    ) {
      await clickElement("#toggle-labels");
      await wait(
        `document.querySelector('.react-flow-canvas')?.dataset.labels === 'shown'`,
      );
    }

    const variants = {} as Record<string, any>;
    for (const variant of ["straight", "bezier", "smoothstep"] as const) {
      await evaluate(`(()=>{
        const select=document.querySelector('#edge-variant');
        select.value=${JSON.stringify(variant)};
        select.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await wait(`document.querySelector('.react-flow-canvas')?.dataset.edgeVariant === ${JSON.stringify(variant)}`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      const metrics = await routeMetrics();
      const snap = await snapshot();
      assertAttachments(snap, `variant-${variant}`);
      variants[variant] = { ...metrics, labels: snap.labels };
      await screenshot(`05-variant-${variant}`);
    }
    assert.equal(variants.straight.edges, initial.edges);
    assert.equal(variants.bezier.edges, initial.edges);
    assert.equal(variants.smoothstep.edges, initial.edges);
    results.variants = variants;

    await evaluate(`(()=>{
      const select=document.querySelector('#edge-variant');
      select.value='bezier';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await wait(`document.querySelector('.react-flow-canvas')?.dataset.edgeVariant === 'bezier'`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));

    await evaluate(`(()=>{
      window.__edgeLongTasks=[];
      if(window.__edgeLongTaskObserver) return;
      window.__edgeLongTaskObserver=new PerformanceObserver(list=>{
        for(const entry of list.getEntries()) window.__edgeLongTasks.push(entry.duration);
      });
      window.__edgeLongTaskObserver.observe({type:'longtask',buffered:false});
    })()`);
    const dragModule = async (
      moduleId: string,
      phase: string,
      dragDelta = { x: -36, y: -18 },
    ) => {
      const beforeModules = await moduleGeometry();
      const subtree = subtreeIds(beforeModules, moduleId);
      const beforeOffsets = JSON.parse(
        String(
          await evaluate(
            `sessionStorage.getItem('system-model-viewer:node-offsets:v1') ?? '{}'`,
          ),
        ),
      ) as Record<string, { x: number; y: number }>;
      const point = await evaluate(`(()=>{
        const node=document.querySelector('.react-flow__node[data-id="module:${moduleId}"]');
        const r=node.getBoundingClientRect();
        const candidates=[
          [r.left+Math.min(18,r.width/3),r.top+Math.min(18,r.height/3)],
          [r.left+Math.min(32,r.width/4),r.top+r.height-18],
          [r.right-Math.min(32,r.width/4),r.top+r.height-18],
          [r.left+r.width/2,r.top+r.height/2],
          [r.left+Math.min(32,r.width/4),r.top+r.height/2],
          [r.left+r.width/2,r.top+r.height-12],
        ];
        for(const [x,y] of candidates){
          const target=document.elementFromPoint(x,y);
          if(target?.closest('.react-flow__node')?.dataset.id===node.dataset.id){
            return {x,y,hit:node.dataset.id,transform:node.style.transform,box:r.toJSON()};
          }
        }
        const x=r.left+r.width/2,y=r.top+r.height/2;
        return {x,y,hit:document.elementFromPoint(x,y)?.closest('.react-flow__node')?.dataset.id??null,transform:node.style.transform,box:r.toJSON()};
      })()`);
      assert.equal(
        point.hit,
        `module:${moduleId}`,
        `${moduleId}: drag point starts on the intended module`,
      );
      const viewport = await evaluate(`document.querySelector('.react-flow__viewport').style.transform`);
      const before = await snapshot();
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mousePressed",
        button: "left",
        clickCount: 1,
        x: point.x,
        y: point.y,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 80));
      for (let step = 1; step <= 4; step++) {
        await cdp!.call("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          buttons: 1,
          x: point.x + (dragDelta.x * step) / 4,
          y: point.y + (dragDelta.y * step) / 4,
        });
        await new Promise((resolveWait) => setTimeout(resolveWait, 30));
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 150));
      const during = await evaluate(`(()=>({
        highlighted:document.querySelectorAll('.react-flow__edge.highlighted').length,
        highlightedIds:[...document.querySelectorAll('.react-flow__edge.highlighted')].map((edge)=>edge.dataset.id),
        dimmed:document.querySelectorAll('.react-flow__edge.dimmed').length,
        dimmedIds:[...document.querySelectorAll('.react-flow__edge.dimmed')].map((edge)=>edge.dataset.id),
        total:document.querySelectorAll('.react-flow__edge').length,
      }))()`);
      const duringModules = await moduleGeometry();
      const duringSnap = await snapshot();
      const duringAudit = await routingAudit();
      await screenshot(`06-${phase}-drag-${moduleId}`);
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        button: "left",
        clickCount: 1,
        x: point.x + dragDelta.x,
        y: point.y + dragDelta.y,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 400));
      const after = await evaluate(`(()=>{
        const node=document.querySelector('.react-flow__node[data-id="module:${moduleId}"]');
        return {transform:node.style.transform,box:node.getBoundingClientRect().toJSON(),
          highlighted:document.querySelectorAll('.react-flow__edge.highlighted').length,
          dimmed:document.querySelectorAll('.react-flow__edge.dimmed').length};
      })()`);
      const afterModules = await moduleGeometry();
      const afterSnap = await snapshot();
      const afterAudit = await routingAudit();
      const afterOffsets = JSON.parse(
        String(
          await evaluate(
            `sessionStorage.getItem('system-model-viewer:node-offsets:v1') ?? '{}'`,
          ),
        ),
      ) as Record<string, { x: number; y: number }>;
      assert.equal(
        await evaluate(`document.querySelector('.react-flow__viewport').style.transform`),
        viewport,
        `${moduleId}: dragging does not pan the viewport`,
      );
      assert.notEqual(after.transform, point.transform, `${moduleId}: module moves`);
      assert.ok(Math.abs(after.box.x - point.box.x) > 10, `${moduleId}: screen position changes`);
      assert.ok(
        after.box.right > afterSnap.canvas!.left &&
          after.box.left < afterSnap.canvas!.right &&
          after.box.bottom > afterSnap.canvas!.top &&
          after.box.top < afterSnap.canvas!.bottom,
        `${moduleId}: dragged node stays inside the current view`,
      );
      assert.ok(during.highlighted > 0, `${moduleId}: associated edges highlight`);
      assert.equal(
        during.highlighted + during.dimmed,
        during.total,
        `${moduleId}: unrelated edges dim`,
      );
      assert.equal(after.highlighted, 0, `${moduleId}: highlight clears after drop`);
      assert.equal(after.dimmed, 0, `${moduleId}: dim clears after drop`);
      const beforeById = new Map(beforeModules.map((node) => [node.id, node]));
      const duringById = new Map(duringModules.map((node) => [node.id, node]));
      const afterById = new Map(afterModules.map((node) => [node.id, node]));
      const parentBefore = beforeById.get(moduleId)!;
      const parentAfter = afterById.get(moduleId)!;
      const screenDelta = {
        x: parentAfter.screen.left - parentBefore.screen.left,
        y: parentAfter.screen.top - parentBefore.screen.top,
      };
      const flowDelta = {
        x: parentAfter.flow.x - parentBefore.flow.x,
        y: parentAfter.flow.y - parentBefore.flow.y,
      };
      const relativeParent = beforeById.get(parentBefore.parentId);
      let relativePosition:
        | {
            parentId: string;
            before: { x: number; y: number };
            after: { x: number; y: number };
          }
        | undefined;
      assert.ok(subtree.size > 0, `${moduleId}: subtree is discoverable`);
      for (const id of subtree) {
        const beforeNode = beforeById.get(id)!;
        const duringNode = duringById.get(id)!;
        const afterNode = afterById.get(id)!;
        assertNear(
          duringNode.screen.left - beforeNode.screen.left,
          screenDelta.x,
          0.75,
          `${moduleId}/${id}: live screen dx`,
        );
        assertNear(
          duringNode.screen.top - beforeNode.screen.top,
          screenDelta.y,
          0.75,
          `${moduleId}/${id}: live screen dy`,
        );
        assertNear(
          duringNode.flow.x - beforeNode.flow.x,
          flowDelta.x,
          0.01,
          `${moduleId}/${id}: live flow dx`,
        );
        assertNear(
          duringNode.flow.y - beforeNode.flow.y,
          flowDelta.y,
          0.01,
          `${moduleId}/${id}: live flow dy`,
        );
        assertNear(
          afterNode.screen.left,
          duringNode.screen.left,
          0.75,
          `${moduleId}/${id}: release keeps screen x`,
        );
        assertNear(
          afterNode.screen.top,
          duringNode.screen.top,
          0.75,
          `${moduleId}/${id}: release keeps screen y`,
        );
        assertNear(
          afterNode.flow.x,
          duringNode.flow.x,
          0.01,
          `${moduleId}/${id}: release keeps flow x`,
        );
        assertNear(
          afterNode.flow.y,
          duringNode.flow.y,
          0.01,
          `${moduleId}/${id}: release keeps flow y`,
        );
        const previousOffset = beforeOffsets[`module:${id}`] ?? { x: 0, y: 0 };
        const nextOffset = afterOffsets[`module:${id}`] ?? { x: 0, y: 0 };
        if (id === moduleId) {
          assert.ok(
            afterOffsets[`module:${id}`],
            `${moduleId}/${id}: dragged offset is persisted`,
          );
        }
        const expectedOffset =
          id === moduleId
            ? {
                x: previousOffset.x + flowDelta.x,
                y: previousOffset.y + flowDelta.y,
              }
            : previousOffset;
        assertNear(
          nextOffset.x,
          expectedOffset.x,
          0.01,
          `${moduleId}/${id}: persisted local offset x`,
        );
        assertNear(
          nextOffset.y,
          expectedOffset.y,
          0.01,
          `${moduleId}/${id}: persisted local offset y`,
        );
      }
      if (relativeParent) {
        const afterParent = afterById.get(relativeParent.id)!;
        const before = {
          x: parentBefore.flow.x - relativeParent.flow.x,
          y: parentBefore.flow.y - relativeParent.flow.y,
        };
        const afterRelative = {
          x: parentAfter.flow.x - afterParent.flow.x,
          y: parentAfter.flow.y - afterParent.flow.y,
        };
        assertNear(
          afterRelative.x,
          before.x + flowDelta.x,
          0.01,
          `${moduleId}: relative position persists on x`,
        );
        assertNear(
          afterRelative.y,
          before.y + flowDelta.y,
          0.01,
          `${moduleId}: relative position persists on y`,
        );
        relativePosition = {
          parentId: relativeParent.id,
          before,
          after: afterRelative,
        };
      }
      for (const node of beforeModules.filter((item) => !subtree.has(item.id))) {
        const afterNode = afterById.get(node.id)!;
        assertNear(
          afterNode.screen.left,
          node.screen.left,
          0.75,
          `${moduleId}/${node.id}: unrelated screen x stays fixed`,
        );
        assertNear(
          afterNode.screen.top,
          node.screen.top,
          0.75,
          `${moduleId}/${node.id}: unrelated screen y stays fixed`,
        );
        assertNear(
          afterNode.flow.x,
          node.flow.x,
          0.01,
          `${moduleId}/${node.id}: unrelated flow x stays fixed`,
        );
        assertNear(
          afterNode.flow.y,
          node.flow.y,
          0.01,
          `${moduleId}/${node.id}: unrelated flow y stays fixed`,
        );
      }
      assertAttachments(afterSnap, `${moduleId}-dragged`);
      assertAttachments(duringSnap, `${moduleId}-dragging`);
      assert.equal(
        afterAudit.edgeCollisionCount,
        0,
        `${phase}: ${moduleId}: curved edges still avoid nodes after drag: ${JSON.stringify(
          afterAudit.edgeCollisions,
        )}`,
      );
      assert.equal(
        afterAudit.endpointIntrusionCount,
        0,
        `${phase}: ${moduleId}: curves leave endpoint nodes after drag: ${JSON.stringify(
          afterAudit.endpointIntrusions,
        )}`,
      );
      assert.equal(
        duringAudit.edgeCollisionCount,
        0,
        `${phase}: ${moduleId}: live curved edges avoid nodes: ${JSON.stringify(
          duringAudit.edgeCollisions,
        )}`,
      );
      assert.equal(
        duringAudit.endpointIntrusionCount,
        0,
        `${phase}: ${moduleId}: live curves leave endpoint nodes: ${JSON.stringify(
          duringAudit.endpointIntrusions,
        )}`,
      );
      assert.deepEqual(
        afterAudit.sideViolations,
        [],
        `${moduleId}: handles follow edge geometry after drag`,
      );
      assert.deepEqual(
        duringAudit.sideViolations,
        [],
        `${moduleId}: handles follow edge geometry during drag`,
      );
      const highlighted = new Set<string>(during.highlightedIds);
      const prefixedSubtree = new Set(
        [...subtree].map((id) => `module:${id}`),
      );
      const beforeEdges = new Map(
        before.attachments.map((edge) => [edge.id, edge]),
      );
      const duringEdges = new Map(
        duringSnap.attachments.map((edge) => [edge.id, edge]),
      );
      const nodeDisplacements = [...subtree].map((id) => {
        const beforeNode = beforeById.get(id)!;
        const duringNode = duringById.get(id)!;
        const afterNode = afterById.get(id)!;
        return {
          id,
          parentId: beforeNode.parentId,
          beforeFlow: beforeNode.flow,
          liveFlow: duringNode.flow,
          afterFlow: afterNode.flow,
          liveFlowDelta: {
            x: duringNode.flow.x - beforeNode.flow.x,
            y: duringNode.flow.y - beforeNode.flow.y,
          },
          releaseFlowDrift: {
            x: afterNode.flow.x - duringNode.flow.x,
            y: afterNode.flow.y - duringNode.flow.y,
          },
          beforeScreen: beforeNode.screen,
          liveScreen: duringNode.screen,
          afterScreen: afterNode.screen,
          liveScreenDelta: {
            x: duringNode.screen.left - beforeNode.screen.left,
            y: duringNode.screen.top - beforeNode.screen.top,
          },
          releaseScreenDrift: {
            x: afterNode.screen.left - duringNode.screen.left,
            y: afterNode.screen.top - duringNode.screen.top,
          },
        };
      });
      const incidentEdges = afterSnap.attachments.filter(
        (edge) =>
          prefixedSubtree.has(edge.sourceNode ?? "") ||
          prefixedSubtree.has(edge.targetNode ?? ""),
      );
      assert.ok(incidentEdges.length > 0, `${moduleId}: incident edges exist`);
      for (const edge of incidentEdges) {
        assert.ok(
          highlighted.has(edge.id),
          `${moduleId}/${edge.id}: incident edge highlights during drag`,
        );
        const beforeEdge = beforeEdges.get(edge.id)!;
        const duringEdge = duringEdges.get(edge.id)!;
        assert.equal(
          afterSnap.attachments.length,
          before.attachments.length,
          `${moduleId}: drag keeps every edge`,
        );
        const moved = (side: "source" | "target") => {
          const beforeHandle = beforeEdge[side].id;
          const afterHandle = edge[side].id;
          if (beforeHandle !== afterHandle) return;
          if (prefixedSubtree.has(edge[`${side}Node`] ?? "")) {
            assertNear(
              edge[side === "source" ? "start" : "end"].x -
                beforeEdge[side === "source" ? "start" : "end"].x,
              screenDelta.x,
              1.5,
              `${moduleId}/${edge.id}: ${side} endpoint follows dx`,
            );
            assertNear(
              edge[side === "source" ? "start" : "end"].y -
                beforeEdge[side === "source" ? "start" : "end"].y,
              screenDelta.y,
              1.5,
              `${moduleId}/${edge.id}: ${side} endpoint follows dy`,
            );
          } else {
            assertNear(
              edge[side === "source" ? "start" : "end"].x,
              beforeEdge[side === "source" ? "start" : "end"].x,
              1.5,
              `${moduleId}/${edge.id}: outside ${side} endpoint stays fixed`,
            );
            assertNear(
              edge[side === "source" ? "start" : "end"].y,
              beforeEdge[side === "source" ? "start" : "end"].y,
              1.5,
              `${moduleId}/${edge.id}: outside ${side} endpoint stays fixed`,
            );
          }
          assertNear(
            duringEdge[side === "source" ? "start" : "end"].x,
            edge[side === "source" ? "start" : "end"].x,
            1,
            `${moduleId}/${edge.id}: release keeps ${side} endpoint x`,
          );
          assertNear(
            duringEdge[side === "source" ? "start" : "end"].y,
            edge[side === "source" ? "start" : "end"].y,
            1,
            `${moduleId}/${edge.id}: release keeps ${side} endpoint y`,
          );
        };
        moved("source");
        moved("target");
        if (beforeEdge.labelRect && edge.labelRect) {
          assertNear(
            duringEdge.labelRect!.x,
            edge.labelRect.x,
            10,
            `${moduleId}/${edge.id}: release keeps label x`,
          );
          assertNear(
            duringEdge.labelRect!.y,
            edge.labelRect.y,
            10,
            `${moduleId}/${edge.id}: release keeps label y`,
          );
        }
      }
      assert.ok(
        incidentEdges.some((edge) => {
          const previous = beforeEdges.get(edge.id);
          return (
            previous &&
            Math.hypot(
              edge.start.x - previous.start.x,
              edge.start.y - previous.start.y,
            ) +
              Math.hypot(
                edge.end.x - previous.end.x,
                edge.end.y - previous.end.y,
              ) >
              4
          );
        }),
        `${moduleId}: incident edge endpoints follow the moved node`,
      );
      assert.ok(
        incidentEdges.some((edge) => {
          const previous = beforeEdges.get(edge.id);
          return (
            previous?.labelRect &&
            edge.labelRect &&
            Math.hypot(
              edge.labelRect.x - previous.labelRect.x,
              edge.labelRect.y - previous.labelRect.y,
            ) > 2
          );
        }),
        `${moduleId}: incident edge labels follow the moved path`,
      );
      const incidentEdgeAudit = incidentEdges.map((edge) => {
        const beforeEdge = beforeEdges.get(edge.id)!;
        const duringEdge = duringEdges.get(edge.id)!;
        return {
          id: edge.id,
          dataId: edge.dataId,
          segmentKind: edge.segmentKind,
          highlighted: highlighted.has(edge.id),
          sourceNode: edge.sourceNode,
          sourceHandle: edge.sourceHandle,
          targetNode: edge.targetNode,
          targetHandle: edge.targetHandle,
          sourceTargetStable:
            beforeEdge.sourceNode === edge.sourceNode &&
            beforeEdge.sourceHandle === edge.sourceHandle &&
            beforeEdge.targetNode === edge.targetNode &&
            beforeEdge.targetHandle === edge.targetHandle,
          before: {
            start: beforeEdge.start,
            end: beforeEdge.end,
            labelRect: beforeEdge.labelRect,
          },
          live: {
            start: duringEdge.start,
            end: duringEdge.end,
            labelRect: duringEdge.labelRect,
          },
          after: {
            start: edge.start,
            end: edge.end,
            labelRect: edge.labelRect,
          },
          endpointDelta: {
            source: {
              x: edge.start.x - beforeEdge.start.x,
              y: edge.start.y - beforeEdge.start.y,
            },
            target: {
              x: edge.end.x - beforeEdge.end.x,
              y: edge.end.y - beforeEdge.end.y,
            },
          },
          labelDelta:
            beforeEdge.labelRect && edge.labelRect
              ? {
                  x: edge.labelRect.x - beforeEdge.labelRect.x,
                  y: edge.labelRect.y - beforeEdge.labelRect.y,
                }
              : null,
          releaseDrift: {
            source: Math.hypot(
              edge.start.x - duringEdge.start.x,
              edge.start.y - duringEdge.start.y,
            ),
            target: Math.hypot(
              edge.end.x - duringEdge.end.x,
              edge.end.y - duringEdge.end.y,
            ),
            label:
              edge.labelRect && duringEdge.labelRect
                ? Math.hypot(
                    edge.labelRect.x - duringEdge.labelRect.x,
                    edge.labelRect.y - duringEdge.labelRect.y,
                  )
                : null,
          },
          handleError: Math.max(edge.source.d, edge.target.d),
        };
      });
      return {
        moduleId,
        phase,
        subtree: [...subtree],
        screenDelta,
        flowDelta,
        descendantCount: subtree.size - 1,
        relativePosition,
        modules: afterModules.map((node) => ({
          id: node.id,
          parentId: node.parentId,
          flow: node.flow,
          screen: {
            left: node.screen.left,
            top: node.screen.top,
            width:
              (node.screen as { width: number }).width,
            height:
              (node.screen as { height: number }).height,
          },
        })),
        incidentEdges: incidentEdges.map((edge) => ({
          id: edge.id,
          dataId: edge.dataId,
          segmentKind: edge.segmentKind,
          sourceNode: edge.sourceNode,
          sourceHandle: edge.sourceHandle,
          targetNode: edge.targetNode,
          targetHandle: edge.targetHandle,
          start: edge.start,
          end: edge.end,
          labelRect: edge.labelRect,
        })),
        descendantDisplacements: nodeDisplacements,
        incidentEdgeAudit,
        highlighted: during.highlighted,
        highlightedEdgeIds: [...during.highlightedIds].sort(),
        dimmed: during.dimmed,
        dimmedEdgeIds: [...during.dimmedIds].sort(),
        total: during.total,
        delta: {
          x: after.box.x - point.box.x,
          y: after.box.y - point.box.y,
        },
        maxAttachmentDistance: Math.max(
          ...afterSnap.attachments.map((edge) =>
            Math.max(edge.source.d, edge.target.d),
          ),
        ),
        edgeCollisionCount: afterAudit.edgeCollisionCount,
        sideViolations: afterAudit.sideViolations.length,
        duringEdgeCollisionCount: duringAudit.edgeCollisionCount,
        duringEndpointIntrusionCount: duringAudit.endpointIntrusionCount,
        duringSideViolations: duringAudit.sideViolations.length,
      };
    };
    results.moduleDrag = await dragModule("parse-model", "desktop");

    const refineRuns: any[] = [];
    for (let run = 1; run <= 3; run++) {
      await clickElement("#overview");
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      await evaluate(`document.querySelector('.react-flow__node[data-id="module:parse-model"] .module-hit').click()`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 80));
      const refine = await evaluate(`(async()=>{
        const start=performance.now();
        document.querySelector('#refine').click();
        while(document.querySelectorAll('.react-flow__node').length < 8){
          await new Promise(r=>requestAnimationFrame(r));
        }
        await new Promise(r=>requestAnimationFrame(r));
        return {actionMs:performance.now()-start};
      })()`);
      await wait(`document.querySelectorAll('.react-flow__node').length >= 8`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      const refined = await snapshot();
      assertAttachments(refined, `refine-${run}`);
      const abstract = await evaluate(`(async()=>{
        const start=performance.now();
        document.querySelector('#abstract').click();
        while(document.querySelectorAll('.react-flow__node').length > 4){
          await new Promise(r=>requestAnimationFrame(r));
        }
        await new Promise(r=>requestAnimationFrame(r));
        return {actionMs:performance.now()-start};
      })()`);
      await wait(`document.querySelectorAll('.react-flow__node').length === 4`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 200));
      refineRuns.push({
        refineMs: refine.actionMs,
        abstractMs: abstract.actionMs,
        refinedNodes: refined.nodes,
        refinedEdges: refined.edges,
      });
    }
    const longTasks = await evaluate(`window.__edgeLongTasks`);
    const performanceResult = {
      runs: refineRuns,
      refineMedianMs: median(refineRuns.map((run) => run.refineMs)),
      abstractMedianMs: median(refineRuns.map((run) => run.abstractMs)),
      maxLongTaskMs: longTasks.length ? Math.max(...longTasks) : 0,
    };
    results.performance = performanceResult;
    console.log("performance", JSON.stringify(performanceResult));
    assert.ok(
      performanceResult.refineMedianMs < 500,
      "refinement stays responsive",
    );

    await evaluate(`document.querySelector('.react-flow__node[data-id="module:parse-model"] .module-hit').click()`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await clickElement("#refine");
    await wait(`document.querySelectorAll('.react-flow__node').length >= 8`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    const refinedSnap = await snapshot();
    assertAttachments(refinedSnap, "refined");
    assert.ok(refinedSnap.nodes > initial.nodes, "refinement expands the module layout");
    assert.ok(refinedSnap.edges > initial.edges, "refinement expands the visible flows");
    assert.equal(refinedSnap.edges, 19, "refinement exposes all internal and cross-layer segments");
    assert.equal(refinedSnap.labels, 19, "refinement keeps a label on every segment");
    assert.ok(refinedSnap.selected, "refined module stays selected");
    results.parseResultChain = verifyParseResultChain(
      refinedSnap,
      "desktop-refined",
    );
    results.authoredModelChain = verifyAuthoredModelChain(
      refinedSnap,
      "desktop-refined",
    );
    const visibleWidth = Math.max(
      0,
      Math.min(refinedSnap.selected!.right, refinedSnap.canvas!.right) -
        Math.max(refinedSnap.selected!.left, refinedSnap.canvas!.left),
    );
    const visibleHeight = Math.max(
      0,
      Math.min(refinedSnap.selected!.bottom, refinedSnap.canvas!.bottom) -
        Math.max(refinedSnap.selected!.top, refinedSnap.canvas!.top),
    );
    const selectedArea =
      (refinedSnap.selected!.right - refinedSnap.selected!.left) *
      (refinedSnap.selected!.bottom - refinedSnap.selected!.top);
    const visibleRatio = (visibleWidth * visibleHeight) / selectedArea;
    assert.ok(
      visibleRatio >= 0.95,
      `refined selection stays visible inside the canvas (${visibleRatio})`,
    );
    assert.equal(refinedSnap.labels, refinedSnap.edges, "refined scene keeps labels");
    assert.equal(
      refinedSnap.labelCollisions.reduce((sum, count) => sum + count, 0),
      0,
      "refined labels do not collide",
    );
    const refinedAudit = await routingAudit();
    assert.equal(
      refinedAudit.edgeCollisionCount,
      0,
      `refined curved edges avoid child modules: ${JSON.stringify(
        refinedAudit.edgeDetails.filter(
          (edge: any) => edge.collisionNodes.length,
        ),
      )}`,
    );
    assert.equal(
      refinedAudit.endpointIntrusionCount,
      0,
      `refined curves leave their own nodes after the Handle: ${JSON.stringify(
        refinedAudit.endpointIntrusions,
      )}`,
    );
    results.targetedRefinedRoutes = assertTargetedRoutes(
      refinedAudit,
      "desktop-refined-initial",
      [
        "flow:4:source-binding:7",
        "flow:5:source-binding:9",
        "flow:5:trunk:8",
        "flow:6:trunk:10",
        "flow:6:trunk:11",
      ],
    );
    assert.deepEqual(
      refinedAudit.labelChildOverlaps,
      [],
      `refined labels avoid child content: ${JSON.stringify(refinedAudit.labelChildOverlaps)}`,
    );
    assert.deepEqual(
      refinedAudit.sideViolations,
      [],
      `refined handles follow edge geometry: ${JSON.stringify(refinedAudit.sideViolations)}`,
    );
    assert.deepEqual(
      refinedAudit.labelCollisions,
      [],
      "refined curved labels do not collide",
    );
    assert.ok(
      refinedAudit.verticalEdges >= 4,
      `refined vertical stack uses top/bottom handles (${refinedAudit.verticalEdges})`,
    );
    assert.ok(
      refinedAudit.horizontalEdges >= 1,
      "horizontal relationships still use left/right handles",
    );
    assert.ok(
      refinedAudit.maxLabelDistance <= 120,
      `refined labels stay near their edges (${refinedAudit.maxLabelDistance})`,
    );
    for (const shortEdgeId of ["flow:2:trunk:3", "flow:2:trunk:4"]) {
      const shortEdge = refinedAudit.edgeDetails.find(
        (edge: any) => edge.id === shortEdgeId,
      );
      assert.ok(shortEdge, `${shortEdgeId}: short edge is rendered`);
      assert.ok(
        shortEdge.labelDistance <= 32,
        `${shortEdgeId}: short-edge label stays attached to its own path (${shortEdge.labelDistance})`,
      );
    }
    await screenshot("07-refined");
    results.refined = {
      nodes: refinedSnap.nodes,
      edges: refinedSnap.edges,
      labels: refinedSnap.labels,
      labelCollisions: refinedSnap.labelCollisions.reduce(
        (sum, count) => sum + count,
        0,
      ),
      selectedVisibleRatio: visibleRatio,
      canvasHeight: refinedSnap.canvas!.bottom - refinedSnap.canvas!.top,
      routing: {
        edgeCollisionCount: refinedAudit.edgeCollisionCount,
        endpointIntrusionCount: refinedAudit.endpointIntrusionCount,
        labelChildOverlaps: refinedAudit.labelChildOverlaps.length,
        labelFrameOverlaps: refinedAudit.labelFrameOverlaps.length,
        labelCollisions: refinedAudit.labelCollisions.length,
        sideViolations: refinedAudit.sideViolations.length,
        verticalEdges: refinedAudit.verticalEdges,
        horizontalEdges: refinedAudit.horizontalEdges,
        maxLabelDistance: refinedAudit.maxLabelDistance,
      },
    };
    results.refinedModuleDrag = await dragModule(
      "parse-model",
      "desktop-refined",
    );
    results.childDrag = await dragModule("json-decoder", "desktop", {
      x: 160 / 3,
      y: 32,
    });
    const childAudit = await routingAudit();
    results.targetedChildDragRoutes = assertTargetedRoutes(
      childAudit,
      "desktop-child-drag-40x24",
      ["flow:0:target-binding:1"],
    );
    const childFlowBeforeReload = await moduleGeometry();
    const childOffsetsBeforeReload = await evaluate(
      `sessionStorage.getItem('system-model-viewer:node-offsets:v1')`,
    );
    await navigate(baseUrl);
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    const childFlowAfterReload = await moduleGeometry();
    for (const beforeNode of childFlowBeforeReload) {
      const afterNode = childFlowAfterReload.find(
        (node) => node.id === beforeNode.id,
      );
      assert.ok(afterNode, `${beforeNode.id}: survives session reload`);
      assertNear(
        afterNode!.flow.x,
        beforeNode.flow.x,
        0.01,
        `${beforeNode.id}: reload keeps flow x`,
      );
      assertNear(
        afterNode!.flow.y,
        beforeNode.flow.y,
        0.01,
        `${beforeNode.id}: reload keeps flow y`,
      );
    }
    assert.equal(
      await evaluate(
        `sessionStorage.getItem('system-model-viewer:node-offsets:v1')`,
      ),
      childOffsetsBeforeReload,
      "reload retains the persisted parent/child offsets",
    );
    const reloadedSnap = await snapshot();
    assertAttachments(reloadedSnap, "child-drag-reloaded");
    assert.equal(reloadedSnap.edges, 19, "reload keeps all refined edges");
    results.parseResultChainAfterChildDrag = verifyParseResultChain(
      reloadedSnap,
      "child-drag-reloaded",
      false,
    );
    results.authoredModelChainAfterChildDrag = verifyAuthoredModelChain(
      reloadedSnap,
      "child-drag-reloaded",
    );
    results.childDragPersistence = {
      modules: childFlowAfterReload.map((node) => ({
        id: node.id,
        parentId: node.parentId,
        flow: node.flow,
      })),
      edges: reloadedSnap.edges,
      labels: reloadedSnap.labels,
    };

    const targetedEdgeIds = [
      "flow:1:trunk:2",
      "flow:0:target-binding:1",
      "flow:4:source-binding:7",
      "flow:5:source-binding:9",
      "flow:5:trunk:8",
      "flow:6:trunk:10",
      "flow:6:trunk:11",
    ];
    const runTargetedSuite = async (
      viewport: "desktop" | "narrow",
      sizes: { name: string; delta: { x: number; y: number } }[],
    ) => {
      const suite: Record<string, unknown> = {};
      for (const size of sizes) {
        const label = `${viewport}-${size.name}`;
        await evaluate(`sessionStorage.clear()`);
        await navigate(baseUrl);
        await evaluate(
          `document.querySelector('.react-flow__node[data-id="module:parse-model"] .module-hit').click()`,
        );
        await new Promise((resolveWait) => setTimeout(resolveWait, 80));
        await clickElement("#refine");
        await wait(`document.querySelectorAll('.react-flow__node').length >= 8`);
        await new Promise((resolveWait) => setTimeout(resolveWait, 300));
        const beforeAudit = await routingAudit();
        const beforeRoutes = assertTargetedRoutes(
          beforeAudit,
          `${label}-before`,
          targetedEdgeIds,
        );
        const drag = await dragModule(
          "json-decoder",
          `${label}`,
          size.delta,
        );
        const releasedAudit = await routingAudit();
        const releasedRoutes = assertTargetedRoutes(
          releasedAudit,
          `${label}-released`,
          targetedEdgeIds,
        );
        const beforeReload = await moduleGeometry();
        const offsets = await evaluate(
          `sessionStorage.getItem('system-model-viewer:node-offsets:v1')`,
        );
        await navigate(baseUrl);
        await wait(`document.querySelectorAll('.react-flow__node').length >= 8`);
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
        const reloadAudit = await routingAudit();
        const reloadRoutes = assertTargetedRoutes(
          reloadAudit,
          `${label}-reload`,
          targetedEdgeIds,
        );
        const afterReload = await moduleGeometry();
        for (const beforeNode of beforeReload) {
          const afterNode = afterReload.find(
            (node) => node.id === beforeNode.id,
          );
          assert.ok(afterNode, `${label}/${beforeNode.id}: survives reload`);
          assertNear(
            afterNode!.flow.x,
            beforeNode.flow.x,
            0.01,
            `${label}/${beforeNode.id}: reload keeps flow x`,
          );
          assertNear(
            afterNode!.flow.y,
            beforeNode.flow.y,
            0.01,
            `${label}/${beforeNode.id}: reload keeps flow y`,
          );
        }
        const reloadSnap = await snapshot();
        const chain = verifyParseResultChain(
          reloadSnap,
          `${label}-reload`,
          false,
        );
        verifyAuthoredModelChain(reloadSnap, `${label}-reload`);
        const flow1 = releasedRoutes.find(
          (edge) => edge.id === "flow:1:trunk:2",
        );
        assert.ok(flow1, `${label}: flow:1:trunk:2 was audited`);
        assert.ok(
          ["top", "bottom", "left", "right"].includes(
            String(flow1!.sourceSide),
          ),
          `${label}: flow:1 source resolves to a real handle side`,
        );
        assert.ok(
          ["top", "bottom", "left", "right"].includes(
            String(flow1!.targetSide),
          ),
          `${label}: flow:1 target resolves to a real handle side`,
        );
        suite[size.name] = {
          pointerDelta: size.delta,
          actualDelta: drag.delta,
          offsets,
          beforeRoutes,
          live: {
            edgeCollisionCount: drag.duringEdgeCollisionCount,
            endpointIntrusionCount: drag.duringEndpointIntrusionCount,
            sideViolations: drag.duringSideViolations,
          },
          releasedRoutes,
          reloadRoutes,
          chain,
          modules: afterReload.map((node) => ({
            id: node.id,
            parentId: node.parentId,
            flow: node.flow,
          })),
        };
      }
      return suite;
    };
    const targetedSizes = [
      { name: "20x12", delta: { x: 20, y: 12 } },
      { name: "30x18", delta: { x: 30, y: 18 } },
      { name: "40x24", delta: { x: 40, y: 24 } },
    ];
    results.targetedFlow1Desktop = await runTargetedSuite(
      "desktop",
      targetedSizes,
    );
    await clickElement("#abstract");
    await wait(`document.querySelectorAll('.react-flow__node').length === 4`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));

    const zoomBefore = Number(
      await evaluate(
        `(()=>{const m=document.querySelector('.react-flow__viewport').style.transform;return /scale\\(([^)]+)\\)/.exec(m)?.[1];})()`,
      ),
    );
    await clickElement(".react-flow__controls-zoomin");
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    const zoomAfter = Number(
      await evaluate(
        `(()=>{const m=document.querySelector('.react-flow__viewport').style.transform;return /scale\\(([^)]+)\\)/.exec(m)?.[1];})()`,
      ),
    );
    assert.ok(zoomAfter > zoomBefore, "zoom control changes scale");
    results.zoom = { before: zoomBefore, after: zoomAfter };
    await screenshot("08-zoomed");

    await writeFile(modelPath, "{ invalid json");
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'error'`);
    const retained = await snapshot();
    assert.equal(retained.edges, initial.edges, "invalid refresh retains edges");
    assertAttachments(retained, "error-retained");
    await screenshot("09-error-retained");
    results.errorRecovery = {
      edges: retained.edges,
      status: await evaluate(`document.querySelector('#status').textContent`),
    };
    await writeFile(modelPath, originalModel);
    await clickElement("#refresh");
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);

    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 375,
      height: 667,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    await evaluate(`sessionStorage.clear()`);
    await navigate(baseUrl);
    const narrow = JSON.parse(
      String(
        await evaluate(`JSON.stringify((()=>{
          const se=document.scrollingElement;
          const canvas=document.querySelector('.canvas-panel').getBoundingClientRect();
          return {docW:se.scrollWidth,innerW:innerWidth,canvas:{w:canvas.width,h:canvas.height},bodyOverflow:getComputedStyle(document.body).overflow};
        })())`),
      ),
    );
    assert.ok(narrow.docW <= narrow.innerW + 1, "narrow layout has no horizontal overflow");
    assert.ok(narrow.canvas.h >= 260, "narrow canvas keeps usable height");
    const narrowSnap = await snapshot();
    assertAttachments(narrowSnap, "narrow");
    results.narrow = { ...narrow, edges: narrowSnap.edges, labels: narrowSnap.labels };
    await screenshot("10-narrow-375x667");

    await evaluate(
      `document.querySelector('.react-flow__node[data-id="module:parse-model"] .module-hit').click()`,
    );
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    await clickElement("#refine");
    await wait(`document.querySelectorAll('.react-flow__node').length >= 8`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 600));
    const narrowRefinedSnap = await snapshot();
    assertAttachments(narrowRefinedSnap, "narrow-refined");
    assert.equal(narrowRefinedSnap.nodes, 8, "narrow refinement renders child modules");
    assert.equal(narrowRefinedSnap.edges, 19, "narrow refinement keeps every flow");
    assert.equal(narrowRefinedSnap.labels, 19, "narrow refinement keeps every label");
    assert.ok(narrowRefinedSnap.selected, "narrow refined module stays selected");
    results.parseResultChainNarrow = verifyParseResultChain(
      narrowRefinedSnap,
      "narrow-refined",
    );
    results.authoredModelChainNarrow = verifyAuthoredModelChain(
      narrowRefinedSnap,
      "narrow-refined",
    );
    assert.ok(
      (await evaluate(`document.scrollingElement.scrollWidth`)) <= 376,
      "narrow refined layout has no horizontal overflow",
    );
    results.narrowModuleDrag = await dragModule("parse-model", "narrow");
    results.narrowChildDrag = await dragModule("json-decoder", "narrow");
    await dragModule("json-decoder", "narrow-child-reset", {
      x: 36,
      y: 18,
    });
    results.narrowTargetedChildDrag = await dragModule(
      "json-decoder",
      "narrow-child-40x24",
      { x: 160 / 3, y: 32 },
    );
    const narrowTargetedAudit = await routingAudit();
    results.targetedNarrowChildDragRoutes = assertTargetedRoutes(
      narrowTargetedAudit,
      "narrow-child-drag-40x24",
      ["flow:0:target-binding:1"],
    );
    const narrowAfterDragSnap = await snapshot();
    assertAttachments(narrowAfterDragSnap, "narrow-after-drags");
    assert.equal(narrowAfterDragSnap.edges, 19, "narrow drags keep every edge");
    assert.equal(narrowAfterDragSnap.labels, 19, "narrow drags keep every label");
    results.parseResultChainNarrowAfterDrags = verifyParseResultChain(
      narrowAfterDragSnap,
      "narrow-after-drags",
      false,
    );
    results.authoredModelChainNarrowAfterDrags = verifyAuthoredModelChain(
      narrowAfterDragSnap,
      "narrow-after-drags",
    );
    const narrowRefinedAudit = await routingAudit();
    assert.equal(
      narrowRefinedAudit.edgeCollisionCount,
      0,
      `narrow refined edges avoid child modules: ${JSON.stringify(narrowRefinedAudit.edgeCollisions)}`,
    );
    assert.equal(
      narrowRefinedAudit.endpointIntrusionCount,
      0,
      `narrow refined curves leave their own nodes after the Handle: ${JSON.stringify(
        narrowRefinedAudit.endpointIntrusions,
      )}`,
    );
    assert.deepEqual(
      narrowRefinedAudit.labelChildOverlaps,
      [],
      `narrow refined labels avoid child content: ${JSON.stringify(narrowRefinedAudit.labelChildOverlaps)}`,
    );
    assert.deepEqual(
      narrowRefinedAudit.sideViolations,
      [],
      `narrow refined handles follow edge geometry: ${JSON.stringify(narrowRefinedAudit.sideViolations)}`,
    );
    assert.ok(
      narrowRefinedAudit.verticalEdges >= 4,
      "narrow refined vertical stack uses top/bottom handles",
    );
    assert.deepEqual(
      narrowRefinedAudit.labelCollisions,
      [],
      "narrow refined labels do not collide",
    );
    assert.ok(
      narrowRefinedAudit.maxLabelDistance <= 120,
      `narrow refined labels stay near their edges (${narrowRefinedAudit.maxLabelDistance})`,
    );
    await screenshot("11-narrow-refined-375x667");
    await screenshot("12-narrow-refined-after-drags-375x667");
    results.narrowRefined = {
      nodes: narrowRefinedSnap.nodes,
      edges: narrowRefinedSnap.edges,
      labels: narrowRefinedSnap.labels,
      routing: {
        edgeCollisionCount: narrowRefinedAudit.edgeCollisionCount,
        endpointIntrusionCount: narrowRefinedAudit.endpointIntrusionCount,
        labelChildOverlaps: narrowRefinedAudit.labelChildOverlaps.length,
        labelFrameOverlaps: narrowRefinedAudit.labelFrameOverlaps.length,
        labelCollisions: narrowRefinedAudit.labelCollisions.length,
        sideViolations: narrowRefinedAudit.sideViolations.length,
        verticalEdges: narrowRefinedAudit.verticalEdges,
        horizontalEdges: narrowRefinedAudit.horizontalEdges,
        maxLabelDistance: narrowRefinedAudit.maxLabelDistance,
      },
    };
    results.targetedFlow1Narrow = await runTargetedSuite(
      "narrow",
      targetedSizes,
    );

    assert.deepEqual(
      [...methods.entries()].filter(([method]) => method !== "GET"),
      [],
      "the viewer only issues GET requests",
    );
    assert.deepEqual(errors, [], "no console errors or uncaught exceptions");
    await writeFile(
      join(evidence, "edge-repair-results.json"),
      JSON.stringify(
        {
          status: "passed",
          browser: browserVersion,
          viewport: { desktop: "1440x900", narrow: "375x667" },
          results,
          requests: Object.fromEntries(methods),
        },
        null,
        2,
      ),
    );
    process.stdout.write(`${JSON.stringify({ status: "passed", results }, null, 2)}\n`);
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
