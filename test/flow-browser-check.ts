import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "../src/server.js";
import { launchCDP } from "./browser-cdp.js";

const root = resolve(new URL("../..", import.meta.url).pathname);

type Box = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  x: number;
  y: number;
};

type EdgeDetail = {
  id: string;
  text: string;
  sourceSide: string | null;
  targetSide: string | null;
  sourceHandle: string | null;
  targetHandle: string | null;
  sourceNode: string | null;
  targetNode: string | null;
  sourceDistance: number | null;
  targetDistance: number | null;
  path: string;
  collisionNodes: string[];
  endpointIntrusions: number;
  endpointIntrusionMaxDepth: number;
  endpointAncestors: string[];
  labelBox: Box | null;
  labelDistance: number | null;
  flowId: string | null;
  flowChains: { id: string; step: number }[];
  flowKind: string | null;
  flowDirection: string | null;
  flowProducer: string | null;
  flowConsumer: string | null;
  flowPayload: string | null;
  flowTrigger: string | null;
  flowPostcondition: string | null;
};

type RoutingAudit = {
  nodes: number;
  containers: string[];
  edges: number;
  edgeCollisionCount: number;
  edgeCollisions: { id: string; text: string; nodes: string[] }[];
  endpointIntrusionCount: number;
  endpointIntrusions: { id: string; text: string; count: number }[];
  endpointIntrusionMaxDepth: number;
  labelChildOverlaps: { edge: string; text: string; node: string }[];
  labelFrameOverlaps: { edge: string; text: string; node: string }[];
  labelCollisions: [string, string][];
  sideViolations: {
    id: string;
    kind: string;
    actual: (string | null)[];
    expected: string[];
  }[];
  verticalEdges: number;
  horizontalEdges: number;
  maxLabelDistance: number;
  edgeDetails: EdgeDetail[];
};

type ChainStep = {
  flowId: string;
  step: number;
  producer: string;
  consumer: string;
  kind: string;
  payload: string;
  text: string;
  pathText: string;
  fontSize: number;
  roleFontSize: number;
};

type ChainUi = {
  active: string;
  stepsOpen: string;
  hint: string;
  buttons: {
    id: string;
    connected: string;
    name: string;
    summary: string;
  }[];
  steps: ChainStep[];
  labels: number;
  labelCollisions: number;
  labelFontSize: string | null;
  guide: Box;
  canvas: Box;
  scale: number;
};

type ModuleGeometry = {
  id: string;
  parentId: string;
  depth: number;
  flow: { x: number; y: number };
  screen: Box;
  transform: string;
};

type StepFocusSnapshot = {
  index: number;
  step: number;
  flowId: string;
  producer: string;
  consumer: string;
  producerVisible: number;
  consumerVisible: number;
  producerCenterInside: boolean;
  consumerCenterInside: boolean;
  scale: number;
};

const sleep = (ms: number) =>
  new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));

