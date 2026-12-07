import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type EdgeMouseHandler,
  type NodeMouseHandler,
  type OnMoveEnd,
  type Viewport,
} from "@xyflow/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AuthoredModel, ModelIndex } from "../model.js";
import {
  cameraFor,
  createRefreshLoop,
  persistViewState,
  restoreView,
} from "../runtime.js";
import { readModelFile } from "../upload.js";
import {
  deriveScene,
  formatReference,
  reconcileViewState,
  reduceView,
  type Selection,
  type ViewAction,
  type ViewState,
} from "../view.js";
import { Inspector } from "./inspector.js";
import {
  makeEdges,
  makeNodes,
  selectionForEdge,
  viewportForBox,
} from "./mapping.js";
import { DataFlowEdge } from "./edges.js";
import { ModuleNode } from "./nodes.js";
import type { EdgeVariant, ViewerFlowNode } from "./types.js";
import { ViewerContext } from "./viewer-context.js";

const viewportKey = "system-model-viewer:reactflow-viewport";

const nodeTypes = {
  module: ModuleNode,
};
const edgeTypes = {
  dataFlow: DataFlowEdge,
};

interface CurrentModel {
  text: string;
  model: AuthoredModel;
  index: ModelIndex;
}

type StatusState = "loading" | "ready" | "error";
type ModelSource = "server" | "local";
type CameraRequest = { kind: "fit" } | { kind: "box"; box: string };
type TraceEvent = {
  seq: number;
  name:
    | "fetch"
    | "previousText"
    | "parse"
    | "reconcile"
    | "paint"
    | "persist"
    | "status"
    | "upload";
  phase: string;
  at: number;
  detail?: Record<string, unknown>;
};

declare global {
  interface Window {
    __viewerTrace?: TraceEvent[];
  }
}

function readSavedViewport(): Viewport | undefined {
  try {
    const raw = JSON.parse(sessionStorage.getItem(viewportKey) ?? "null");
    if (
      raw &&
      ["x", "y", "zoom"].every((key) => Number.isFinite(raw[key]))
    ) {
      return raw as Viewport;
    }
  } catch {
    return undefined;
  }
}

