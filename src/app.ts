import { parseModel, type AuthoredModel, type ModelIndex } from "./model.js";
import { renderScene, selectionOf, retainParentLabel } from "./render.js";
import { deriveScene, formatReference, initialViewState, reconcileViewState, reduceView, type Scene, type Selection, type ViewState } from "./view.js";

interface RefreshLoopOptions {
  fetchModel: () => Promise<string>;
  onModel: (text: string, model: AuthoredModel, index: ModelIndex) => void;
  onError: (error: unknown) => void;
  onRecovered?: () => void;
  isVisible: () => boolean;
  setInterval: (callback: () => void, milliseconds: number) => number | ReturnType<typeof globalThis.setInterval>;
  clearInterval: (id: number | ReturnType<typeof globalThis.setInterval>) => void;
}

export function createRefreshLoop(options: RefreshLoopOptions) {
  let active: number | ReturnType<typeof globalThis.setInterval> | undefined;
  let pending: Promise<void> | undefined;
  let queued = false;
  let previousText: string | undefined;
  let failed = false;
  const ensureInterval = () => {
    if (active === undefined && options.isVisible()) active = options.setInterval(() => { if (options.isVisible()) void refresh(); }, 2000);
  };
  const refresh = () => {
    if (pending) { queued = true; return pending; }
    pending = (async () => {
      do {
        queued = false;
        try {
          const text = await options.fetchModel();
          if (text === previousText && failed) {
            options.onRecovered?.();
            failed = false;
          }
          if (text !== previousText) {
            const parsed = parseModel(text);
            if (!parsed.ok) throw new Error(parsed.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
            options.onModel(text, parsed.model, parsed.index);
            previousText = text;
            failed = false;
          }
        } catch (error) {
          failed = true;
          options.onError(error);
        }
      } while (queued);
    })().finally(() => {
      pending = undefined;
      ensureInterval();
    });
    return pending;
  };
  ensureInterval();
  return {
    refresh,
    visibilityChanged() {
      if (options.isVisible()) {
        ensureInterval();
        void refresh();
      } else {
        queued = false;
        if (active !== undefined) options.clearInterval(active);
        active = undefined;
      }
    },
    stop() {
      if (active !== undefined) options.clearInterval(active);
      active = undefined;
    },
  };
}

const storageKey = "system-model-viewer:view";
function restoreView(storage: Storage): ViewState {
  try {
    const saved = JSON.parse(storage.getItem(storageKey) ?? "null");
    if (!saved || typeof saved !== "object") return initialViewState();
    const selection: Selection | undefined = saved.selection?.kind === "module" || saved.selection?.kind === "data" ? saved.selection : undefined;
    return {
      expandedModules: new Set(Array.isArray(saved.expandedModules) ? saved.expandedModules.filter((id: unknown) => typeof id === "string") : []),
      expandedData: new Set(Array.isArray(saved.expandedData) ? saved.expandedData.filter((id: unknown) => typeof id === "string") : []),
      ...(typeof saved.focus === "string" ? { focus: saved.focus } : {}),
      ...(typeof saved.dataFocus === "string" ? { dataFocus: saved.dataFocus } : {}),
      ...(selection ? { selection } : {}),
    };
  } catch { return initialViewState(); }
}
export function persistViewState(storage: Storage, state: ViewState) {
  storage.setItem(storageKey, JSON.stringify({ expandedModules: [...state.expandedModules], expandedData: [...state.expandedData], ...(state.focus === undefined ? {} : { focus: state.focus }), ...(state.dataFocus === undefined ? {} : { dataFocus: state.dataFocus }), ...(state.selection === undefined ? {} : { selection: state.selection }) }));
}

function findModule(scene: Scene, id: string): Scene["modules"][number] | undefined {
  for (const item of scene.modules) {
    if (item.id === id) return item;
    const child = findModule({ ...scene, modules: item.children }, id);
    if (child) return child;
  }
}
function findBand(scene: Scene, id: string): Scene["data"][number] | undefined {
  for (const item of scene.data) {
    if (item.id === id) return item;
    const child = findBand({ ...scene, data: item.children }, id);
    if (child) return child;
  }
}
export function parentDataContext(id: string, index: ModelIndex) {
  return index.dataElements.get(id)?.parentId;
}

export function cameraFor(scene: Scene, view: ViewState, dataContextId?: string, viewport?: { width: number; height: number; scale: number }): string | undefined {
  const frame = (target: { x: number; y: number; width: number; height: number }, context: { x: number; y: number; width: number; height: number }, padding: number) => {
    if (!viewport) return `${Math.max(0, context.x - padding)} ${Math.max(0, context.y - padding)} ${context.width + padding * 2} ${Math.max(180, context.height + padding * 2)}`;
    const width = viewport.width / viewport.scale;
    const height = viewport.height / viewport.scale;
    // Keep the parent's title and the target together when they fit. Recompute
    // coordinates after layout; the operation's screen scale stays unchanged.
    const x = context.width + padding * 2 <= width ? context.x + context.width / 2 - width / 2 : Math.min(target.x - 12, Math.max(context.x - padding, target.x + target.width / 2 - width / 2));
    const y = context.height + padding * 2 <= height ? context.y + context.height / 2 - height / 2 : Math.min(target.y - 64, Math.max(context.y - padding, target.y + target.height / 2 - height / 2));
    return `${x} ${y} ${width} ${height}`;
  };
  const dataId = dataContextId ?? view.dataFocus;
  if (dataId) {
    const band = findBand(scene, dataId);
    if (band) {
      const parent = band.parentId ? findBand(scene, band.parentId) : undefined;
      const context = parent ?? band;
      const padding = parent ? 24 : 64;
      return frame(band, context, padding);
    }
  }
  if (view.focus) {
    const module = findModule(scene, view.focus);
    if (module) {
      const bounds = { ...module, y: module.y + 48 };
      const parentOf = (items: Scene["modules"]): Scene["modules"][number] | undefined => {
        for (const item of items) {
          if (item.children.some(child => child.id === module.id)) return item;
          const parent = parentOf(item.children);
          if (parent) return parent;
        }
      };
      const parent = parentOf(scene.modules);
      return frame(bounds, parent ? { ...parent, y: parent.y + 48 } : bounds, 28);
    }
  }
}

function start() {
  const doc = document;
  const canvas = doc.querySelector<SVGSVGElement>("#canvas")!;
  const inspector = doc.querySelector<HTMLElement>("#inspector")!;
  const status = doc.querySelector<HTMLElement>("#status")!;
  const crumbs = doc.querySelector<HTMLElement>("#breadcrumbs")!;
  const refine = doc.querySelector<HTMLButtonElement>("#refine")!;
  const abstract = doc.querySelector<HTMLButtonElement>("#abstract")!;
  const storage = window.sessionStorage;
  let view = restoreView(storage);
  let cameraReset = !view.focus && !view.selection;
  let cameraDataId = view.selection?.kind === "data" && view.expandedData.has(view.selection.id) ? view.selection.id : undefined;
  const savedScale = Number(storage.getItem(`${storageKey}:scale`));
  let cameraScale = (view.focus || view.dataFocus) && savedScale > 0 && Number.isFinite(savedScale) ? savedScale : undefined;
  let pan = { x: 0, y: 0 };
  let dragStart: { x: number; y: number; panX: number; panY: number } | undefined;
  let dragging = false;
  let suppressClick = false;
  let inspectorCollapsed = false;
  const withPan = (camera: string | undefined) => {
    if (!camera || (!pan.x && !pan.y)) return camera;
    const values = camera.split(" ").map(Number);
    if (values.length !== 4 || values.some(value => !Number.isFinite(value))) return camera;
    values[0] += pan.x; values[1] += pan.y;
    return values.join(" ");
  };
  let current: { model: AuthoredModel; index: ModelIndex; text: string; scene: Scene } | undefined;
  const paint = (model: AuthoredModel, index: ModelIndex, next: ViewState) => {
    const scene = deriveScene(model, next);
    renderScene(canvas, inspector, scene, model, index, cameraReset ? undefined : withPan(cameraFor(scene, next, cameraDataId, cameraScale ? { width: canvas.clientWidth, height: canvas.clientHeight, scale: cameraScale } : undefined)));
    if (cameraReset && (pan.x || pan.y)) {
      const overview = canvas.getAttribute("viewBox");
      if (overview) canvas.setAttribute("viewBox", withPan(overview) ?? overview);
    }
    const applyCurrentCamera = () => {
      if (cameraReset || !cameraScale) return;
      const camera = cameraFor(scene, next, cameraDataId, { width: canvas.clientWidth, height: canvas.clientHeight, scale: cameraScale });
      if (camera) canvas.setAttribute("viewBox", withPan(camera) ?? camera);
    };
    applyCurrentCamera();
    retainParentLabel(canvas, scene);
    if (canvas.closest(".canvas-panel")?.querySelector(".context-strip")) {
      applyCurrentCamera();
      const contextLabel = canvas.closest(".canvas-panel")?.querySelector<HTMLElement>(".context-strip .context-label");
      if (contextLabel) contextLabel.style.fontSize = `${18 * (canvas.getScreenCTM()?.a ?? 1)}px`;
    }
    view = next;
    const list = doc.createElement("ol");
    for (const crumb of scene.breadcrumbs) {
      const item = doc.createElement("li");
      const button = doc.createElement("button");
      button.textContent = crumb.name;
      button.addEventListener("click", () => {
        if (crumb.id === model.root.id) navigate({ type: "overview" });
        else if (crumb.kind === "data") navigate({ type: "refine-data", id: crumb.id });
        else navigate({ type: "focus", id: crumb.id });
      });
      item.append(button);
      list.append(item);
    }
    crumbs.replaceChildren(list);
    const selection = next.selection;
    refine.disabled = !selection || (selection.kind === "module" ? !(index.modules.get(selection.id)?.children?.length) : !(index.dataElements.get(selection.id)?.element.components?.length));
    refine.hidden = refine.disabled;
    abstract.disabled = !selection || (selection.kind === "module" ? !next.expandedModules.has(selection.id) : !next.expandedData.has(selection.id));
  };
  const loop = createRefreshLoop({
    fetchModel: async () => {
      const response = await fetch("/model", { cache: "no-store" });
      if (!response.ok) throw new Error(`模型请求失败 (${response.status})`);
      return response.text();
    },
    onModel: (text, model, index) => {
      let next = current ? reconcileViewState(view, current.model, model) : view;
      if (!current) {
        next = { ...next,
          expandedModules: new Set([...next.expandedModules].filter((id) => index.modules.has(id))),
          expandedData: new Set([...next.expandedData].filter((id) => index.dataElements.has(id))),
          ...(next.focus && index.modules.has(next.focus) ? {} : { focus: undefined }),
          ...(next.selection && (next.selection.kind === "module" ? index.modules.has(next.selection.id) : index.dataElements.has(next.selection.id)) ? {} : { selection: undefined }),
        };
      }
      if (next.selection) { cameraReset = false; cameraDataId = next.dataFocus; }
      if (cameraDataId && !index.dataElements.has(cameraDataId)) cameraDataId = undefined;
      paint(model, index, next);
      current = { model, index, text, scene: deriveScene(model, next) };
      persistViewState(storage, next);
      status.textContent = next.notice ?? "已更新 · 只读浏览";
      status.dataset.state = "ready";
    },
    onRecovered: () => {
      status.textContent = "已恢复 · 只读浏览";
      status.dataset.state = "ready";
    },
    onError: (error) => {
      status.textContent = current ? `更新失败，保留上次有效视图：${error instanceof Error ? error.message : String(error)}` : `无法加载有效模型：${error instanceof Error ? error.message : String(error)}`;
      status.dataset.state = "error";
    },
    isVisible: () => doc.visibilityState === "visible",
    setInterval: (callback, ms) => globalThis.setInterval(callback, ms),
    clearInterval: (id) => globalThis.clearInterval(id),
  });
  const selected = () => view.selection;
  const navigate = (action: Parameters<typeof reduceView>[1]) => {
    if (!current) return;
    const next = reduceView(view, action, current.model);
    const oldScale = canvas.getScreenCTM()?.a;
    if (oldScale && (action.type === "refine-data" || action.type === "refine-module")) {
      const alreadyFocused = action.type === "refine-data" ? view.dataFocus === action.id && view.expandedData.has(action.id) : !view.dataFocus && view.focus === action.id && view.expandedModules.has(action.id);
      const toAncestor = action.type === "refine-data" && view.dataFocus !== action.id && Boolean(view.dataFocus && current.index.dataScopes.get(action.id)?.has(view.dataFocus));
      if (toAncestor) cameraScale = oldScale / 1.25;
      else if (!alreadyFocused) {
        const dataId = action.type === "refine-data" ? action.id : undefined;
        const focused = cameraFor(deriveScene(current.model, next), next, dataId)?.split(" ").map(Number);
        const fit = focused ? Math.min(canvas.clientWidth / focused[2]!, canvas.clientHeight / focused[3]!) : oldScale;
        cameraScale = Math.max(oldScale * 1.25, fit / 1.5);
      }
    } else if (oldScale && (action.type === "abstract-data" || action.type === "abstract-module")) cameraScale = oldScale / 1.25;
    else if (action.type === "focus" && oldScale && view.focus && current.index.ancestors.get(view.focus)?.includes(action.id)) cameraScale = oldScale / 1.25;
    else if (action.type === "overview") cameraScale = undefined;
    if (cameraScale) storage.setItem(`${storageKey}:scale`, String(cameraScale));
    else storage.removeItem(`${storageKey}:scale`);
    if (view.notice && status.dataset.state === "ready") status.textContent = "已更新 · 只读浏览";
    if (action.type === "overview") { cameraReset = true; cameraDataId = undefined; pan = { x: 0, y: 0 }; }
    else if (action.type === "refine-data") { cameraReset = false; cameraDataId = action.id; }
    else if (action.type === "abstract-data") { cameraReset = false; cameraDataId = parentDataContext(action.id, current.index); }
    else if (action.type === "refine-module" || action.type === "abstract-module" || action.type === "focus") { cameraReset = false; cameraDataId = undefined; }
    paint(current.model, current.index, next);
    current = { ...current, scene: deriveScene(current.model, next) };
    persistViewState(storage, next);
  };
  const scenePanel = canvas.closest(".canvas-panel") ?? canvas;
  const canvasScroll = canvas.closest<HTMLElement>(".canvas-scroll");
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || (event.target as Element).closest("[data-kind]")) return;
    dragStart = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
    dragging = false;
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!dragStart) return;
    const dx = event.clientX - dragStart.x, dy = event.clientY - dragStart.y;
    if (!dragging && Math.hypot(dx, dy) < 6) return;
    dragging = true; suppressClick = true;
    if (!canvas.hasPointerCapture(event.pointerId)) canvas.setPointerCapture(event.pointerId);
    const scale = canvas.getScreenCTM()?.a || 1;
    pan = { x: dragStart.panX - dx / scale, y: dragStart.panY - dy / scale };
    canvasScroll?.classList.add("dragging");
    if (current) paint(current.model, current.index, view);
  });
  const finishPointer = (event: PointerEvent) => {
    if (!dragStart) return;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    dragStart = undefined; dragging = false; canvasScroll?.classList.remove("dragging");
    if (suppressClick) queueMicrotask(() => { suppressClick = false; });
  };
  canvas.addEventListener("pointerup", finishPointer);
  canvas.addEventListener("pointercancel", finishPointer);
  scenePanel.addEventListener("click", (event) => {
    if (suppressClick) { event.preventDefault(); event.stopPropagation(); return; }
    const target = (event.target as Element).closest("[data-kind]");
    if (!target) return;
    const selection = selectionOf(target);
    if (selection) navigate({ type: "select", selection });
  });
  scenePanel.addEventListener("keydown", (event) => {
    if (!(event instanceof KeyboardEvent)) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = (event.target as Element).closest("[data-kind]");
    const selection = target && selectionOf(target);
    if (selection) { event.preventDefault(); navigate({ type: "select", selection }); }
  });
  refine.addEventListener("click", () => {
    const selection = selected();
    if (!selection) return;
    navigate(selection.kind === "module" ? { type: "refine-module", id: selection.id } : { type: "refine-data", id: selection.id });

  });
  abstract.addEventListener("click", () => {
    const selection = selected();
    if (!selection) return;
    navigate(selection.kind === "module" ? { type: "abstract-module", id: selection.id } : { type: "abstract-data", id: selection.id });
  });
  doc.querySelector<HTMLButtonElement>("#overview")!.addEventListener("click", () => {
    if (!current) return;
    const next = reduceView(view, { type: "overview" });
    cameraReset = true;
    cameraDataId = undefined;
    pan = { x: 0, y: 0 };
    cameraScale = undefined;
    storage.removeItem(`${storageKey}:scale`);
    paint(current.model, current.index, next);
    persistViewState(storage, next);
  });
  doc.querySelector<HTMLButtonElement>("#refresh")!.addEventListener("click", () => { void loop.refresh(); });
  const inspectorPanel = doc.querySelector<HTMLElement>(".inspector-panel")!;
  doc.querySelector<HTMLButtonElement>("#toggle-inspector")!.addEventListener("click", (event) => {
    inspectorCollapsed = !inspectorCollapsed;
    inspectorPanel.classList.toggle("collapsed", inspectorCollapsed);
    const button = event.currentTarget as HTMLButtonElement;
    button.textContent = inspectorCollapsed ? "展开检查面板" : "收起检查面板";
    button.setAttribute("aria-expanded", String(!inspectorCollapsed));
  });
  doc.querySelector<HTMLButtonElement>("#copy-reference")!.addEventListener("click", async () => {
    if (current && view.selection) {
      await navigator.clipboard.writeText(formatReference(current.model, view.selection));
      status.textContent = "已复制稳定引用";
    }
  });
  doc.addEventListener("visibilitychange", () => loop.visibilityChanged());
  window.addEventListener("resize", () => {
    if (current) paint(current.model, current.index, view);
  });
  void loop.refresh();
}

if (typeof document !== "undefined") start();
