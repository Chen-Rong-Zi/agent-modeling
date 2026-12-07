import type { ModelIndex, AuthoredModel } from "./model.js";
import { paint } from "./paint.js";
import { formatReference, type Scene, type SceneDataBand, type SceneEndpoint, type SceneModule, type Selection } from "./view.js";

const svgNS = "http://www.w3.org/2000/svg";
const el = <K extends keyof SVGElementTagNameMap>(document: Document, name: K, attrs: Record<string, string> = {}, text?: string) => {
  const node = document.createElementNS(svgNS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
};
const text = (document: Document, x: number, y: number, value: string, className = "") => el(document, "text", { x: String(x), y: String(y), class: className }, value);

export function renderScene(canvas: SVGSVGElement, inspector: HTMLElement, scene: Scene, model: AuthoredModel, index: ModelIndex, camera?: string) {
  const document = canvas.ownerDocument;
  const root = el(document, "g");
  const defs = el(document, "defs");
  const marker = el(document, "marker", { id: "arrow", viewBox: "0 0 10 10", refX: String(paint.arrowRef*10), refY: "5", markerUnits: "userSpaceOnUse", markerWidth: String(paint.arrowSize), markerHeight: String(paint.arrowSize), orient: "auto" });
  marker.append(el(document, "path", { d: "M 0 0 L 10 5 L 0 10 z", class: "arrowhead" }));
  defs.append(marker);
  root.append(defs);
  const moduleNodes = new Map<string, SceneModule>();
  const indexModules = (item: SceneModule) => { moduleNodes.set(item.id, item); item.children.forEach(indexModules); };
  scene.modules.forEach(indexModules);
  const branchGroup = el(document, "g");
  const addModule = (item: SceneModule, parentId = model.root.id) => {
    moduleNodes.set(item.id, item);
    const group = el(document, "g", { class: `module-node${scene.selection?.kind === "module" && scene.selection.id === item.id ? " selected" : ""}`, "data-kind": "module", "data-id": item.id, "data-occurrence": `module:${item.id}`, "data-parent": parentId, tabindex: "0", role: "button", "aria-label": item.name });
    group.append(el(document, "rect", { x: String(item.x), y: String(item.y + 48), width: String(item.width), height: String(Math.max(76, item.height)), rx: "8", class: item.children.length ? "module-boundary" : "module-box" }));
    const labelX = (item.children[0]?.x ?? item.x) + 14;
    group.append(text(document, labelX, item.y + 76, item.name, "node-label"));
    if (item.children.length) group.append(text(document, (item.children[0] ? item.children[0].x + item.children[0].width : item.x + item.width) - 14, item.y + 76, "−", "node-action"));
    group.append(text(document, labelX, item.y + 101, "模块", "node-meta"));
    root.append(group);
    item.children.forEach(child => addModule(child, item.id));
  };
  const endpointAttrs = (endpoint: SceneEndpoint, occurrence: string): Record<string, string> => ({
    "data-kind": "endpoint", "data-id": endpoint.moduleId, "data-scope": endpoint.scopeId,
    "data-module": endpoint.original[0], "data-port": endpoint.original[1], "data-occurrence": occurrence, tabindex: "0",
  });
  const endpoints = new Set<string>();
  const drawEndpoint = (endpoint: SceneEndpoint, occurrence: string) => {
    const point = endpoint.point;
    const module = moduleNodes.get(endpoint.moduleId);
    if (!point || !module) return;
    const key = `${point.x}/${point.y}/${endpoint.scopeId}`;
    if (!endpoints.has(key)) {
      endpoints.add(key);
      branchGroup.append(el(document, "circle", { cx: String(point.x), cy: String(point.y), r: String(paint.portRadius), class: endpoint.unresolved ? "port unresolved" : "port", ...endpointAttrs(endpoint, occurrence) }));
      if (endpoint.unresolved) branchGroup.append(text(document, (module.children[0]?.x ?? module.x) + 14, module.y + 119, "内部承接未说明", "port-label"));
      if (index.dataElements.get(endpoint.scopeId)?.parentId) {
        const full = `仅${dataPath(index, endpoint.scopeId)}`;
        const available = (module.children[0]?.width ?? module.width) - 28;
        let short = "", width = 0;
        for (const char of full) {
          const advance = char.charCodeAt(0) > 255 ? 11 : 7;
          if (width + advance > available - 14) { short += "…"; break; }
          short += char; width += advance;
        }
        const label = text(document, (module.children[0]?.x ?? module.x) + 14, module.y + 119, short, "port-label");
        if (short !== full) label.append(el(document, "title", {}, full));
        label.setAttribute("data-id", module.id);
        branchGroup.append(label);
      }
    }
    endpoint.branches.forEach((child, i) => drawEndpoint(child, `${occurrence}.branch${i}`));
  };
  scene.modules.forEach(item => addModule(item));
  const geometry = scene.geometry;
  if (!geometry) throw new Error("Scene has no planned route geometry");
  const edgeGroup = el(document, "g");
  const ordered = [...geometry.edges].sort((a, b) => Number(a.a.y === a.b.y) - Number(b.a.y === b.b.y));
  for (const [edgeIndex, edge] of ordered.entries()) {
    const underpasses = edge.a.x === edge.b.x ? geometry.crossings.filter(p => p.underFlow === edge.flowId && p.x === edge.a.x && p.y >= Math.min(edge.a.y,edge.b.y) && p.y <= Math.max(edge.a.y,edge.b.y)) : [];
    const maskId = `route-mask-${edgeIndex}`;
    if (underpasses.length) {
      const mask = el(document, "mask", { id: maskId, maskUnits: "userSpaceOnUse", x: String(edge.a.x-8), y: String(Math.min(edge.a.y,edge.b.y)-8), width: "16", height: String(Math.abs(edge.a.y-edge.b.y)+16), style: "mask-type:luminance" });
      mask.append(el(document,"rect",{x:String(edge.a.x-8),y:String(Math.min(edge.a.y,edge.b.y)-8),width:"16",height:String(Math.abs(edge.a.y-edge.b.y)+16),fill:"white"}));
      for (const point of underpasses) mask.append(el(document, "path", {d:`M ${point.x-4} ${point.y} H ${point.x+4}`,class:"route-crossing-gap",style:`stroke:black;stroke-width:${paint.gapWidth}`, "data-under-edge":String(edgeIndex),"data-under-flow":edge.flowId,"data-over-flow":point.overFlow}));
      defs.append(mask);
    }
    const owner = edge.references[0]!;
    const d = `M ${edge.a.x} ${edge.a.y} ${edge.a.x === edge.b.x ? `V ${edge.b.y}` : `H ${edge.b.x}`}`;
    const targets = edge.references.filter(ref => {
      const box = ref.target && moduleNodes.get(ref.target);
      return box && (edge.b.x === box.x || edge.b.x === box.x + box.width) && edge.b.y > box.y + 48 && edge.b.y < box.y + box.height + 48;
    });
    const kind = edge.references.some(ref => ref.kind === "binding") ? "route-branch" : "route-connector";
    const attrs = { d, ...(underpasses.length ? {mask:`url(#${maskId})`} : {}), class: `route ${kind}`, "data-route-edge": String(edgeIndex), "data-route-data": edge.dataId, "data-flow": edge.flowId, "data-region": edge.regionId,
      "data-kind": "route-branch", "data-id": edge.dataId, "data-scope": owner.scopeId, "data-module": owner.endpoint[0], "data-port": owner.endpoint[1],
      "data-occurrence": `route:${owner.routeIndex}`, "data-references": JSON.stringify(edge.references), ...(targets[0]?.target ? { "data-to": targets[0].target } : {}),
      ...(edge.arrow ? { "marker-end": "url(#arrow)" } : {}), tabindex: "0" };
    edgeGroup.append(el(document, "path", attrs));
  }
  geometry.junctions.forEach(({ x, y }) => edgeGroup.append(el(document, "circle", { cx: String(x), cy: String(y), r: "4", class: "route-junction" })));
  scene.routes.forEach((route, i) => {
    [...route.fromChain, ...route.toChains.flat()].forEach(endpoint => drawEndpoint(endpoint, `route:${i}`));
  });
  root.append(edgeGroup, branchGroup);
  const addBand = (band: SceneDataBand, parent: SVGElement, reverse = false, transmitted = false) => {
    if (band.routeIndex !== undefined) {
      transmitted = true;
      const route = scene.routes[band.routeIndex];
      if (route) reverse = (route.from.point?.dockX ?? 0) > (route.to[0]?.point?.dockX ?? 0);
    }
    const group = el(document, "g", { class: `data-band${scene.selection?.kind === "data" && scene.selection.id === band.id ? " selected" : ""}`, "data-kind": "data", "data-id": band.id, "data-occurrence": band.occurrence, tabindex: "0", role: "button", "aria-label": band.name });
    group.append(el(document, "rect", { x: String(band.x), y: String(band.y), width: String(band.width), height: String(Math.max(42, band.height)), rx: "6", class: band.expanded ? (band.parentId ? "data-child" : "data-root") : "data-hit" }));
    if (!band.expanded) group.append(el(document, "path", { d: reverse ? `M ${band.x + band.width} ${band.y + 35} H ${band.x}` : `M ${band.x} ${band.y + 35} H ${band.x + band.width}`, class: band.routeIndex === undefined ? (transmitted ? "component-line" : "structure-line") : "route", ...(transmitted ? { "marker-end": "url(#arrow)" } : {}), "data-kind": "data", "data-id": band.id, ...(transmitted ? { "data-route-edge": `band:${band.occurrence}`, "data-route-data": band.id, "data-scope": band.id, "data-occurrence": band.occurrence, "data-flow": scene.routes[Number(band.occurrence.match(/^route:(\d+)/)?.[1])]?.flowId ?? "", "data-region": scene.routes[Number(band.occurrence.match(/^route:(\d+)/)?.[1])]?.regionId ?? "" } : {}) }));
    group.append(text(document, band.x + 12, band.y + 24, band.name, "data-label"));
    if (band.expanded) group.append(text(document, band.x + 12, band.y + 44, "已描述部分 · 外框表示包含", "node-meta"));
    if (band.routeIndex === undefined && !band.parentId) group.append(text(document, band.x + 12, band.y + 55, "暂无可见显式路线", "node-meta"));
    if (findData(model.data, band.id)?.components?.length) group.append(text(document, band.x + band.width - 14, band.y + 27, band.expanded ? "−" : "+", "node-action"));
    parent.append(group);
    band.children.forEach((child) => addBand(child, group, reverse, transmitted));
  };
  const dataGroup = el(document, "g");
  scene.data.forEach((band) => addBand(band, dataGroup));
  root.append(dataGroup);

  canvas.replaceChildren(root);
  canvas.setAttribute("viewBox", camera ?? overviewBox(scene));
  renderInspector(inspector, scene, model, index);
}

function overviewBox(scene: Scene) {
  const moduleWidth = scene.modules.reduce((max, item) => Math.max(max, item.x + item.width), 500);
  const dataWidth = scene.data.reduce((max, item) => Math.max(max, item.x + item.width), 500);
  const height = Math.max(400, ...scene.modules.map((item) => item.y + item.height + 150), ...scene.data.map((item) => item.y + item.height + 32));
  return `0 0 ${Math.max(moduleWidth, dataWidth) + 40} ${height}`;
}

function renderInspector(target: HTMLElement, scene: Scene, model: AuthoredModel, index: ModelIndex) {
  target.replaceChildren();
  const selection = scene.selection;
  if (!selection) {
    addLine(target, "选择一个模块或数据项查看明确范围。", "");
    return;
  }
  const name = selection.kind === "module" ? index.modules.get(selection.id)?.name : index.dataElements.get(selection.id)?.element.name;
  addLine(target, name ?? selection.id, formatReference(model, selection));
  if (selection.kind === "data" && selection.endpoint) {
    addLine(target, "原始端点", `${selection.endpoint[0]} / ${selection.endpoint[1]}`);
    addLine(target, "明确范围", `${dataPath(index, selection.id)} (${selection.id})`);
  }
  if (selection.kind === "module") {
    const module = index.modules.get(selection.id);
    const access = index.moduleAccess.get(selection.id);
    addLine(target, "说明", module?.description ?? "未说明");
    addLine(target, "内部细节", module?.children?.length ? "已描述部分" : "暂无已描述细节");
    addList(target, "输入", [...(access?.inputs ?? [])].map((id) => dataPath(index, id)));
    addList(target, "输出", [...(access?.outputs ?? [])].map((id) => dataPath(index, id)));
    addList(target, "变化", (module?.changes ?? []).map((change) => `${dataPath(index, change.on)} → ${dataPath(index, change.target)}：${change.text}`));
    addList(target, "血缘", (module?.lineage ?? []).map((lineage) => `${dataPath(index, lineage.from)} → ${dataPath(index, lineage.to)}`));
  } else {
    const entry = index.dataElements.get(selection.id);
    addLine(target, "说明", entry?.element.description ?? "未说明");
    addLine(target, "结构", entry?.element.components?.length ? "已描述部分" : "暂无已描述细节");
    if (entry?.parentId) addLine(target, "所属数据", formatReference(model, { kind: "data", id: entry.parentId }));
    const flows = scene.routes.filter((route) => route.dataId === selection.id || index.dataScopes.get(route.dataId)?.has(selection.id));
    const describe = (endpoint: SceneEndpoint): string => {
      const port = index.ports.get(`${endpoint.original[0]}\0${endpoint.original[1]}`)?.port;
      const name = index.modules.get(endpoint.original[0])?.name ?? endpoint.original[0];
      const bindings = port?.bind?.map(([moduleId, portId]) => {
        const bound = index.ports.get(`${moduleId}\0${portId}`)?.port;
        return `${index.modules.get(moduleId)?.name ?? moduleId}：${dataPath(index, bound?.data ?? endpoint.scopeId)} (${bound?.data ?? endpoint.scopeId})`;
      });
      return `${name} [${endpoint.original.join("/")}]：${dataPath(index, endpoint.scopeId)} (${endpoint.scopeId})${bindings?.length ? `；明确绑定 ${bindings.join("、")}` : ""}`;
    };
    addList(target, "当前流向", flows.map(route => `${describe(route.from)} → ${route.to.map(describe).join("；")}`));
    const changes = [...index.modules.values()].flatMap(module => (module.changes ?? []).filter(change => change.target === selection.id).map(change => `${module.name}：${change.text}`));
    addList(target, "状态影响", changes);
    addList(target, "包含", (entry?.element.components ?? []).map((child) => child.name));
  }
}

function addLine(target: HTMLElement, label: string, value: string) {
  const p = target.ownerDocument.createElement("p");
  const strong = target.ownerDocument.createElement("strong");
  strong.textContent = label;
  const body = target.ownerDocument.createElement("span");
  body.textContent = value;
  p.append(strong, body);
  target.append(p);
}
function addList(target: HTMLElement, label: string, values: string[]) {
  if (!values.length) { addLine(target, label, "未说明"); return; }
  addLine(target, label, values.join(" · "));
}
function dataPath(index: ModelIndex, id: string): string {
  const names: string[] = [];
  let current: string | undefined = id;
  while (current !== undefined) {
    const entry = index.dataElements.get(current);
    if (!entry) break;
    names.unshift(entry.element.name);
    current = entry.parentId;
  }
  return names.join(".") || id;
}
function findData(items: AuthoredModel["data"], id: string): AuthoredModel["data"][number] | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    const child = findData(item.components ?? [], id);
    if (child) return child;
  }
  return undefined;
}