function Viewer() {
  const [view, setViewState] = useState<ViewState>(() =>
    restoreView(sessionStorage),
  );
  const [current, setCurrent] = useState<CurrentModel | undefined>();
  const [status, setStatus] = useState<{ text: string; state: StatusState }>({
    text: "正在加载模型…",
    state: "loading",
  });
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [modelSource, setModelSource] = useState<ModelSource>("server");
  const [uploading, setUploading] = useState(false);
  const [traceRows, setTraceRows] = useState<TraceEvent[]>([]);
  const viewRef = useRef(view);
  const currentRef = useRef<CurrentModel | undefined>(undefined);
  const acceptRemoteRef = useRef(true);
  const reconcileFallbackRef = useRef<"ancestor" | "overview">("ancestor");
  const uploadingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const loopRef = useRef<
    | {
        refresh(): Promise<void>;
        pause(): void;
        resume(): Promise<void>;
      }
    | undefined
  >(undefined);
  const pendingStatusRef = useRef<
    { text: string; state: StatusState } | undefined
  >(undefined);
  const savedViewportRef = useRef<Viewport | undefined>(readSavedViewport());
  const cameraRef = useRef<CameraRequest | undefined>(
    savedViewportRef.current ? undefined : { kind: "fit" },
  );
  const initializedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const flow = useReactFlow();

  const edgeVariant = useMemo<EdgeVariant>(() => {
    const requested = new URLSearchParams(window.location.search).get("edge");
    return requested === "smoothstep" ||
      requested === "bezier" ||
      requested === "straight"
      ? requested
      : "bezier";
  }, []);
  const layoutKey = useMemo(
    () =>
      [
        [...view.expandedModules].sort().join(","),
        [...view.expandedData].sort().join(","),
        view.focus ?? "",
        view.dataFocus ?? "",
      ].join("|"),
    [view.expandedModules, view.expandedData, view.focus, view.dataFocus],
  );
  const baseScene = useMemo(
    () =>
      current
        ? deriveScene(
            current.model,
            { ...view, selection: undefined },
            { dataBands: false },
          )
        : undefined,
    [current, layoutKey],
  );
  const scene = useMemo(
    () =>
      baseScene
        ? view.selection
          ? { ...baseScene, selection: view.selection }
          : baseScene
        : undefined,
    [baseScene, view.selection],
  );
  const nodes = useMemo(
    () => (scene && current ? makeNodes(scene, current.index) : []),
    [scene, current],
  );
  const edges = useMemo(
    () =>
      baseScene && current
        ? makeEdges(baseScene, current.index, edgeVariant)
        : [],
    [baseScene, current, edgeVariant],
  );

  const trace = useCallback(
    (
      name: TraceEvent["name"],
      phase: string,
      detail?: Record<string, unknown>,
    ) => {
      const log = window.__viewerTrace ?? (window.__viewerTrace = []);
      const event: TraceEvent = {
        seq: (log.at(-1)?.seq ?? 0) + 1,
        name,
        phase,
        at: performance.now(),
        ...(detail ? { detail } : {}),
      };
      log.push(event);
      if (log.length > 500) log.splice(0, log.length - 500);
      setTraceRows((rows) => [...rows, event].slice(-40));
    },
    [],
  );

  const commitView = useCallback((next: ViewState) => {
    viewRef.current = next;
    setViewState(next);
    persistViewState(sessionStorage, next);
  }, []);

  useEffect(() => {
    const loop = createRefreshLoop({
      fetchModel: async () => {
        const response = await fetch("/model", { cache: "no-store" });
        if (!response.ok) throw new Error(`模型请求失败 (${response.status})`);
        return response.text();
      },
      onModel: (text, model, index) => {
        if (!acceptRemoteRef.current) return;
        const previous = currentRef.current;
        trace("reconcile", "start");
        let next = previous
          ? reconcileViewState(viewRef.current, previous.model, model, {
              fallback: reconcileFallbackRef.current,
            })
          : viewRef.current;
        if (!previous) {
          next = {
            ...next,
            expandedModules: new Set(
              [...next.expandedModules].filter((id) => index.modules.has(id)),
            ),
            expandedData: new Set(
              [...next.expandedData].filter((id) =>
                index.dataElements.has(id),
              ),
            ),
            ...(next.focus && index.modules.has(next.focus)
              ? {}
              : { focus: undefined }),
            ...(next.selection &&
            (next.selection.kind === "module"
              ? index.modules.has(next.selection.id)
              : index.dataElements.has(next.selection.id))
              ? {}
              : { selection: undefined }),
          };
        }
        currentRef.current = { text, model, index };
        if (
          reconcileFallbackRef.current === "overview" &&
          !next.selection &&
          !next.focus &&
          !next.dataFocus
        ) {
          cameraRef.current = { kind: "fit" };
        }
        reconcileFallbackRef.current = "ancestor";
        viewRef.current = next;
        setViewState(next);
        setCurrent({ text, model, index });
        setModelSource("server");
        pendingStatusRef.current = {
          text: next.notice ?? "已更新 · 只读浏览",
          state: "ready",
        };
        trace("reconcile", "ok", {
          modules: index.modules.size,
          data: index.dataElements.size,
        });
      },
      onRecovered: () => {
        const recovered = { text: "已恢复 · 只读浏览", state: "ready" as const };
        setStatus(recovered);
        trace("status", recovered.state, { text: recovered.text });
      },
      onError: (error) => {
        const retained = currentRef.current;
        const failed = {
          text: retained
            ? `更新失败，保留上次有效视图：${error instanceof Error ? error.message : String(error)}`
            : `无法加载有效模型：${error instanceof Error ? error.message : String(error)}`,
          state: "error" as const,
        };
        setStatus(failed);
        trace("status", failed.state, { text: failed.text });
      },
      onTrace: (name, phase, detail) =>
        trace(name as TraceEvent["name"], phase, detail),
      isVisible: () => document.visibilityState === "visible",
      setInterval: (callback, milliseconds) =>
        window.setInterval(callback, milliseconds),
      clearInterval: (id) => window.clearInterval(id as number),
    });
    loopRef.current = loop;
    void loop.refresh();
    return () => loop.stop();
  }, [trace]);

  useEffect(() => {
    const pending = pendingStatusRef.current;
    if (!pending || !scene) return;
    pendingStatusRef.current = undefined;
    trace("paint", "commit", {
      modules: nodes.filter((node) => node.type === "module").length,
      edges: edges.length,
    });
    try {
      persistViewState(sessionStorage, viewRef.current);
      trace("persist", "session");
    } catch {
      trace("persist", "error");
    }
    setStatus(pending);
    trace("status", pending.state, { text: pending.text });
  }, [scene, nodes, edges.length, trace]);

  useEffect(() => {
    if (!scene) return;
    const timer = window.setTimeout(() => {
      const request = cameraRef.current;
      const element = containerRef.current;
      if (!element) return;
      if (!request) {
        initializedRef.current = true;
        return;
      }
      cameraRef.current = undefined;
      if (request.kind === "fit") {
        void flow.fitView({ padding: 0.08, duration: 0 });
      } else {
        const viewport = viewportForBox(
          request.box,
          element.clientWidth,
          element.clientHeight,
        );
        if (viewport) void flow.setViewport(viewport, { duration: 0 });
      }
      initializedRef.current = true;
    }, 60);
    return () => window.clearTimeout(timer);
  }, [scene, flow]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && viewRef.current.selection) {
        commitView(
          reduceView(
            viewRef.current,
            { type: "select", selection: undefined },
            currentRef.current?.model,
          ),
        );
      }
      if (
        event.key === "0" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        cameraRef.current = { kind: "fit" };
        void flow.fitView({ padding: 0.08, duration: 0 });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commitView, flow]);

  const select = useCallback(
    (selection?: Selection) => {
      commitView(
        reduceView(
          viewRef.current,
          { type: "select", selection },
          currentRef.current?.model,
        ),
      );
    },
    [commitView],
  );

  const navigate = useCallback(
    (action: ViewAction, boxFor?: string) => {
      const model = currentRef.current;
      if (!model) return;
      const next = reduceView(viewRef.current, action, model.model);
      if (action.type === "overview") {
        cameraRef.current = { kind: "fit" };
      } else if (boxFor) {
        cameraRef.current = { kind: "box", box: boxFor };
      } else if (
        action.type === "refine-data" ||
        action.type === "refine-module" ||
        action.type === "focus" ||
        action.type === "abstract-data" ||
        action.type === "abstract-module"
      ) {
        const nextScene = deriveScene(model.model, next);
        const dataId =
          action.type === "refine-data" ? action.id : undefined;
        const box = cameraFor(nextScene, next, dataId);
        cameraRef.current = box ? { kind: "box", box } : { kind: "fit" };
      }
      commitView(next);
    },
    [commitView],
  );

  const selection = view.selection;
  const canRefine = Boolean(
    selection &&
      (selection.kind === "module"
        ? current?.index.modules.get(selection.id)?.children?.length
        : current?.index.dataElements.get(selection.id)?.element.components
            ?.length),
  );
  const canAbstract = Boolean(
    selection &&
      (selection.kind === "module"
        ? view.expandedModules.has(selection.id)
        : view.expandedData.has(selection.id)),
  );

  const onMoveEnd: OnMoveEnd = useCallback((_, viewport) => {
    try {
      sessionStorage.setItem(viewportKey, JSON.stringify(viewport));
    } catch {
      // Session storage can be unavailable in hardened contexts.
    }
  }, []);

  const onNodeClick: NodeMouseHandler<ViewerFlowNode> = useCallback(
    (_, node) => {
      select({ kind: "module", id: node.data.module.id });
    },
    [select],
  );

  const onEdgeClick: EdgeMouseHandler = useCallback(
    (_, edge) => {
      const model = currentRef.current?.model;
      if (!model) return;
      select(selectionForEdge(edge as never, model));
    },
    [select],
  );

  const copyReference = useCallback(async () => {
    const model = currentRef.current?.model;
    if (!model || !viewRef.current.selection) return;
    const text = formatReference(model, viewRef.current.selection);
    try {
      await navigator.clipboard.writeText(text);
      setStatus({ text: "已复制稳定引用", state: "ready" });
    } catch {
      setStatus({ text: "复制失败，浏览器未授予剪贴板权限", state: "error" });
    }
  }, []);

  const handleModelFile = useCallback(
    async (file: File) => {
      if (uploadingRef.current) return;
      uploadingRef.current = true;
      setUploading(true);
      setStatus({
        text: `正在读取并解析本地模型：${file.name}…`,
        state: "loading",
      });
      trace("upload", "start", { name: file.name, size: file.size });
      try {
        const result = await readModelFile(file);
        if (!result.ok) {
          setStatus({
            text: `上传失败，保留当前模型：${result.message}`,
            state: "error",
          });
          trace("upload", "error", {
            reason: result.reason,
            issues: result.issues?.length ?? 0,
          });
          return;
        }

        const previous = currentRef.current;
        const next = reconcileViewState(
          viewRef.current,
          previous?.model ?? result.model,
          result.model,
          { fallback: "overview" },
        );
        const nextScene = deriveScene(result.model, next);
        const box = cameraFor(nextScene, next);
        cameraRef.current = box ? { kind: "box", box } : { kind: "fit" };

        acceptRemoteRef.current = false;
        loopRef.current?.pause();
        currentRef.current = {
          text: result.text,
          model: result.model,
          index: result.index,
        };
        viewRef.current = next;
        setViewState(next);
        setCurrent({
          text: result.text,
          model: result.model,
          index: result.index,
        });
        setModelSource("local");
        pendingStatusRef.current = {
          text: `已载入本地模型：${file.name} · 服务端轮询已暂停`,
          state: "ready",
        };
        trace("upload", "ok", {
          modules: result.index.modules.size,
          data: result.index.dataElements.size,
        });
      } catch (error) {
        setStatus({
          text: `上传失败，保留当前模型：${
            error instanceof Error ? error.message : String(error)
          }`,
          state: "error",
        });
        trace("upload", "error", { reason: "exception" });
      } finally {
        uploadingRef.current = false;
        setUploading(false);
      }
    },
    [trace],
  );

  const restoreDefaultModel = useCallback(() => {
    if (modelSource !== "local") return;
    acceptRemoteRef.current = true;
    reconcileFallbackRef.current = "overview";
    setStatus({ text: "正在重新读取服务端模型…", state: "loading" });
    trace("upload", "restore");
    void loopRef.current?.resume();
  }, [modelSource, trace]);

  const actions = useMemo(() => ({ select }), [select]);
  const breadcrumbs = scene?.breadcrumbs ?? [];
  const dataName =
    selection?.kind === "data"
      ? current?.index.dataElements.get(selection.id)?.element.name
      : undefined;

  return (
    <ViewerContext.Provider value={actions}>
      <div className="app-shell">
        <header>
          <div>
            <p className="eyebrow">CURATED SYSTEM MODEL · READ ONLY · REACT FLOW</p>
            <h1>系统模型查看器</h1>
            <p className="intro">
              浏览模块边界、明确的数据访问与当前数据流。细化只改变观察粒度，不模拟执行。
            </p>
          </div>
          <div className="status-block">
            <p
              id="status"
              className="status"
              data-state={status.state}
              data-model-source={modelSource}
              data-model-id={current?.model.id}
              data-uploading={uploading ? "true" : "false"}
              role="status"
              aria-live="polite"
            >
              {status.text}
            </p>
            <p className="model-mode-note">
              {modelSource === "local"
                ? "本地模型 · 服务端轮询已暂停"
                : "服务端模型 · 每 2 秒检查更新"}
            </p>
            {dataName ? <p className="selection-note">已选数据：{dataName}</p> : null}
          </div>
        </header>

        <nav className="toolbar" aria-label="浏览控制">
          <button
            id="upload-model"
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? "正在读取…" : "上传模型"}
          </button>
          <input
            ref={fileInputRef}
            id="model-file"
            className="file-input"
            type="file"
            accept=".json,application/json"
            aria-label="选择模型 JSON 文件"
            tabIndex={-1}
            disabled={uploading}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void handleModelFile(file);
            }}
          />
          {modelSource === "local" ? (
            <button
              id="restore-default"
              type="button"
              disabled={uploading}
              onClick={restoreDefaultModel}
            >
              恢复默认模型
            </button>
          ) : null}
          <button
            id="refine"
            type="button"
            disabled={!canRefine}
            onClick={() => {
              if (!selection) return;
              navigate(
                selection.kind === "module"
                  ? { type: "refine-module", id: selection.id }
                  : { type: "refine-data", id: selection.id },
              );
            }}
          >
            ＋ 细化所选
          </button>
          <button
            id="abstract"
            type="button"
            disabled={!canAbstract}
            onClick={() => {
              if (!selection) return;
              navigate(
                selection.kind === "module"
                  ? { type: "abstract-module", id: selection.id }
                  : { type: "abstract-data", id: selection.id },
              );
            }}
          >
            − 抽象所选
          </button>
          <button
            id="overview"
            type="button"
            onClick={() => navigate({ type: "overview" })}
          >
            总览
          </button>
          <button
            id="refresh"
            type="button"
            disabled={modelSource === "local"}
            title={
              modelSource === "local"
                ? "本地模型模式下暂停服务端刷新"
                : "从服务端重新读取模型"
            }
            onClick={() => {
              loopRef.current?.refresh();
            }}
          >
            刷新
          </button>
          <button id="copy-reference" type="button" onClick={() => void copyReference()}>
            复制引用
          </button>
          <ol id="breadcrumbs" className="breadcrumbs" aria-label="当前位置">
            {breadcrumbs.map((crumb, index) => (
              <li key={`${crumb.kind ?? "module"}:${crumb.id}:${index}`}>
                <button
                  type="button"
                  onClick={() => {
                    if (crumb.kind === "data") {
                      select({ kind: "data", id: crumb.id });
                    } else {
                      select({ kind: "module", id: crumb.id });
                      navigate({ type: "focus", id: crumb.id });
                    }
                  }}
                >
                  {crumb.name}
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <figure className="canvas-panel">
          <div className="react-flow-canvas" ref={containerRef}>
            <ReactFlow
              id="native-flow"
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultViewport={savedViewportRef.current}
              fitView={false}
              minZoom={0.08}
              maxZoom={2.5}
              nodesDraggable={false}
              nodesConnectable={false}
              nodesFocusable={false}
              edgesReconnectable={false}
              edgesFocusable={false}
              elementsSelectable={false}
              panOnDrag
              zoomOnScroll
              zoomOnPinch
              preventScrolling
              onMoveEnd={onMoveEnd}
              onNodeClick={onNodeClick}
              onEdgeClick={onEdgeClick}
              onPaneClick={() => select(undefined)}
              proOptions={{ hideAttribution: true }}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={20}
                size={1}
                color="var(--flow-dot, #cbd8d9)"
              />
              <Controls showInteractive={false} />
              <MiniMap
                className="flow-minimap"
                pannable
                zoomable
                nodeColor={(node) =>
                  node.type === "module" ? "#dce9e7" : "#2b7c78"
                }
                nodeStrokeColor={(node) =>
                  node.type === "module" ? "#9ab8b4" : "#176d86"
                }
                maskColor="rgba(243, 246, 248, 0.78)"
              />
            </ReactFlow>
          </div>
          <figcaption>
            <span>实线箭头表示当前显式数据流</span>
            <span>外框表示模块边界</span>
            <span>数据结构可独立细化；颜色不表示身份或数量</span>
            <span>只展示已声明的信息，缺失细节保持未指定</span>
          </figcaption>
        </figure>

        <section
          className={`inspector-panel${inspectorCollapsed ? " collapsed" : ""}`}
          aria-label="检查面板"
        >
          <button
            id="toggle-inspector"
            className="inspector-toggle"
            type="button"
            aria-expanded={!inspectorCollapsed}
            onClick={() => setInspectorCollapsed((value) => !value)}
          >
            {inspectorCollapsed ? "展开检查面板" : "收起检查面板"}
          </button>
          {scene && current ? (
            <Inspector scene={scene} model={current.model} index={current.index} />
          ) : (
            <section id="inspector" className="inspector" aria-live="polite">
              <p>
                <strong>加载中</strong>
                <span>等待有效模型。</span>
              </p>
            </section>
          )}
        </section>

        <div id="refresh-trace" className="trace-panel" aria-hidden="true">
          <ol id="refresh-trace-list">
            {traceRows.map((event) => (
              <li
                key={event.seq}
                data-name={event.name}
                data-phase={event.phase}
              >
                {event.name}:{event.phase}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </ViewerContext.Provider>
  );
}

export function App() {
  return (
    <ReactFlowProvider>
      <Viewer />
    </ReactFlowProvider>
  );
}
