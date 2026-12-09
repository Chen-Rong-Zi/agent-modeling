import { parseModel, type AuthoredModel, type ModelIndex } from "./model.js";
import {
  initialViewState,
  type Scene,
  type Selection,
  type ViewState,
} from "./view.js";

interface RefreshLoopOptions {
  fetchModel: () => Promise<string>;
  onModel: (text: string, model: AuthoredModel, index: ModelIndex) => void;
  onError: (error: unknown) => void;
  onRecovered?: () => void;
  onTrace?: (name: string, phase: string, detail?: Record<string, unknown>) => void;
  isVisible: () => boolean;
  setInterval: (callback: () => void, milliseconds: number) => number | ReturnType<typeof globalThis.setInterval>;
  clearInterval: (id: number | ReturnType<typeof globalThis.setInterval>) => void;
  intervalMs?: number;
}

export function createRefreshLoop(options: RefreshLoopOptions) {
  let active: number | ReturnType<typeof globalThis.setInterval> | undefined;
  let pending: Promise<void> | undefined;
  let queued = false;
  let previousText: string | undefined;
  let failed = false;
  let paused = false;
  let generation = 0;
  const intervalMs = options.intervalMs ?? 2000;
  const clearActive = () => {
    if (active !== undefined) options.clearInterval(active);
    active = undefined;
  };
  const ensureInterval = () => {
    if (intervalMs > 0 && !paused && active === undefined && options.isVisible()) {
      active = options.setInterval(() => {
        if (!paused && options.isVisible()) void refresh();
      }, intervalMs);
    }
  };
  const refresh = () => {
    if (paused) return Promise.resolve();
    if (pending) {
      queued = true;
      return pending;
    }
    pending = (async () => {
      do {
        queued = false;
        if (paused) break;
        const requestGeneration = generation;
        try {
          let text: string;
          try {
            text = await options.fetchModel();
          } catch (error) {
            if (paused || requestGeneration !== generation) continue;
            options.onTrace?.("fetch", "error");
            throw error;
          }
          if (paused || requestGeneration !== generation) continue;
          options.onTrace?.("fetch", "ok", { bytes: text.length });
          options.onTrace?.("previousText", text === previousText ? "same" : "new");
          if (text === previousText && failed) {
            options.onRecovered?.();
            failed = false;
          }
          if (text !== previousText) {
            const parsed = parseModel(text);
            if (!parsed.ok) {
              options.onTrace?.("parse", "error", { issues: parsed.issues.length });
              throw new Error(
                parsed.issues
                  .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
                  .join("; "),
              );
            }
            options.onTrace?.("parse", "ok", {
              modules: parsed.index.modules.size,
              data: parsed.index.dataElements.size,
            });
            options.onModel(text, parsed.model, parsed.index);
            previousText = text;
            failed = false;
          }
        } catch (error) {
          if (paused || requestGeneration !== generation) continue;
          failed = true;
          options.onError(error);
        }
      } while (queued && !paused);
    })().finally(() => {
      pending = undefined;
      ensureInterval();
    });
    return pending;
  };
  ensureInterval();
  return {
    refresh,
    pause() {
      paused = true;
      generation += 1;
      queued = false;
      clearActive();
    },
    resume() {
      paused = false;
      generation += 1;
      previousText = undefined;
      failed = false;
      ensureInterval();
      return refresh();
    },
    visibilityChanged() {
      if (paused) return;
      if (options.isVisible()) {
        ensureInterval();
        void refresh();
      } else {
        queued = false;
        clearActive();
      }
    },
    stop() {
      paused = true;
      generation += 1;
      queued = false;
      clearActive();
    },
  };
}

export const storageKey = "system-model-viewer:view";

export function restoreView(storage: Storage): ViewState {
  try {
    const saved = JSON.parse(storage.getItem(storageKey) ?? "null");
    if (!saved || typeof saved !== "object") return initialViewState();
    const selection: Selection | undefined =
      saved.selection?.kind === "module" || saved.selection?.kind === "data"
        ? saved.selection
        : undefined;
    return {
      expandedModules: new Set(
        Array.isArray(saved.expandedModules)
          ? saved.expandedModules.filter((id: unknown) => typeof id === "string")
          : [],
      ),
      expandedData: new Set(
        Array.isArray(saved.expandedData)
          ? saved.expandedData.filter((id: unknown) => typeof id === "string")
          : [],
      ),
      ...(typeof saved.focus === "string" ? { focus: saved.focus } : {}),
      ...(typeof saved.dataFocus === "string" ? { dataFocus: saved.dataFocus } : {}),
      ...(selection ? { selection } : {}),
    };
  } catch {
    return initialViewState();
  }
}

export function persistViewState(storage: Storage, state: ViewState) {
  storage.setItem(
    storageKey,
    JSON.stringify({
      expandedModules: [...state.expandedModules],
      expandedData: [...state.expandedData],
      ...(state.focus === undefined ? {} : { focus: state.focus }),
      ...(state.dataFocus === undefined ? {} : { dataFocus: state.dataFocus }),
      ...(state.selection === undefined ? {} : { selection: state.selection }),
    }),
  );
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

export function cameraFor(
  scene: Scene,
  view: ViewState,
  dataContextId?: string,
  viewport?: { width: number; height: number; scale: number },
): string | undefined {
  const frame = (
    target: { x: number; y: number; width: number; height: number },
    context: { x: number; y: number; width: number; height: number },
    padding: number,
  ) => {
    if (!viewport) {
      return `${Math.max(0, context.x - padding)} ${Math.max(0, context.y - padding)} ${context.width + padding * 2} ${Math.max(180, context.height + padding * 2)}`;
    }
    const width = viewport.width / viewport.scale;
    const height = viewport.height / viewport.scale;
    const x =
      context.width + padding * 2 <= width
        ? context.x + context.width / 2 - width / 2
        : Math.min(
            target.x - 12,
            Math.max(context.x - padding, target.x + target.width / 2 - width / 2),
          );
    const y =
      context.height + padding * 2 <= height
        ? context.y + context.height / 2 - height / 2
        : Math.min(
            target.y - 64,
            Math.max(context.y - padding, target.y + target.height / 2 - height / 2),
          );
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
  if (view.selection?.kind === "module") {
    const module = findModule(scene, view.selection.id);
    if (module) {
      return frame(module, module, 28);
    }
  }
  if (view.focus) {
    const module = findModule(scene, view.focus);
    if (module) {
      const bounds = { ...module, y: module.y + 48 };
      const parentOf = (
        items: Scene["modules"],
      ): Scene["modules"][number] | undefined => {
        for (const item of items) {
          if (item.children.some((child) => child.id === module.id)) return item;
          const parent = parentOf(item.children);
          if (parent) return parent;
        }
      };
      const parent = parentOf(scene.modules);
      return frame(
        bounds,
        parent ? { ...parent, y: parent.y + 48 } : bounds,
        28,
      );
    }
  }
}