export function selectionOf(target: Element): Selection | undefined {
  const kind = target.getAttribute("data-kind");
  const id = target.getAttribute("data-id");
  if (kind === "endpoint" || kind === "route-branch") {
    const scope = target.getAttribute("data-scope");
    const moduleId = target.getAttribute("data-module");
    const portId = target.getAttribute("data-port");
    if (scope && moduleId && portId) return { kind: "data", id: scope, endpoint: [moduleId, portId] };
  }
  if (kind === "route" && id) return { kind: "data", id };
  return id && (kind === "module" || kind === "data") ? { kind, id } : undefined;
}

// A focused detail can be taller than its viewport. Keep its immediate parent
// named on the still-visible containing frame without changing screen scale.
export function retainParentLabel(canvas: SVGSVGElement, scene: Scene) {
  canvas.closest(".canvas-panel")?.querySelector(".context-strip")?.remove();
  const parent = scene.breadcrumbs.at(-2);
  if (!parent) return;
  const selector = parent.kind === "data" ? ".data-band" : ".module-node";
  const group = [...canvas.querySelectorAll<SVGGElement>(selector)].find(node => node.dataset.id === parent.id);
  const label = group?.querySelector<SVGTextElement>(":scope > .data-label,:scope > .node-label");
  if (!group || !label) return;
  const frame = canvas.viewBox.baseVal;
  const box = label.getBBox();
  if (box.y >= frame.y && box.y + box.height <= frame.y + frame.height && box.x >= frame.x && box.x + box.width <= frame.x + frame.width) return;
  const x = frame.x + 16;
  const y = frame.y + 28;
  const context = el(canvas.ownerDocument, "g", { "data-kind": parent.kind ?? "module", "data-id": parent.id, tabindex: "0", role: "button", "aria-label": `上层：${parent.name}` });
  const labelCopy = text(canvas.ownerDocument, x, y, `上层：${parent.name}`, "node-label context-label");
  context.append(labelCopy);
  canvas.firstElementChild?.append(context);
  const bounds = labelCopy.getBBox();
  const width = bounds.width + 12, height = bounds.height + 8;
  const obstacles = [...canvas.querySelectorAll<SVGGraphicsElement>("[data-route-edge],circle.port,.route-junction,.module-node>rect,.data-band>rect,text")]
    .filter(node => node !== labelCopy)
    .map(node => {
      const b = node.getBBox();
      const margin = node.hasAttribute("marker-end") ? paint.arrowSize : 4;
      return {x:b.x-margin,y:b.y-margin,width:b.width+margin*2,height:b.height+margin*2};
    });
  // Reserve the complete painted and clickable label rectangle, not only its text.
  for (let top=frame.y+12; top+height<=frame.y+frame.height-12; top+=32) {
    for (let left=frame.x+12; left+width<=frame.x+frame.width-12; left+=32) {
      if (obstacles.some(b=>left<b.x+b.width&&left+width>b.x&&top<b.y+b.height&&top+height>b.y)) continue;
      context.setAttribute("transform",`translate(${left-(bounds.x-6)} ${top-(bounds.y-4)})`);
      context.prepend(el(canvas.ownerDocument, "rect", {x:String(bounds.x-6),y:String(bounds.y-4),width:String(width),height:String(height),rx:"3",class:"context-label-background"}));
      return;
    }
  }
  // An occupied viewport gets its own layout row; it never covers the scene.
  context.remove();
  const strip = canvas.ownerDocument.createElement("div");
  strip.className = "context-strip";
  const button = canvas.ownerDocument.createElement("button");
  button.className = "context-label";
  button.textContent = `上层：${parent.name}`;
  button.dataset.kind = parent.kind ?? "module";
  button.dataset.id = parent.id;
  button.style.fontSize = `${18*(canvas.getScreenCTM()?.a ?? 1)}px`;
  strip.append(button);
  canvas.closest(".canvas-scroll")?.before(strip);
}