function assertNear(
  actual: number,
  expected: number,
  tolerance: number,
  message: string,
) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message}: expected ${expected}, got ${actual}`,
  );
}

function subtreeIds(modules: ModuleGeometry[], moduleId: string) {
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
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), "system-model-flow-browser-"));
  const evidence =
    process.env.FLOW_EVIDENCE_DIR ??
    (await mkdtemp(join(tmpdir(), "flow-browser-evidence-")));
  await mkdir(evidence, { recursive: true });
  const originalModel = await readFile(
    join(root, "model/login-system.json"),
    "utf8",
  );
  const modelPath = join(temp, "login-system.json");
  await writeFile(modelPath, originalModel);

  let server: ReturnType<typeof createServer> | undefined;
  let cdp: Awaited<ReturnType<typeof launchCDP>> | undefined;
  const results: Record<string, any> = {
    model: "model/login-system.json",
    generatedAt: new Date().toISOString(),
    chromium: null,
    profiles: {},
    http: {},
  };

  try {
    server = createServer(modelPath);
    await new Promise<void>((resolveListen) =>
      server!.listen(0, "127.0.0.1", resolveListen),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const evaluate = async (expression: string) =>
      (
        await cdp!.call("Runtime.evaluate", {
          expression,
          returnByValue: true,
          awaitPromise: true,
        })
      ).result?.result?.value;

    const wait = async (expression: string, label: string) => {
      for (let attempt = 0; attempt < 240; attempt++) {
        if (await evaluate(expression)) return;
        await sleep(100);
      }
      throw new Error(`timeout: ${label}`);
    };

    const screenshot = async (name: string, scrollSelector?: string) => {
      if (scrollSelector) {
        await evaluate(
          `document.querySelector(${JSON.stringify(scrollSelector)})?.scrollIntoView({block:'center'})`,
        );
        await sleep(250);
      }
      const result = await cdp!.call("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      const png = Buffer.from(result.result.data, "base64");
      await writeFile(join(evidence, `${name}.png`), png);
      return png;
    };

    const clickElement = async (selector: string) => {
      await evaluate(
        `document.querySelector(${JSON.stringify(selector)})?.click()`,
      );
    };

    const navigate = async (url: string) => {
      await cdp!.call("Page.navigate", { url });
      await wait(
        `document.querySelector('#status')?.dataset.state === 'ready'`,
        `ready ${url}`,
      );
      await sleep(400);
    };

    const expandAll = async () => {
      const started = Date.now();
      await clickElement("#expand-all");
      await wait(
        `document.querySelectorAll('.react-flow__edge').length === 51 && document.querySelectorAll('.react-flow__node').length === 21`,
        "login model fully expanded",
      );
      await sleep(900);
      return Date.now() - started;
    };

    // Label placement is incremental now: let the scheduled job finish before
    // auditing collision-free placement, otherwise the audit samples a
    // half-applied layout.
    const waitForLabels = async () => {
      await sleep(80);
      await wait(
        "window.__viewerPerf?.labelPending !== 1",
        "edge label layout settles",
      );
    };

    const routingAudit = async (): Promise<RoutingAudit> => {
      await waitForLabels();
      return JSON.parse(
        String(
          await evaluate(`JSON.stringify((()=>{
            const rectOf=(element)=>{const box=element.getBoundingClientRect();return {left:box.left,top:box.top,right:box.right,bottom:box.bottom,width:box.width,height:box.height,cx:box.x+box.width/2,cy:box.y+box.height/2};};
            const viewportScale=Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('.react-flow__viewport').style.transform)?.[1]??1);
            const intersects=(left,right)=>Boolean(left&&right)&&!(left.right<=right.left||left.left>=right.right||left.bottom<=right.top||left.top>=right.bottom);
            const contains=(outer,inner)=>Boolean(outer&&inner)&&inner.left>=outer.left-1&&inner.top>=outer.top-1&&inner.right<=outer.right+1&&inner.bottom<=outer.bottom+1;
            const nodes=[...document.querySelectorAll('.react-flow__node')].map((node)=>({id:node.dataset.id,parentId:node.querySelector('.module-node')?.dataset.parentId??'root',box:rectOf(node)}));
            const containers=nodes.map((outer)=>nodes.some((inner)=>inner!==outer&&contains(outer.box,inner.box)));
            const byId=new Map(nodes.map((node)=>[node.id,node]));
            const ancestorIds=(id)=>{
              const result=new Set();
              let cursor=byId.get(id)?.parentId;
              while(cursor&&cursor!=='root'){
                const nodeId=cursor.startsWith('module:')?cursor:'module:'+cursor;
                if(result.has(nodeId)) break;
                result.add(nodeId);
                cursor=byId.get(nodeId)?.parentId;
              }
              return result;
            };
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
              const sourceHandle=handles.find((handle)=>handle.id===content?.dataset.sourceHandle&&handle.node===content?.dataset.sourceNode);
              const targetHandle=handles.find((handle)=>handle.id===content?.dataset.targetHandle&&handle.node===content?.dataset.targetNode);
              const source=sourceHandle?{...sourceHandle,d:distanceToRect(sourceHandle.box,samples[0].x,samples[0].y)}:nearest(samples[0].x,samples[0].y,'source');
              const target=targetHandle?{...targetHandle,d:distanceToRect(targetHandle.box,samples.at(-1).x,samples.at(-1).y)}:nearest(samples.at(-1).x,samples.at(-1).y,'target');
              const sourceNode=nodes.find((node)=>node.id===source?.node);
              const targetNode=nodes.find((node)=>node.id===target?.node);
              const ancestorSet=new Set([...(source?.node?ancestorIds(source.node):[]),...(target?.node?ancestorIds(target.node):[])]);
              const excluded=new Set([source?.node,target?.node,...ancestorSet]);
              const collisionNodes=nodes.filter((node)=>!excluded.has(node.id)&&samples.some((sample)=>sample.x>node.box.left+2&&sample.x<node.box.right-2&&sample.y>node.box.top+2&&sample.y<node.box.bottom-2)).map((node)=>node.id);
              const endpointNodes=[sourceNode,targetNode].filter(Boolean);
              const endpointAncestors=[...ancestorSet];
              const checkedEndpoints=endpointNodes.filter((node)=>!endpointAncestors.includes(node.id));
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
                flowId:content?.dataset.flowId??null,
                flowChains:JSON.parse(content?.dataset.flowChains??'[]'),
                flowKind:content?.dataset.flowKind??null,
                flowDirection:content?.dataset.flowDirection??null,
                flowProducer:content?.dataset.flowProducer??null,
                flowConsumer:content?.dataset.flowConsumer??null,
                flowPayload:content?.dataset.flowPayload??null,
                flowTrigger:content?.dataset.flowTrigger??null,
                flowPostcondition:content?.dataset.flowPostcondition??null,
              };
            });
            const labelCollisions=[];
            edges.forEach((left,index)=>edges.slice(index+1).forEach((right)=>{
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
    };

    const chainUi = async (): Promise<ChainUi> => {
      await waitForLabels();
      return JSON.parse(
        String(
          await evaluate(`JSON.stringify((()=>{
            const rect=(element)=>{const box=element.getBoundingClientRect();return {left:box.left,top:box.top,right:box.right,bottom:box.bottom,width:box.width,height:box.height,x:box.x,y:box.y};};
            const labels=[...document.querySelectorAll('.react-flow__edge-text')];
            let labelCollisions=0;
            for(let index=0;index<labels.length;index++){
              const left=labels[index].getBoundingClientRect();
              for(const rightElement of labels.slice(index+1)){
                const right=rightElement.getBoundingClientRect();
                if(!(left.right<=right.left||left.left>=right.right||left.bottom<=right.top||left.top>=right.bottom)) labelCollisions++;
              }
            }
            return {
              active:document.querySelector('.flow-guide')?.dataset.activeChain??'',
              stepsOpen:document.querySelector('.flow-guide')?.dataset.stepsOpen??'',
              hint:document.querySelector('.flow-guide-hint')?.textContent?.trim()??'',
              buttons:[...document.querySelectorAll('.flow-chains button[data-chain-id]')].map((button)=>({
                id:button.dataset.chainId,
                connected:button.dataset.chainConnected,
                name:button.textContent?.trim()??'',
                summary:button.querySelector('span')?.textContent?.trim()??'',
              })),
              steps:[...document.querySelectorAll('.flow-chain-steps li')].map((item)=>({
                flowId:item.dataset.flowId,
                step:Number(item.dataset.flowStep),
                producer:item.dataset.flowProducer,
                consumer:item.dataset.flowConsumer,
                kind:item.dataset.flowKind,
                payload:item.dataset.flowPayload,
                text:item.innerText,
                pathText:item.querySelector('.flow-step-path')?.textContent?.trim()??'',
                fontSize:parseFloat(getComputedStyle(item.querySelector('.flow-step-path')).fontSize),
                roleFontSize:parseFloat(getComputedStyle(item.querySelector('.flow-step-role')).fontSize),
              })),
              labels:labels.length,
              labelCollisions,
              labelFontSize:labels[0]?getComputedStyle(labels[0]).fontSize:null,
              guide:rect(document.querySelector('.flow-guide')),
              canvas:rect(document.querySelector('.react-flow-canvas')),
              scale:Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('.react-flow__viewport').style.transform)?.[1]??1),
            };
          })())`),
        ),
      );
    };

    const moduleGeometry = async (): Promise<ModuleGeometry[]> =>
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
      );

    const readOffsets = async () =>
      JSON.parse(
        String(
          await evaluate(
            `sessionStorage.getItem('system-model-viewer:node-offsets:v1') ?? '{}'`,
          ),
        ),
      ) as Record<string, { x: number; y: number }>;

    const assertAuditClean = (
      audit: RoutingAudit,
      label: string,
      options: { labels: boolean } = { labels: true },
    ) => {
      assert.equal(audit.edges, 51, `${label}: 51 fully expanded edges`);
      assert.equal(
        audit.edgeCollisionCount,
        0,
        `${label}: no edge through sibling modules ${JSON.stringify(audit.edgeCollisions)}`,
      );
      assert.equal(
        audit.endpointIntrusionCount,
        0,
        `${label}: no edge intrudes its own endpoint nodes ${JSON.stringify(audit.endpointIntrusions)}`,
      );
      assert.equal(
        audit.sideViolations.length,
        0,
        `${label}: handle directions follow vertical/horizontal rules ${JSON.stringify(audit.sideViolations)}`,
      );
      assert.equal(
        audit.labelCollisions.length,
        0,
        `${label}: edge labels do not overlap ${JSON.stringify(audit.labelCollisions)}`,
      );
      assert.equal(
        audit.labelChildOverlaps.length,
        0,
        `${label}: edge labels do not cover child modules ${JSON.stringify(audit.labelChildOverlaps)}`,
      );
      for (const edge of audit.edgeDetails) {
        assert.ok(edge.sourceNode, `${label}/${edge.id}: source node exists`);
        assert.ok(edge.targetNode, `${label}/${edge.id}: target node exists`);
        assert.match(
          edge.sourceHandle ?? "",
          /^out:(top|bottom|left|right):/,
          `${label}/${edge.id}: declared source handle`,
        );
        assert.match(
          edge.targetHandle ?? "",
          /^in:(top|bottom|left|right):/,
          `${label}/${edge.id}: declared target handle`,
        );
        assert.ok(
          edge.sourceDistance != null && edge.sourceDistance <= 2,
          `${label}/${edge.id}: path starts on source handle (${edge.sourceDistance})`,
        );
        assert.ok(
          edge.targetDistance != null && edge.targetDistance <= 2,
          `${label}/${edge.id}: path ends on target handle (${edge.targetDistance})`,
        );
        assert.ok(edge.flowId, `${label}/${edge.id}: explicit flow id`);
        assert.ok(edge.flowKind, `${label}/${edge.id}: explicit flow kind`);
        assert.ok(edge.flowDirection, `${label}/${edge.id}: explicit direction`);
        assert.ok(edge.flowProducer, `${label}/${edge.id}: explicit producer`);
        assert.ok(edge.flowConsumer, `${label}/${edge.id}: explicit consumer`);
        assert.ok(edge.flowPayload, `${label}/${edge.id}: explicit payload`);
        assert.ok(
          edge.flowTrigger || edge.flowPostcondition,
          `${label}/${edge.id}: trigger or postcondition`,
        );
        if (options.labels) {
          assert.ok(
            edge.text.trim(),
            `${label}/${edge.id}: visible data name label`,
          );
        }
      }
    };

    const assertChain = (
      ui: ChainUi,
      audit: RoutingAudit,
      chainId: string,
      expectedSteps: number,
      label: string,
    ) => {
      const button = ui.buttons.find((item) => item.id === chainId);
      assert.ok(button, `${label}: ${chainId} button exists`);
      assert.equal(button!.connected, "true", `${label}: ${chainId} connected`);
      assert.equal(
        ui.steps.length,
        expectedSteps,
        `${label}: ${chainId} step count`,
      );
      assert.ok(ui.hint.length > 8, `${label}: chain focus hint is visible`);
      for (const step of ui.steps) {
        assert.ok(step.text.trim(), `${label}/${chainId}: step text`);
        assert.ok(
          step.pathText.includes("产生") && step.pathText.includes("接收"),
          `${label}/${chainId}: producer/consumer roles readable`,
        );
        assert.ok(
          step.fontSize >= 11 && step.roleFontSize >= 9,
          `${label}/${chainId}: step text is not tiny`,
        );
        assert.ok(
          audit.edgeDetails.some(
            (edge) =>
              edge.flowId === step.flowId &&
              edge.flowProducer === step.producer &&
              edge.flowConsumer === step.consumer,
          ),
          `${label}/${chainId}: ${step.flowId} has a rendered edge`,
        );
      }
      assert.equal(
        ui.steps.find((step) => step.step === 1)?.kind,
        "external-input",
        `${label}/${chainId}: starts with an external trigger`,
      );
      assert.ok(
        ui.steps.some((step) => step.kind === "internal-transfer"),
        `${label}/${chainId}: contains internal transfer steps`,
      );
      assert.ok(
        ui.steps.some((step) => step.kind === "external-output"),
        `${label}/${chainId}: reaches an external response`,
      );
      assert.ok(
        ui.steps.some((step) => step.kind === "side-effect"),
        `${label}/${chainId}: exposes a side effect`,
      );
      const groups = new Map<number, ChainStep[]>();
      for (const step of ui.steps) {
        groups.set(step.step, [...(groups.get(step.step) ?? []), step]);
      }
      const numbers = [...groups.keys()].sort((left, right) => left - right);
      for (let index = 1; index < numbers.length; index++) {
        const previous = groups.get(numbers[index - 1]!)!;
        for (const step of groups.get(numbers[index]!)!) {
          assert.ok(
            previous.some(
              (candidate) => candidate.consumer === step.producer,
            ),
            `${label}/${chainId}/${step.flowId}: producer joins previous consumer`,
          );
        }
      }
      const expectedHighlighted = audit.edgeDetails
        .filter((edge) =>
          edge.flowChains.some((membership) => membership.id === chainId),
        )
        .map((edge) => edge.id)
        .sort();
      assert.ok(
        expectedHighlighted.length > expectedSteps,
        `${label}/${chainId}: multiple segments are highlighted`,
      );
      return { expectedHighlighted: expectedHighlighted.length };
    };

    const stepFocusSnapshot = async (
      index: number,
    ): Promise<StepFocusSnapshot> =>
      JSON.parse(
        String(
          await evaluate(`JSON.stringify((()=>{
            const canvas=document.querySelector('.react-flow-canvas').getBoundingClientRect();
            const scale=Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('.react-flow__viewport').style.transform)?.[1]??1);
            const item=document.querySelectorAll('.flow-chain-steps li')[${index}];
            const boxOf=(moduleId)=>{
              const node=document.querySelector('.react-flow__node[data-id="module:'+moduleId+'"]');
              return node?node.getBoundingClientRect():null;
            };
            const visibleRatio=(box)=>{
              if(!box) return 0;
              const width=Math.max(0,Math.min(box.right,canvas.right)-Math.max(box.left,canvas.left));
              const height=Math.max(0,Math.min(box.bottom,canvas.bottom)-Math.max(box.top,canvas.top));
              return (width*height)/Math.max(1,box.width*box.height);
            };
            const centerInside=(box)=>{
              if(!box) return false;
              const cx=box.left+box.width/2;
              const cy=box.top+box.height/2;
              return cx>=canvas.left&&cx<=canvas.right&&cy>=canvas.top&&cy<=canvas.bottom;
            };
            const producer=item?.dataset.flowProducer??'';
            const consumer=item?.dataset.flowConsumer??'';
            const producerBox=boxOf(producer);
            const consumerBox=boxOf(consumer);
            return {
              index:${index},
              step:Number(item?.dataset.flowStep??0),
              flowId:item?.dataset.flowId??'',
              producer,
              consumer,
              producerVisible:visibleRatio(producerBox),
              consumerVisible:visibleRatio(consumerBox),
              producerCenterInside:centerInside(producerBox),
              consumerCenterInside:centerInside(consumerBox),
              scale,
            };
          })())`),
        ),
      );

    const assertStepFocus = async (
      chainId: string,
      expectedSteps: number,
      label: string,
      onCaptured?: (snapshot: StepFocusSnapshot) => Promise<void>,
    ): Promise<StepFocusSnapshot[]> => {
      const count = Number(
        await evaluate(
          `document.querySelectorAll('.flow-chain-steps li').length`,
        ),
      );
      assert.equal(
        count,
        expectedSteps,
        `${label}/${chainId}: ${expectedSteps} readable step cards`,
      );
      const snapshots: StepFocusSnapshot[] = [];
      for (let index = 0; index < expectedSteps; index++) {
        await evaluate(
          `document.querySelectorAll('.flow-chain-steps li')[${index}]?.click()`,
        );
        await sleep(380);
        const snapshot = await stepFocusSnapshot(index);
        snapshots.push(snapshot);
        assert.ok(
          snapshot.flowId.length > 0,
          `${label}/step ${index + 1}/${chainId}: focus card has a flow id`,
        );
        assertFocusSnapshot(
          snapshot,
          `${label}/step ${index + 1} ${snapshot.flowId}/${chainId}`,
        );
        if (onCaptured) await onCaptured(snapshot);
      }
      return snapshots;
    };

    const stepFocusAfterPanelToggle = async (
      index: number,
    ): Promise<StepFocusSnapshot> => {
      await clickElement("#toggle-chain-steps");
      await sleep(400);
      await clickElement("#toggle-chain-steps");
      await sleep(700);
      return stepFocusSnapshot(index);
    };

    const assertFocusSnapshot = (
      snapshot: StepFocusSnapshot,
      label: string,
    ) => {
      assert.ok(
        snapshot.producerVisible >= 0.5,
        `${label}: producer visible ratio ${snapshot.producerVisible.toFixed(3)} >= 0.5`,
      );
      assert.ok(
        snapshot.consumerVisible >= 0.5,
        `${label}: consumer visible ratio ${snapshot.consumerVisible.toFixed(3)} >= 0.5`,
      );
      assert.ok(
        snapshot.producerCenterInside,
        `${label}: producer center inside usable canvas`,
      );
      assert.ok(
        snapshot.consumerCenterInside,
        `${label}: consumer center inside usable canvas`,
      );
      assert.ok(
        snapshot.scale >= 0.08,
        `${label}: focused scale ${snapshot.scale.toFixed(3)} >= 0.08`,
      );
    };

    const highlightedIds = async () =>
      JSON.parse(
        String(
          await evaluate(
            `JSON.stringify([...document.querySelectorAll('.react-flow__edge.highlighted')].map((edge)=>edge.dataset.id).sort())`,
          ),
        ),
      ) as string[];

    const dimmedCount = async () =>
      Number(
        await evaluate(
          `document.querySelectorAll('.react-flow__edge.dimmed').length`,
        ),
      );

    const dragModule = async (
      profileName: string,
      moduleId: string,
      phase: string,
      dragDelta: { x: number; y: number },
    ) => {
      await evaluate(
        `document.querySelector('.react-flow-canvas')?.scrollIntoView({block:'center'})`,
      );
      await sleep(250);
      const beforeModules = await moduleGeometry();
      const subtree = subtreeIds(beforeModules, moduleId);
      const beforeOffsets = await readOffsets();
      assert.ok(subtree.size >= 1, `${phase}: ${moduleId} subtree exists`);
      const point = await evaluate(`(()=>{
        const node=document.querySelector('.react-flow__node[data-id="module:${moduleId}"]');
        const r=node.getBoundingClientRect();
        const fractions=[[0.02,0.02],[0.05,0.05],[0.02,0.2],[0.15,0.02],[0.5,0.02],[0.02,0.5],[0.5,0.5],[0.98,0.02],[0.98,0.2],[0.98,0.5],[0.98,0.8],[0.98,0.98],[0.5,0.98],[0.02,0.98]];
        for(const [fx,fy] of fractions){
          const x=r.left+Math.max(2,Math.min(r.width-2,r.width*fx));
          const y=r.top+Math.max(2,Math.min(r.height-2,r.height*fy));
          const target=document.elementFromPoint(x,y);
          if(target?.closest('.react-flow__node')?.dataset.id===node.dataset.id){
            return {x,y,hit:node.dataset.id,transform:node.style.transform,box:r.toJSON()};
          }
        }
        return {hit:null,transform:node.style.transform,box:r.toJSON()};
      })()`);
      assert.equal(
        point.hit,
        `module:${moduleId}`,
        `${phase}: drag point starts on ${moduleId} ${JSON.stringify(point)}`,
      );
      const viewport = await evaluate(
        `document.querySelector('.react-flow__viewport').style.transform`,
      );
      const beforeAudit = await routingAudit();
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mousePressed",
        button: "left",
        clickCount: 1,
        x: point.x,
        y: point.y,
      });
      await sleep(80);
      for (let step = 1; step <= 4; step++) {
        await cdp!.call("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          buttons: 1,
          x: point.x + (dragDelta.x * step) / 4,
          y: point.y + (dragDelta.y * step) / 4,
        });
        await sleep(35);
      }
      await evaluate(
        `new Promise((resolve)=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))`,
      );
      await sleep(300);
      const duringModules = await moduleGeometry();
      const duringAudit = await routingAudit();
      const duringState = await evaluate(`(()=>({
        highlighted:document.querySelectorAll('.react-flow__edge.highlighted').length,
        dimmed:document.querySelectorAll('.react-flow__edge.dimmed').length,
        total:document.querySelectorAll('.react-flow__edge').length,
      }))()`);
      if (duringAudit.edgeCollisionCount > 0) {
        console.error(
          JSON.stringify(
            {
              phase,
              collisions: duringAudit.edgeCollisions,
              details: duringAudit.edgeDetails.filter(
                (edge) => edge.collisionNodes.length,
              ),
              modules: duringModules,
            },
            null,
            2,
          ),
        );
      }
      await screenshot(`${profileName}-${phase}-dragging`, ".react-flow-canvas");
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        button: "left",
        clickCount: 1,
        x: point.x + dragDelta.x,
        y: point.y + dragDelta.y,
      });
      await sleep(450);
      const afterModules = await moduleGeometry();
      const afterAudit = await routingAudit();
      const afterState = await evaluate(`(()=>({
        highlighted:document.querySelectorAll('.react-flow__edge.highlighted').length,
        dimmed:document.querySelectorAll('.react-flow__edge.dimmed').length,
      }))()`);
      const afterOffsets = await readOffsets();
      await screenshot(`${profileName}-${phase}-released`, ".react-flow-canvas");

      assert.equal(
        await evaluate(
          `document.querySelector('.react-flow__viewport').style.transform`,
        ),
        viewport,
        `${phase}: dragging does not pan the viewport`,
      );
      assert.ok(
        duringState.highlighted > 0,
        `${phase}: incident edges highlight during drag`,
      );
      assert.equal(
        duringState.highlighted + duringState.dimmed,
        duringState.total,
        `${phase}: unrelated edges dim during drag`,
      );
      assert.equal(
        afterState.highlighted,
        0,
        `${phase}: highlight clears after release`,
      );
      assert.equal(afterState.dimmed, 0, `${phase}: dim clears after release`);
      assert.equal(
        duringAudit.edgeCollisionCount,
        0,
        `${phase}: live edges avoid sibling modules ${JSON.stringify(duringAudit.edgeCollisions)}`,
      );
      assert.equal(
        duringAudit.endpointIntrusionCount,
        0,
        `${phase}: live edges leave endpoint nodes ${JSON.stringify(duringAudit.endpointIntrusions)}`,
      );
      assertAuditClean(afterAudit, `${phase}: after release`);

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
      assert.ok(
        Math.abs(screenDelta.x) > 5 || Math.abs(screenDelta.y) > 5,
        `${phase}: ${moduleId} actually moves`,
      );

      for (const id of subtree) {
        const beforeNode = beforeById.get(id)!;
        const duringNode = duringById.get(id)!;
        const afterNode = afterById.get(id)!;
        assertNear(
          duringNode.screen.left - beforeNode.screen.left,
          screenDelta.x,
          0.75,
          `${phase}/${id}: live screen dx follows parent`,
        );
        assertNear(
          duringNode.screen.top - beforeNode.screen.top,
          screenDelta.y,
          0.75,
          `${phase}/${id}: live screen dy follows parent`,
        );
        assertNear(
          duringNode.flow.x - beforeNode.flow.x,
          flowDelta.x,
          0.01,
          `${phase}/${id}: live flow dx follows parent`,
        );
        assertNear(
          duringNode.flow.y - beforeNode.flow.y,
          flowDelta.y,
          0.01,
          `${phase}/${id}: live flow dy follows parent`,
        );
        assertNear(
          afterNode.screen.left,
          duringNode.screen.left,
          0.75,
          `${phase}/${id}: release keeps screen x`,
        );
        assertNear(
          afterNode.screen.top,
          duringNode.screen.top,
          0.75,
          `${phase}/${id}: release keeps screen y`,
        );
        assertNear(
          afterNode.flow.x,
          duringNode.flow.x,
          0.01,
          `${phase}/${id}: release keeps flow x`,
        );
        assertNear(
          afterNode.flow.y,
          duringNode.flow.y,
          0.01,
          `${phase}/${id}: release keeps flow y`,
        );
        const previousOffset = beforeOffsets[`module:${id}`] ?? { x: 0, y: 0 };
        const nextOffset = afterOffsets[`module:${id}`] ?? { x: 0, y: 0 };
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
          `${phase}/${id}: persisted offset x`,
        );
        assertNear(
          nextOffset.y,
          expectedOffset.y,
          0.01,
          `${phase}/${id}: persisted offset y`,
        );
      }
      for (const node of beforeModules.filter((item) => !subtree.has(item.id))) {
        const afterNode = afterById.get(node.id)!;
        assertNear(
          afterNode.screen.left,
          node.screen.left,
          0.75,
          `${phase}/${node.id}: unrelated screen x stays fixed`,
        );
        assertNear(
          afterNode.screen.top,
          node.screen.top,
          0.75,
          `${phase}/${node.id}: unrelated screen y stays fixed`,
        );
        assertNear(
          afterNode.flow.x,
          node.flow.x,
          0.01,
          `${phase}/${node.id}: unrelated flow x stays fixed`,
        );
        assertNear(
          afterNode.flow.y,
          node.flow.y,
          0.01,
          `${phase}/${node.id}: unrelated flow y stays fixed`,
        );
      }
      return {
        moduleId,
        requestedDelta: dragDelta,
        screenDelta,
        flowDelta,
        descendants: subtree.size - 1,
        duringHighlighted: duringState.highlighted,
        duringDimmed: duringState.dimmed,
        collisionsDuring: duringAudit.edgeCollisionCount,
        endpointIntrusionsDuring: duringAudit.endpointIntrusionCount,
        collisionsReleased: afterAudit.edgeCollisionCount,
        endpointIntrusionsReleased: afterAudit.endpointIntrusionCount,
        beforeOffsets,
        afterOffsets,
        beforeModules,
        afterModules,
        beforeAudit,
        afterAudit,
      };
    };

    const zoomAtModule = async (moduleId: string, steps = 3) => {
      const point = await evaluate(`(()=>{
        const node=document.querySelector('.react-flow__node[data-id="module:${moduleId}"]');
        if(!node) return null;
        const box=node.querySelector('.module-hit')?.getBoundingClientRect()??node.getBoundingClientRect();
        return {x:box.left+Math.min(box.width/2,40),y:box.top+Math.min(box.height/2,10)};
      })()`);
      if (!point) return;
      for (let step = 0; step < steps; step++) {
        await cdp!.call("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: point.x,
          y: point.y,
          deltaX: 0,
          deltaY: -120,
        });
        await sleep(120);
      }
      await sleep(350);
    };

    const viewports = [
      { name: "desktop", width: 1440, height: 900 },
      { name: "narrow", width: 375, height: 667 },
    ];

    for (const viewport of viewports) {
      cdp = await launchCDP({ width: viewport.width, height: viewport.height });
      const browserVersion = (await cdp.call("Browser.getVersion"))
        .result.product as string;
      results.chromium = browserVersion;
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

      await navigate(`${baseUrl}/`);
      await expandAll();
      const expandedMs = await (async () => {
        const started = Date.now();
        await clickElement("#expand-all");
        await wait(
          `document.querySelectorAll('.react-flow__edge').length === 51`,
          "re-expanded",
        );
        return Date.now() - started;
      })();
      assert.equal(
        await evaluate(
          `document.querySelectorAll('.react-flow__node').length`,
        ),
        21,
        `${viewport.name}: 21 modules`,
      );
      const initialAudit = await routingAudit();
      assertAuditClean(initialAudit, `${viewport.name}: initial expanded`);
      const initialUi = await chainUi();
      assert.equal(initialUi.active, "", `${viewport.name}: no chain selected`);
      assert.equal(initialUi.buttons.length, 2, `${viewport.name}: two chains`);
      assert.deepEqual(
        initialUi.buttons.map((button) => button.connected),
        ["true", "true"],
        `${viewport.name}: both chains connected`,
      );
      assert.equal(
        initialUi.stepsOpen,
        viewport.name === "desktop" ? "true" : "false",
        `${viewport.name}: chain steps start at viewport-appropriate state`,
      );
      await screenshot(
        `${viewport.name}-01-all-expanded`,
        viewport.name === "narrow" ? ".react-flow-canvas" : undefined,
      );

      const chainRuns: Record<string, any> = {};
      const chainSpecs = [
        {
          id: "cookie-session",
          steps: 9,
          screenshot: "02-cookie-chain",
          focus: "03-cookie-ingress-detail",
          internalFlow: "cookie-token-read",
        },
        {
          id: "password-login",
          steps: 12,
          screenshot: "04-credential-chain",
          focus: "05-credential-ingress-detail",
          internalFlow: "authn-principal-session",
        },
      ];
      for (const spec of chainSpecs) {
        const started = Date.now();
        await evaluate(
          `document.querySelector('.flow-chains button[data-chain-id=${JSON.stringify(spec.id)}]').click()`,
        );
        await wait(
          `document.querySelector('.flow-guide')?.dataset.activeChain === ${JSON.stringify(spec.id)}`,
          `activate ${spec.id}`,
        );
        await sleep(550);
        const ui = await chainUi();
        const audit = await routingAudit();
        assertChain(
          ui,
          audit,
          spec.id,
          spec.steps,
          `${viewport.name}/${spec.id}`,
        );
        const internalStep = ui.steps.find(
          (step) => step.flowId === spec.internalFlow,
        );
        assert.ok(
          internalStep,
          `${viewport.name}/${spec.id}: internal handoff step exists`,
        );
        const internalEdges = audit.edgeDetails.filter(
          (edge) => edge.flowId === spec.internalFlow,
        );
        assert.ok(
          internalEdges.some(
            (edge) =>
              edge.sourceNode !== `module:${internalStep!.producer}` ||
              edge.targetNode !== `module:${internalStep!.consumer}`,
          ),
          `${viewport.name}/${spec.id}: cross-layer handoff lifts through a container`,
        );
        const expectedIds = audit.edgeDetails
          .filter((edge) =>
            edge.flowChains.some(
              (membership) => membership.id === spec.id,
            ),
          )
          .map((edge) => edge.id)
          .sort();
        assert.deepEqual(
          await highlightedIds(),
          expectedIds,
          `${viewport.name}/${spec.id}: highlighted edge set`,
        );
        assert.equal(
          await dimmedCount(),
          audit.edges - expectedIds.length,
          `${viewport.name}/${spec.id}: dimmed edge set`,
        );
        assert.equal(
          ui.labelCollisions,
          0,
          `${viewport.name}/${spec.id}: labels do not overlap`,
        );
        if (ui.stepsOpen === "false") {
          await clickElement("#toggle-chain-steps");
          await sleep(250);
        }
        const stepFocus = await assertStepFocus(
          spec.id,
          spec.steps,
          viewport.name,
          async (snapshot) => {
            await screenshot(
              `${viewport.name}-${spec.focus}-step-${String(snapshot.index + 1).padStart(2, "0")}-${snapshot.flowId}`,
              viewport.name === "narrow" ? ".react-flow-canvas" : undefined,
            );
          },
        );
        const lastStep = stepFocus.at(-1)!;
        const reopened = await stepFocusAfterPanelToggle(lastStep.index);
        assert.equal(
          reopened.flowId,
          lastStep.flowId,
          `${viewport.name}/${spec.id}: panel reopen keeps the last focused pair`,
        );
        assertFocusSnapshot(
          reopened,
          `${viewport.name}/${spec.id}: panel collapse/reopen`,
        );
        await screenshot(
          `${viewport.name}-${spec.screenshot}`,
          viewport.name === "narrow" ? ".flow-guide" : undefined,
        );
        const overviewScale = ui.scale;
        const stepsOpen = await evaluate(
          `document.querySelector('.flow-guide')?.dataset.stepsOpen`,
        );
        if (stepsOpen === "true") {
          await clickElement("#toggle-chain-steps");
          await sleep(300);
        }
        await screenshot(
          `${viewport.name}-${spec.screenshot}-graph`,
          viewport.name === "narrow" ? ".react-flow-canvas" : undefined,
        );
        await evaluate(
          `document.querySelectorAll('.flow-chain-steps li')[0].click()`,
        );
        await sleep(500);
        const focused = await chainUi();
        const focusedStep = await stepFocusSnapshot(0);
        assert.ok(
          focusedStep.producerVisible >= 0.5 &&
            focusedStep.consumerVisible >= 0.5 &&
            focused.scale >= 0.08 &&
            focused.scale <= 1,
          `${viewport.name}/${spec.id}: step focus fits both endpoints (${overviewScale} -> ${focused.scale}, producer ${focusedStep.producerVisible}, consumer ${focusedStep.consumerVisible})`,
        );
        if (viewport.name === "narrow" && focused.stepsOpen === "false") {
          await clickElement("#toggle-chain-steps");
          await sleep(300);
        }
        await screenshot(
          `${viewport.name}-${spec.focus}`,
          viewport.name === "narrow" ? ".flow-guide" : undefined,
        );
        await evaluate(
          `document.querySelector('.flow-chain-steps li[data-flow-id=${JSON.stringify(spec.internalFlow)}]').click()`,
        );
        await sleep(450);
        await screenshot(
          `${viewport.name}-${spec.focus}-internal-handoff`,
          viewport.name === "narrow" ? ".flow-guide" : undefined,
        );
        await evaluate(
          `[...document.querySelectorAll('.flow-chain-steps li')].find((item)=>item.dataset.flowKind==='external-output').click()`,
        );
        await sleep(450);
        await screenshot(
          `${viewport.name}-${spec.focus}-external-output`,
          viewport.name === "narrow" ? ".flow-guide" : undefined,
        );
        chainRuns[spec.id] = {
          steps: ui.steps.length,
          connected: ui.buttons.find((button) => button.id === spec.id)!
            .connected,
          highlighted: expectedIds.length,
          dimmed: audit.edges - expectedIds.length,
          overviewScale,
          focusScale: focused.scale,
          stepFocus: stepFocus.map((snapshot) => ({
            index: snapshot.index,
            step: snapshot.step,
            flowId: snapshot.flowId,
            producer: snapshot.producer,
            consumer: snapshot.consumer,
            producerVisible: snapshot.producerVisible,
            consumerVisible: snapshot.consumerVisible,
            producerCenterInside: snapshot.producerCenterInside,
            consumerCenterInside: snapshot.consumerCenterInside,
            scale: snapshot.scale,
          })),
          panelReopen: {
            flowId: reopened.flowId,
            producerVisible: reopened.producerVisible,
            consumerVisible: reopened.consumerVisible,
            producerCenterInside: reopened.producerCenterInside,
            consumerCenterInside: reopened.consumerCenterInside,
            scale: reopened.scale,
          },
          hint: ui.hint,
          stepTexts: ui.steps.map((step) => step.text),
          activationMs: Date.now() - started,
        };
      }

      await clickElement("#all-chains");
      await sleep(500);
      if (viewport.name === "narrow") {
        await zoomAtModule("auth-service", 3);
      }
      const parentRun = await dragModule(
        viewport.name,
        "auth-service",
        "06-parent-drag",
        viewport.name === "desktop" ? { x: 40, y: 24 } : { x: 20, y: 12 },
      );
      assert.ok(
        parentRun.descendants >= 8,
        `${viewport.name}: auth-service parent drag covers all nested descendants`,
      );

      await clickElement("#all-chains");
      await sleep(500);
      if (viewport.name === "narrow") {
        await zoomAtModule("decode-cookie", 3);
      }
      const childBefore = await moduleGeometry();
      const childRun = await dragModule(
        viewport.name,
        "decode-cookie",
        "07-child-shift",
        viewport.name === "desktop" ? { x: 30, y: 0 } : { x: 16, y: 0 },
      );
      const childBeforeById = new Map(
        childBefore.map((node) => [node.id, node]),
      );
      const childAfterById = new Map(
        childRun.afterModules.map((node) => [node.id, node]),
      );
      const parentBefore = childBeforeById.get("cookie-login")!;
      const parentAfter = childAfterById.get("cookie-login")!;
      const childAfter = childAfterById.get("decode-cookie")!;
      assertNear(
        parentAfter.screen.left,
        parentBefore.screen.left,
        0.75,
        `${viewport.name}: child drag keeps parent screen x`,
      );
      assertNear(
        parentAfter.screen.top,
        parentBefore.screen.top,
        0.75,
        `${viewport.name}: child drag keeps parent screen y`,
      );
      const relativeBefore = {
        x: childBeforeById.get("decode-cookie")!.flow.x - parentBefore.flow.x,
        y: childBeforeById.get("decode-cookie")!.flow.y - parentBefore.flow.y,
      };
      const relativeAfter = {
        x: childAfter.flow.x - parentAfter.flow.x,
        y: childAfter.flow.y - parentAfter.flow.y,
      };
      assertNear(
        relativeAfter.x - relativeBefore.x,
        childRun.flowDelta.x,
        0.01,
        `${viewport.name}: child relative x changes by drag`,
      );
      assertNear(
        relativeAfter.y - relativeBefore.y,
        childRun.flowDelta.y,
        0.01,
        `${viewport.name}: child relative y changes by drag`,
      );
      assert.ok(
        childRun.afterOffsets["module:decode-cookie"],
        `${viewport.name}: child offset persisted`,
      );

      const preReloadGeometry = await moduleGeometry();
      const preReloadOffsets = await readOffsets();
      const preReloadAudit = await routingAudit();
      assertAuditClean(preReloadAudit, `${viewport.name}: before reload`);
      await navigate(`${baseUrl}/`);
      await expandAll();
      await sleep(500);
      const reloadGeometry = await moduleGeometry();
      const reloadAudit = await routingAudit();
      assertAuditClean(reloadAudit, `${viewport.name}: after reload`);
      const reloadUi = await chainUi();
      assert.deepEqual(
        reloadUi.buttons.map((button) => button.connected),
        ["true", "true"],
        `${viewport.name}: chains still connected after reload`,
      );
      const reloadById = new Map(reloadGeometry.map((node) => [node.id, node]));
      for (const expected of preReloadGeometry) {
        const actual = reloadById.get(expected.id)!;
        assertNear(
          actual.flow.x,
          expected.flow.x,
          0.01,
          `${viewport.name}/${expected.id}: flow x persists`,
        );
        assertNear(
          actual.flow.y,
          expected.flow.y,
          0.01,
          `${viewport.name}/${expected.id}: flow y persists`,
        );
      }
      assert.deepEqual(
        await readOffsets(),
        preReloadOffsets,
        `${viewport.name}: offsets persist across reload`,
      );
      const reloadChildAudit = reloadAudit.edgeDetails.filter((edge) =>
        ["flow:2:target-binding:7", "flow:3:trunk:8"].includes(edge.id),
      );
      for (const edge of reloadChildAudit) {
        assert.deepEqual(
          edge.collisionNodes,
          [],
          `${viewport.name}/${edge.id}: no sibling collision after reload`,
        );
        assert.equal(
          edge.endpointIntrusions,
          0,
          `${viewport.name}/${edge.id}: no endpoint intrusion after reload`,
        );
      }
      await screenshot(`${viewport.name}-08-reload`, ".react-flow-canvas");

      await clickElement("#all-chains");
      await sleep(450);
      await clickElement("#toggle-labels");
      await wait(
        `document.querySelector('.react-flow-canvas')?.dataset.labels === 'hidden'`,
        "labels hidden",
      );
      await sleep(350);
      const hiddenAudit = await routingAudit();
      assert.equal(hiddenAudit.edges, 51, `${viewport.name}: hidden labels keep edges`);
      assert.equal(
        hiddenAudit.edgeCollisionCount,
        0,
        `${viewport.name}: hidden labels keep routes clean`,
      );
      assert.equal(
        hiddenAudit.endpointIntrusionCount,
        0,
        `${viewport.name}: hidden labels keep endpoint clearance`,
      );
      assert.equal(
        hiddenAudit.labelCollisions.length,
        0,
        `${viewport.name}: hidden labels collapse to zero`,
      );
      await clickElement("#toggle-labels");
      await wait(
        `document.querySelector('.react-flow-canvas')?.dataset.labels === 'shown'`,
        "labels shown",
      );
      await sleep(300);

      const scaleBeforeZoom = Number(
        await evaluate(
          `Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('.react-flow__viewport').style.transform)?.[1]??1)`,
        ),
      );
      await clickElement(".react-flow__controls-zoomin");
      await clickElement(".react-flow__controls-zoomin");
      await sleep(450);
      const scaleAfterZoom = Number(
        await evaluate(
          `Number(/scale\\(([^)]+)\\)/.exec(document.querySelector('.react-flow__viewport').style.transform)?.[1]??1)`,
        ),
      );
      assert.ok(
        scaleAfterZoom > scaleBeforeZoom,
        `${viewport.name}: zoom control changes scale`,
      );
      const zoomAudit = await routingAudit();
      assert.equal(zoomAudit.edges, 51, `${viewport.name}: zoom keeps edges`);
      assert.equal(
        zoomAudit.edgeCollisionCount,
        0,
        `${viewport.name}: zoom keeps routing clean`,
      );
      await clickElement("#all-chains");
      await sleep(400);

      const expandedEdgesBeforeError = Number(
        await evaluate(
          `document.querySelectorAll('.react-flow__edge').length`,
        ),
      );
      await writeFile(modelPath, "{ not-valid-json");
      await clickElement("#refresh");
      await wait(
        `document.querySelector('#status')?.dataset.state === 'error'`,
        "error status",
      );
      await sleep(350);
      assert.equal(
        Number(
          await evaluate(
            `document.querySelectorAll('.react-flow__edge').length`,
          ),
        ),
        expandedEdgesBeforeError,
        `${viewport.name}: error recovery retains rendered edges`,
      );
      await writeFile(modelPath, originalModel);
      await clickElement("#refresh");
      await wait(
        `document.querySelector('#status')?.dataset.state === 'ready'`,
        "recovered status",
      );
      await sleep(450);
      const recoveredAudit = await routingAudit();
      assertAuditClean(recoveredAudit, `${viewport.name}: recovered`);
      await screenshot(`${viewport.name}-09-error-recovered`, ".react-flow-canvas");

      await navigate(`${baseUrl}/?labels=empty`);
      await expandAll();
      await sleep(450);
      const emptyUi = await chainUi();
      const emptyAudit = await routingAudit();
      assert.equal(emptyUi.labels, 0, `${viewport.name}: empty label mode renders none`);
      assertAuditClean(emptyAudit, `${viewport.name}: empty label mode`, {
        labels: false,
      });
      assert.deepEqual(
        emptyUi.buttons.map((button) => button.connected),
        ["true", "true"],
        `${viewport.name}: empty labels keep both chains connected`,
      );
      await screenshot(
        `${viewport.name}-10-empty-names`,
        viewport.name === "narrow" ? ".react-flow-canvas" : undefined,
      );

      assert.deepEqual(
        errors,
        [],
        `${viewport.name}: no pageerror or console error`,
      );
      const nonGet = [...methods.entries()].filter(
        ([method]) => method !== "GET",
      );
      assert.deepEqual(nonGet, [], `${viewport.name}: Chromium uses GET only`);

      results.profiles[viewport.name] = {
        viewport,
        expandedMs,
        initialAudit: {
          nodes: initialAudit.nodes,
          edges: initialAudit.edges,
          verticalEdges: initialAudit.verticalEdges,
          horizontalEdges: initialAudit.horizontalEdges,
          containers: initialAudit.containers,
          edgeCollisionCount: initialAudit.edgeCollisionCount,
          endpointIntrusionCount: initialAudit.endpointIntrusionCount,
          labelCollisions: initialAudit.labelCollisions.length,
          labelChildOverlaps: initialAudit.labelChildOverlaps.length,
          sideViolations: initialAudit.sideViolations.length,
          maxLabelDistance: initialAudit.maxLabelDistance,
        },
        chains: chainRuns,
        parentDrag: {
          ...parentRun,
          beforeOffsets: undefined,
          afterOffsets: undefined,
          beforeModules: undefined,
          afterModules: undefined,
          beforeAudit: undefined,
          afterAudit: undefined,
        },
        childDrag: {
          ...childRun,
          beforeOffsets: undefined,
          afterOffsets: undefined,
          beforeModules: undefined,
          afterModules: undefined,
          beforeAudit: undefined,
          afterAudit: undefined,
          parentStable: {
            dx: parentAfter.screen.left - parentBefore.screen.left,
            dy: parentAfter.screen.top - parentBefore.screen.top,
          },
          relativeBefore,
          relativeAfter,
        },
        reload: {
          nodes: reloadAudit.nodes,
          edges: reloadAudit.edges,
          edgeCollisionCount: reloadAudit.edgeCollisionCount,
          endpointIntrusionCount: reloadAudit.endpointIntrusionCount,
          labelCollisions: reloadAudit.labelCollisions.length,
          labelChildOverlaps: reloadAudit.labelChildOverlaps.length,
          sideViolations: reloadAudit.sideViolations.length,
          chains: reloadUi.buttons.map((button) => ({
            id: button.id,
            connected: button.connected,
          })),
        },
        hiddenLabels: {
          edges: hiddenAudit.edges,
          collisions: hiddenAudit.edgeCollisionCount,
          endpointIntrusions: hiddenAudit.endpointIntrusionCount,
        },
        zoom: {
          before: scaleBeforeZoom,
          after: scaleAfterZoom,
          edges: zoomAudit.edges,
          collisions: zoomAudit.edgeCollisionCount,
        },
        errorRecovery: {
          retainedEdges: expandedEdgesBeforeError,
          recoveredEdges: recoveredAudit.edges,
          recoveredCollisions: recoveredAudit.edgeCollisionCount,
        },
        emptyLabels: {
          labels: emptyUi.labels,
          edges: emptyAudit.edges,
          collisions: emptyAudit.edgeCollisionCount,
          endpointIntrusions: emptyAudit.endpointIntrusionCount,
          chains: emptyUi.buttons.map((button) => ({
            id: button.id,
            connected: button.connected,
          })),
        },
        requestMethods: Object.fromEntries(methods),
        errors,
      };

      await cdp.close();
      cdp = undefined;
    }

    const get = (path: string) => fetch(`${baseUrl}${path}`);
    const rootResponse = await get("/");
    assert.equal(rootResponse.status, 200, "GET / is 200");
    const styleResponse = await get("/style.css");
    assert.equal(styleResponse.status, 200, "GET /style.css is 200");
    const appResponse = await get("/app.js");
    assert.equal(appResponse.status, 200, "GET /app.js is 200");
    const modelResponse = await get("/model");
    assert.equal(modelResponse.status, 200, "GET /model is 200");
    assert.match(
      modelResponse.headers.get("cache-control") ?? "",
      /no-store/,
      "GET /model is no-store",
    );
    assert.equal(
      await modelResponse.text(),
      originalModel,
      "GET /model is byte-identical",
    );
    const missing = await get("/definitely-not-here");
    assert.equal(missing.status, 404, "unknown path is 404");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await fetch(`${baseUrl}/`, { method });
      assert.equal(response.status, 405, `${method} / is 405`);
      assert.equal(
        response.headers.get("allow"),
        "GET",
        `${method} / advertises Allow: GET`,
      );
    }
    results.http = {
      root: rootResponse.status,
      style: styleResponse.status,
      app: appResponse.status,
      model: modelResponse.status,
      modelCacheControl: modelResponse.headers.get("cache-control"),
      missing: missing.status,
      methods: Object.fromEntries(
        await Promise.all(
          ["POST", "PUT", "PATCH", "DELETE"].map(async (method) => {
            const response = await fetch(`${baseUrl}/`, { method });
            return [
              method,
              { status: response.status, allow: response.headers.get("allow") },
            ];
          }),
        ),
      ),
    };

    await writeFile(
      join(evidence, "flow-browser-results.json"),
      JSON.stringify(results, null, 2),
    );
    console.log(
      JSON.stringify(
        {
          evidence,
          chromium: results.chromium,
          profiles: Object.fromEntries(
            Object.entries(results.profiles).map(([name, value]: [string, any]) => [
              name,
              {
                edges: value.initialAudit.edges,
                collisions: value.initialAudit.edgeCollisionCount,
                endpointIntrusions:
                  value.initialAudit.endpointIntrusionCount,
                chains: value.reload.chains,
                parentDrag: {
                  descendants: value.parentDrag.descendants,
                  screenDelta: value.parentDrag.screenDelta,
                },
                childDrag: {
                  screenDelta: value.childDrag.screenDelta,
                  parentStable: value.childDrag.parentStable,
                },
              },
            ]),
          ),
          http: results.http,
        },
        null,
        2,
      ),
    );
  } finally {
    await cdp?.close();
    if (server) await new Promise<void>((resolveClose) => server!.close(() => resolveClose()));
    await rm(temp, { recursive: true, force: true });
  }
}

await main();
