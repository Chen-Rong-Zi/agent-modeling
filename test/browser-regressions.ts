import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseModel, type AuthoredModel } from "../src/model.js";
import { inspectAllPaths } from "./browser-geometry.js";

interface Probe {
  evaluate(expression: string): Promise<unknown>;
  click(selector: string): Promise<void>;
  screenshot(name: string): Promise<void>;
  fresh(model: AuthoredModel): Promise<void>;
  load(model: AuthoredModel): Promise<void>;
  reload(): Promise<void>;
  resize(width:number,height:number): Promise<void>;
}
interface Metric { scale: number; labelWidth: number; labelHeight: number; parentVisible: boolean; targetVisible: boolean; crumbs: string; box: string }

export async function checkRegressions(probe: Probe, root: string, evidence: string) {
  const { evaluate, click, screenshot, fresh, load, reload } = probe;
  const spec = await readFile(join(root, "docs/superpowers/specs/2026-12-01-system-model-design.md"), "utf8");
  const parsed = parseModel(spec.match(/```json\n([\s\S]*?)\n```/)![1]!);
  assert.ok(parsed.ok);
  const original = parsed.model;
  const observations: object[] = [];
  const inspect = async (name: string) => {
    const capture = await inspectAllPaths(evaluate, name);
    const paths = capture.paths;
    observations.push({name, ...capture});
    await screenshot(name);
    await writeFile(join(evidence, "regressions.json"), JSON.stringify(observations, null, 2));
    return paths;
  };
  const selectModule = (id: string) => click(`.module-node[data-id="${id}"] > .node-label`);
  const selectData = (id: string) => click(`.data-band[data-id="${id}"] > .data-label`);
  for (const moduleExpanded of [false, true]) for (const dataExpanded of [false, true]) {
    await fresh(original);
    if (moduleExpanded) { await selectModule("b"); await click("#refine"); }
    if (dataExpanded) { await click("#overview"); await selectData("order"); await click("#refine"); }
    await click("#overview");
    const paths = await inspect(`D01-original-${moduleExpanded}-${dataExpanded}`);
    if (moduleExpanded) {
      assert.ok(paths.some(p => p.id === "order" && (p.kind.includes("route-branch") || p.kind.includes("route-connector"))));
      const observerPath = paths.find(p => p.to === "observer");
      assert.equal(observerPath?.scope, "order-id");
      const observerReferences = paths.flatMap(p => JSON.parse(p.references) as { target?: string; scopeId: string }[]).filter(reference => reference.target === "observer");
      assert.ok(observerReferences.every(reference => reference.scopeId === "order-id"));
      await selectModule("b"); await click("#refine"); await screenshot("D01-original-focused");
    }
  }
  await fresh(original); await click("#overview");
  await selectModule("b");
  assert.match(String(await evaluate("document.querySelector('#inspector').textContent")), /model:order-demo\/module:b/);
  await click("#refine");
  assert.equal(await evaluate("!!document.querySelector('.module-node[data-id=observer]')"), true);
  await selectData("order"); await click("#refine");
  assert.equal(await evaluate("!!document.querySelector('.data-band[data-id=order-id]')"), true);
  await selectData("order-id");
  const orderIdInspector = String(await evaluate("document.querySelector('#inspector').textContent"));
  assert.match(orderIdInspector, /model:order-demo\/data:order-id/);
  assert.match(orderIdInspector, /订单号观察：订单\.订单号 \(order-id\)/);
  await screenshot("D01-order-field-selected");
  const multiple = structuredClone(original);
  const b = multiple.root.children![1]!;
  b.children!.push({ id: "second", name: "第二完整接收者", ports: [{ id: "order", direction: "in", data: "order" }] });
  b.ports![0]!.bind!.push(["second", "order"]);
  await fresh(multiple); await selectModule("b"); await click("#refine");
  let paths = await inspect("D01-multiple-receivers");
  assert.equal(new Set(paths.filter(p => p.id === "order" && p.to).map(p => p.to)).size, 3);
  assert.equal(paths.find(p => p.to === "observer")?.scope, "order-id");
  await click("#overview"); await screenshot("D01-multiple-receivers-overview");
  const both = structuredClone(multiple);
  const a = both.root.children![0]!;
  a.children = ["producer-one", "producer-two"].map(id => ({ id, name: id, ports: [{ id: "order", direction: "out", data: "order" }] }));
  a.ports![0]!.bind = a.children.map(child => [child.id, "order"]);
  await fresh(both); await selectModule("a"); await click("#refine");
  await click("#overview"); await selectModule("b"); await click("#refine");
  await click("#overview"); paths = await inspect("D01-both-sides");
  assert.equal(await evaluate("new Set([...document.querySelectorAll('.route-branch[data-id=order]')].flatMap(n=>JSON.parse(n.dataset.references).filter(r=>r.kind==='binding').map(r=>r.endpoint.join('/')))).size"), 5);
  const reversed = structuredClone(both);
  reversed.root.children!.reverse();
  await load(reversed); await click("#overview"); await inspect("D01-reversed-layout");

  for (const name of ["shared-output", "internal-through-card", "direct-through-card", "near-crossing", "adjacent-crossings", "arrow-single", "arrow-double"]) {
    const parsedFixture = parseModel(await readFile(join(root, "test/fixtures", `${name}.json`), "utf8"));
    assert.ok(parsedFixture.ok);
    await fresh(parsedFixture.model);
    if (name === "adjacent-crossings") {
      await selectModule("a"); await click("#refine"); await click("#overview");
    }
    await selectModule("b"); await click("#refine");
    if (name === "adjacent-crossings") await inspect("D04-adjacent-before-observer");
    if (name !== "shared-output" && name !== "near-crossing") { await selectModule("observer"); await click("#refine"); }
    await inspect(`D03-${name}-focused`);
    await click("#overview"); await inspect(`D03-${name}-overview`);
    if (name === "shared-output") {
      const shared = await evaluate("[...document.querySelectorAll('[data-references]')].find(n=>new Set(JSON.parse(n.dataset.references).map(r=>r.routeIndex)).size>1)?.dataset.routeEdge");
      assert.equal(typeof shared, "string");
      await click(`[data-route-edge="${shared}"]`);
      assert.match(String(await evaluate("document.querySelector('#inspector').textContent")), /record.*request|request.*record/);
    }
    await selectData("order"); await click("#refine"); await click("#overview");
    await selectData("request"); await click("#refine"); await click("#overview");
    await inspect(`D03-${name}-expanded-bands`);
    const reverseFixture = structuredClone(parsedFixture.model);
    reverseFixture.root.children!.reverse();
    await load(reverseFixture); await click("#overview"); await inspect(`D03-${name}-reversed-bands`);
  }

  const contextModel = parseModel(await readFile(join(root,"test/fixtures/context-nested.json"),"utf8"));
  assert.ok(contextModel.ok);
  await fresh(contextModel.model);
  await selectModule("b"); await click("#refine");
  await selectModule("record"); await click("#refine");
  await inspect("D06-parent-context");
  const contextScale = Number(await evaluate("document.querySelector('#canvas').getScreenCTM().a"));
  const checkContext = async (stage: string) => {
    const info = JSON.parse(String(await evaluate(`JSON.stringify((()=>{const label=document.querySelector('.context-label')??document.querySelector('.module-node[data-id=b]>.node-label'),r=label.getBoundingClientRect(),canvas=document.querySelector('#canvas').getBoundingClientRect(),panel=document.querySelector('.canvas-panel').getBoundingClientRect(),target=document.querySelector('.module-node[data-id=record]>.node-label').getBoundingClientRect(),parent=document.querySelector('.module-node[data-id=b]>rect').getBoundingClientRect();return {hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===label,labelVisible:r.x>=panel.x&&r.right<=panel.right&&r.y>=panel.y&&r.bottom<=panel.bottom,targetVisible:target.y>=canvas.y&&target.bottom<=canvas.bottom,parentBoundaryVisible:parent.left<canvas.right&&parent.right>canvas.left&&(parent.left>=canvas.left||parent.right<=canvas.right||parent.top>=canvas.top||parent.bottom<=canvas.bottom),scale:document.querySelector('#canvas').getScreenCTM().a}})())`)));
    assert.ok(info.hit&&info.labelVisible&&info.targetVisible&&info.parentBoundaryVisible,JSON.stringify(info));
    assert.ok(Math.abs(info.scale/contextScale-1)<.001, `${stage}: ${JSON.stringify({contextScale,...info})}`);
    return info;
  };
  await checkContext("initial");
  await click('.context-label');
  assert.match(String(await evaluate("document.querySelector('#inspector').textContent")),/module:b /);
  await selectModule('record');
  await reload(); await checkContext("reload"); await screenshot('D06-reloaded');
  const longParent=structuredClone(contextModel.model);
  longParent.root.children![1]!.name='订单模块父上下文名称用于验证长文本换行与完整点击区域'.repeat(3);
  await load(longParent); await checkContext("long-parent"); await screenshot('D06-long-parent');
  assert.equal(await evaluate("!!document.querySelector('.context-strip')"),true);
  await probe.resize(1200,1100); await checkContext("narrow"); await screenshot('D06-narrow-long-parent');
  await probe.resize(1600,1100);
  const reordered=structuredClone(contextModel.model);reordered.root.children!.reverse();
  await load(reordered); await checkContext("reordered"); await screenshot('D06-reordered');
  observations.push({name:'D06-context-layout',scale:contextScale,checks:'painted-shape separation, parent click, long name fallback, reload, resize, reorder'});

  const nested = structuredClone(original);
  nested.data[1]!.components = [{ id: "request-number", name: "请求订单号" }, { id: "request-amount", name: "请求金额", components: [{ id: "amount-value", name: "数值" }, { id: "amount-currency", name: "币种" }] }];
  const metric = async (target: string): Promise<Metric> => JSON.parse(String(await evaluate(`JSON.stringify((()=>{const svg=document.querySelector('#canvas'),r=svg.getBoundingClientRect(),panel=document.querySelector('.canvas-panel').getBoundingClientRect(),label=(document.querySelector('.context-label')??document.querySelector('.data-band[data-id=request] > .data-label')).getBoundingClientRect(),t=document.querySelector('.data-band[data-id="${target}"] > .data-label').getBoundingClientRect();const visible=(n,b)=>n.x>=b.x&&n.right<=b.right&&n.y>=b.y&&n.bottom<=b.bottom;return {scale:svg.getScreenCTM().a,labelWidth:label.width,labelHeight:label.height,parentVisible:visible(label,panel),targetVisible:visible(t,r),crumbs:document.querySelector('#breadcrumbs').textContent,box:svg.getAttribute('viewBox')}})())`)));
  await fresh(nested);
  const overviewScale = Number(await evaluate("document.querySelector('#canvas').getScreenCTM().a"));
  await selectData("request"); await click("#refine"); const before = await metric("request-amount"); await screenshot("D02-request-focus");
  await selectData("request-amount"); await click("#refine"); const refined = await metric("amount-currency"); await screenshot("D02-amount-focus");
  await click("#abstract"); const abstracted = await metric("request-amount"); await screenshot("D02-abstract-parent");
  observations.push({ name: "D02-screen-transform", overviewScale, before, refined, abstracted });
  await writeFile(join(evidence, "regressions.json"), JSON.stringify(observations, null, 2));
  assert.ok(before.scale > overviewScale && refined.scale > before.scale && abstracted.scale < refined.scale);
  assert.ok(refined.labelWidth > before.labelWidth && abstracted.labelWidth < refined.labelWidth);
  for (const m of [before, refined, abstracted]) assert.ok(m.parentVisible && m.targetVisible, JSON.stringify(m));
  assert.match(refined.crumbs, /支付请求.*请求金额/);
  await click("#refine");
  const beforeReload = await metric("amount-currency");
  await reload();
  assert.deepEqual(await metric("amount-currency"), beforeReload, "session reload retains screen scale and current anchor");
  const moved = structuredClone(nested);
  moved.root.children!.reverse();
  await load(moved);
  const afterReflow = await metric("amount-currency");
  assert.ok(Math.abs(afterReflow.scale/beforeReload.scale-1)<.001, `layout change preserves operation scale: ${JSON.stringify({beforeReload,afterReflow})}`);
  assert.ok(afterReflow.parentVisible && afterReflow.targetVisible, `reflow visibility: ${JSON.stringify(afterReflow)}`);
  await screenshot("D02-reflow-retains-focus");
  await click("#overview");
  assert.ok(Number(await evaluate("document.querySelector('#canvas').getScreenCTM().a")) < afterReflow.scale);
  assert.equal(await evaluate("!!document.querySelector('.data-band[data-id=amount-currency]')"), true);
  await selectModule("b");
  const moduleBefore = Number(await evaluate("document.querySelector('#canvas').getScreenCTM().a"));
  await click("#refine"); const moduleRefined = Number(await evaluate("document.querySelector('#canvas').getScreenCTM().a"));
  await screenshot("D02-module-focus");
  await click("#abstract"); const moduleAbstracted = Number(await evaluate("document.querySelector('#canvas').getScreenCTM().a"));
  assert.ok(moduleRefined > moduleBefore && moduleAbstracted < moduleRefined);
  assert.equal(await evaluate("!!document.querySelector('.data-band[data-id=amount-currency]')"), true, "module navigation preserves data refinement");
  observations.push({ name: "D02-reload-reflow-independent-module", beforeReload, afterReflow, moduleBefore, moduleRefined, moduleAbstracted });
  const moduleNested = structuredClone(original);
  const observer = moduleNested.root.children![1]!.children![1]!;
  observer.children = [{ id: "inner-observer", name: "内层观察", ports: [{ id: "id", direction: "in", data: "order-id" }] }];
  observer.ports![0]!.bind = [["inner-observer", "id"]];
  await fresh(moduleNested); await selectModule("b"); await click("#refine");
  const moduleMetric = async () => JSON.parse(String(await evaluate(`JSON.stringify((()=>{const svg=document.querySelector('#canvas'),r=svg.getBoundingClientRect(),parentLabel=document.querySelector('.context-label')??document.querySelector('.module-node[data-id=b] > .node-label'),p=parentLabel.getBoundingClientRect(),t=document.querySelector('.module-node[data-id=observer] > .node-label').getBoundingClientRect();return {scale:svg.getScreenCTM().a,labelWidth:p.width,labelHeight:p.height,parentVisible:p.y>=document.querySelector('.canvas-panel').getBoundingClientRect().y&&p.bottom<=r.bottom&&document.elementFromPoint(p.x+p.width/2,p.y+p.height/2)===parentLabel,targetVisible:t.y>=r.y&&t.bottom<=r.bottom,crumbs:document.querySelector('#breadcrumbs').textContent}})())`))) as {scale:number;labelWidth:number;labelHeight:number;parentVisible:boolean;targetVisible:boolean;crumbs:string};
  const outerModule = await moduleMetric();
  await selectModule("observer"); await click("#refine");
  const innerModule = await moduleMetric(); await screenshot("D02-nested-module-context");
  assert.ok(innerModule.scale > outerModule.scale && innerModule.labelHeight > outerModule.labelHeight);
  assert.ok(innerModule.parentVisible && innerModule.targetVisible);
  assert.match(innerModule.crumbs, /订单模块.*订单号观察/);
  await click("#abstract");
  const backModule = await moduleMetric();
  assert.ok(backModule.scale < innerModule.scale);
  observations.push({ name:"D02-nested-module", outerModule, innerModule, backModule });

  await writeFile(join(evidence, "regressions.json"), JSON.stringify(observations, null, 2));
}
