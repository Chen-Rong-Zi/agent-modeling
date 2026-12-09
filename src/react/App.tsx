import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type EdgeMouseHandler,
  type NodeChangeset,
  type NodeMouseHandler,
  type OnNodeDrag,
  type OnMoveEnd,
  type Viewport,
} from "@xyflow/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AuthoredModel, ModelIndex } from "../model.js";
import {
  buildFlowCatalog,
  cameraBoxForFlow,
  highlightForFlow,
  highlightForModule,
  revealModules,
  type FlowRecord,
  type QueryHighlight,
} from "../query.js";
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
  descendantModuleIds,
  makeEdges,
  makeNodes,
  moveModuleSubtree,
  sceneModulePositions,
  type NodeOffsets,
  selectionForEdge,
  viewportForBox,
} from "./mapping.js";
import { DataFlowEdge } from "./edges.js";
import {
  applyDragEdgeClasses,
  buildDragEdges,
  moduleIdForNode,
  restoreDragEdgeClasses,
} from "./drag-routing.js";
import {
  createLabelLayoutJob,
  type LabelLayoutJob,
} from "./label-layout.js";
import type { RoutePoint } from "./edge-routing.js";
import { ModuleNode } from "./nodes.js";
import { QueryPanel } from "./query-panel.js";
import type { EdgeVariant, FlowEdge, ViewerFlowNode } from "./types.js";
import { ViewerContext } from "./viewer-context.js";

const viewportKey = "system-model-viewer:reactflow-viewport";
const nodeOffsetsKey = "system-model-viewer:node-offsets:v1";
const topGuideKey = "system-model-viewer:top-guide:v1";
const initialSettleEdgeChunk = 4;
const initialSettleNodeChunk = 2;
declare const __SMV_STATIC__: boolean;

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
type ModelSource = "server" | "local" | "static";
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

const flowKindLabels: Record<string, string> = {
  "external-input": "外部触发输入",
  "internal-transfer": "内部产生与传递",
  "external-output": "外部响应",
  "side-effect": "副作用",
};

const flowDirectionLabels: Record<string, string> = {
  request: "请求",
  response: "响应",
  internal: "内部传递",
  effect: "副作用",
};

declare global {
  interface Window {
    __EMBEDDED_MODEL__?: unknown;
    __EMBEDDED_MODEL_META__?: {
      file?: string;
      title?: string;
      bytes?: number;
      sha256?: string;
      generator?: string;
    };
    __viewerTrace?: TraceEvent[];
    __viewerPerf?: {
      nodeChanges: number;
      dragFlushes: number;
      labelRuns: number;
      labelMs: number;
      nodeBuilds: number;
      edgeBuilds: number;
      dragAffectedEdges: number;
      dragFastPaths: number;
      dragFallbacks: number;
      dragMs: number;
      sceneMs: number;
      nodeMs: number;
      edgeMs: number;
      edgeMountBatches: number;
      labelSlices: number;
      labelMaxSliceMs: number;
      settleChunks: number;
      labelJobsDone: number;
      labelPending: number;
    };
  }
}

function readEmbeddedModelText(): string | undefined {
  const raw = window.__EMBEDDED_MODEL__;
  if (typeof raw === "string") return raw;
  if (raw !== undefined && raw !== null && typeof raw === "object") {
    return JSON.stringify(raw);
  }
  return undefined;
}

function perfMetric(name: keyof NonNullable<Window["__viewerPerf"]>, value = 1) {
  const metrics =
    window.__viewerPerf ??
    (window.__viewerPerf = {
      nodeChanges: 0,
      dragFlushes: 0,
      labelRuns: 0,
      labelMs: 0,
      nodeBuilds: 0,
      edgeBuilds: 0,
      dragAffectedEdges: 0,
      dragFastPaths: 0,
      dragFallbacks: 0,
      dragMs: 0,
      sceneMs: 0,
      nodeMs: 0,
      edgeMs: 0,
      edgeMountBatches: 0,
      labelSlices: 0,
      labelMaxSliceMs: 0,
      settleChunks: 0,
      labelJobsDone: 0,
      labelPending: 0,
    });
  metrics[name] += value;
}

function captureEdgeGeometry(
  container: HTMLElement | null,
  edgeIds: Set<string>,
) {
  const result = new Map<string, RoutePoint[]>();
  if (!container || !edgeIds.size) return result;
  const groups = container.querySelectorAll<SVGGElement>(".react-flow__edge");
  for (const group of groups) {
    const id = group.dataset.id;
    if (!id || !edgeIds.has(id)) continue;
    const path = group.querySelector<SVGPathElement>(
      ".react-flow__edge-path",
    );
    if (!path) continue;
    try {
      const length = path.getTotalLength();
      if (!Number.isFinite(length) || length <= 0) continue;
      const count = Math.max(8, Math.min(120, Math.ceil(length / 40)));
      const points: RoutePoint[] = [];
      for (let index = 0; index <= count; index++) {
        const point = path.getPointAtLength((length * index) / count);
        points.push({ x: point.x, y: point.y });
      }
      result.set(id, points);
    } catch {
      // A detached or zero-length path has no reusable geometry.
    }
  }
  return result;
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

function readSavedNodeOffsets(): NodeOffsets {
  try {
    const raw = JSON.parse(sessionStorage.getItem(nodeOffsetsKey) ?? "null");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const result: Record<string, { x: number; y: number }> = {};
    for (const [id, value] of Object.entries(raw)) {
      if (
        value &&
        typeof value === "object" &&
        Number.isFinite((value as { x?: number }).x) &&
        Number.isFinite((value as { y?: number }).y)
      ) {
        result[id] = {
          x: (value as { x: number }).x,
          y: (value as { y: number }).y,
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

function readTopGuideVisible(): boolean {
  const requested = new URLSearchParams(window.location.search).get("top");
  if (requested === "hidden") return false;
  if (requested === "shown") return true;
  try {
    return sessionStorage.getItem(topGuideKey) !== "hidden";
  } catch {
    return true;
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
  const [queryOpen, setQueryOpen] = useState(false);
  const [queryHighlight, setQueryHighlight] = useState<QueryHighlight>();
  const [topGuideVisible, setTopGuideVisible] = useState(readTopGuideVisible);
  const topGuideRef = useRef<HTMLElement>(null);
  const [modelSource, setModelSource] = useState<ModelSource>("server");
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState<
    { text: string; state: StatusState; id: number } | undefined
  >();
  const toastIdRef = useRef(0);
  const [traceRows, setTraceRows] = useState<TraceEvent[]>([]);
  const [nodeOffsets, setNodeOffsets] = useState<NodeOffsets>(
    readSavedNodeOffsets,
  );
  const nodeOffsetsRef = useRef(nodeOffsets);
  const [dragNodes, setDragNodes] = useState<ViewerFlowNode[] | undefined>();
  const [dragEdges, setDragEdges] = useState<FlowEdge[] | undefined>();
  const dragNodesRef = useRef<ViewerFlowNode[] | undefined>(undefined);
  const dragEdgesRef = useRef<FlowEdge[] | undefined>(undefined);
  const dragBaseEdgesRef = useRef<FlowEdge[]>([]);
  const [edgeMountLimit, setEdgeMountLimit] = useState(Number.MAX_SAFE_INTEGER);
  const edgeMountLimitRef = useRef(edgeMountLimit);
  const edgeMountFrameRef = useRef(0);
  const edgeIdsRef = useRef("");
  const dragBaseGeometryRef = useRef<Map<string, RoutePoint[]>>(new Map());
  const dragAffectedEdgeIdsRef = useRef<Set<string>>(new Set());
  const dragMovedModuleIdsRef = useRef<Set<string>>(new Set());
  const dragBaseOffsetsRef = useRef<NodeOffsets>({});
  const settleFrameRef = useRef(0);
  const settleEdgesRef = useRef<FlowEdge[] | undefined>(undefined);
  const settleIndexRef = useRef(0);
  const settleNodeIndexRef = useRef(0);
  const settleNodeTargetRef = useRef<ViewerFlowNode[] | undefined>(undefined);
  const settleStartPendingRef = useRef(false);
  const settlingRef = useRef(false);
  const settleStepAtRef = useRef(0);
  const settleNodeChunkRef = useRef(initialSettleNodeChunk);
  const settleEdgeChunkRef = useRef(initialSettleEdgeChunk);
  const dragStickyRef = useRef(false);
  const stickyLayoutEdgesRef = useRef<FlowEdge[] | undefined>(undefined);
  const dragStickyLayoutRef = useRef<FlowEdge[] | undefined>(undefined);
  const labelJobRef = useRef<LabelLayoutJob | undefined>(undefined);
  const [settleVersion, setSettleVersion] = useState(0);
  const [expandPending, setExpandPending] = useState(false);
  const expandPendingKeyRef = useRef("");
  const dragOffsetsRef = useRef<NodeOffsets>({});
  const dragFrameRef = useRef(0);
  const pendingPositionChangesRef = useRef(
    new Map<string, { x: number; y: number }>(),
  );
  const [draggingModuleId, setDraggingModuleId] = useState<
    string | undefined
  >();
  const draggingModuleRef = useRef<string | undefined>(undefined);
  const [labelsVisible, setLabelsVisible] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get("labels");
    return requested !== "hidden" && requested !== "empty" && requested !== "0";
  });
  const [activeChainId, setActiveChainId] = useState<string | undefined>();
  const [chainStepsOpen, setChainStepsOpen] = useState(
    () => window.innerWidth > 760,
  );
  const wideViewportRef = useRef(window.innerWidth > 760);
  const [viewportVersion, setViewportVersion] = useState(0);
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
  const catalog = useMemo(
    () => (current ? buildFlowCatalog(current.model, current.index) : []),
    [current],
  );

  useEffect(() => {
    if (!status.text) return;
    const id = ++toastIdRef.current;
    setToast({ text: status.text, state: status.state, id });
    if (status.state === "error") return;
    const timer = window.setTimeout(() => {
      setToast((visible) => (visible?.id === id ? undefined : visible));
    }, 3200);
    return () => window.clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    if (queryOpen) setInspectorCollapsed(true);
  }, [queryOpen]);

  const readableMinZoom = useCallback(() => {
    const element = containerRef.current;
    const title = element?.querySelector<HTMLElement>(".module-title");
    const fontSize = title
      ? Number.parseFloat(getComputedStyle(title).fontSize)
      : Number.NaN;
    // 15px is the narrow-viewport title size; using it as the fallback keeps
    // the 12px floor even before the first title has been measured.
    const base = Number.isFinite(fontSize) && fontSize > 0 ? fontSize : 15;
    // Keep a small epsilon above the 12px hard floor so floating-point
    // rounding in the viewport transform can never land at 11.9999px.
    return Math.min(1, Math.max(0.5, 12.05 / base));
  }, []);

  const toolbarInset = useCallback(() => {
    const toolbar =
      containerRef.current?.parentElement?.querySelector<HTMLElement>(
        ".toolbar",
      );
    const height = toolbar?.getBoundingClientRect().height ?? 0;
    return Math.ceil(height) + 10;
  }, []);

  const fitPadding = useCallback(
    () => ({
      top: toolbarInset(),
      right: 0,
      bottom: 0,
      left: 0,
    }),
    [toolbarInset],
  );

  useEffect(() => {
    const syncChainStepsToViewport = () => {
      const wide = window.innerWidth > 760;
      if (wide === wideViewportRef.current) return;
      wideViewportRef.current = wide;
      setChainStepsOpen(wide);
    };
    window.addEventListener("resize", syncChainStepsToViewport);
    return () => window.removeEventListener("resize", syncChainStepsToViewport);
  }, []);

  const [edgeVariant, setEdgeVariant] = useState<EdgeVariant>(() => {
    const requested = new URLSearchParams(window.location.search).get("edge");
    return requested === "smoothstep" ||
      requested === "bezier" ||
      requested === "straight"
      ? requested
      : "bezier";
  });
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
    () => {
      if (!current) return undefined;
      const started = performance.now();
      const next = deriveScene(
        current.model,
        { ...view, selection: undefined },
        { dataBands: false, geometry: false },
      );
      perfMetric("sceneMs", performance.now() - started);
      return next;
    },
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
  const layoutNodes = useMemo(
    () => {
      if (!scene || !current) return [];
      const started = performance.now();
      perfMetric("nodeBuilds");
      const next = makeNodes(scene, current.index, nodeOffsets, queryHighlight);
      perfMetric("nodeMs", performance.now() - started);
      return next;
    },
    [scene, current, nodeOffsets, queryHighlight],
  );
  const nodes = dragNodes ?? layoutNodes;
  const layoutEdges = useMemo(
    () => {
      if (!baseScene || !current) return [];
      const started = performance.now();
      perfMetric("edgeBuilds");
      const next = makeEdges(
        baseScene,
        current.index,
        edgeVariant,
        undefined,
        labelsVisible,
        nodeOffsets,
        activeChainId,
        queryHighlight,
      );
      perfMetric("edgeMs", performance.now() - started);
      return next;
    },
    [
      baseScene,
      current,
      edgeVariant,
      labelsVisible,
      nodeOffsets,
      activeChainId,
      queryHighlight,
    ],
  );
  const edges = dragEdges ?? layoutEdges;
  const edgeMountComplete =
    dragEdges !== undefined || edgeMountLimit >= edges.length;
  const renderedEdges =
    dragEdges ?? (edgeMountComplete ? edges : edges.slice(0, edgeMountLimit));
  const expandingEdges = dragEdges === undefined && !edgeMountComplete;
  const expandingUi = expandPending || expandingEdges;

  useEffect(() => {
    const signature = layoutEdges.map((edge) => edge.id).join("\n");
    if (signature === edgeIdsRef.current) return;
    edgeIdsRef.current = signature;
    if (edgeMountFrameRef.current) {
      window.cancelAnimationFrame(edgeMountFrameRef.current);
      edgeMountFrameRef.current = 0;
    }
    if (layoutEdges.length <= 96) {
      edgeMountLimitRef.current = Number.MAX_SAFE_INTEGER;
      setEdgeMountLimit(Number.MAX_SAFE_INTEGER);
      return;
    }
    const initial = Math.min(16, layoutEdges.length);
    edgeMountLimitRef.current = initial;
    setEdgeMountLimit(initial);
    let chunk = 8;
    let last = performance.now();
    const tick = () => {
      edgeMountFrameRef.current = 0;
      if (draggingModuleRef.current !== undefined) {
        // Keep the remaining edges out of the pointer-interaction path and
        // resume the batch mount as soon as the drag is released.
        edgeMountFrameRef.current = window.requestAnimationFrame(tick);
        return;
      }
      const now = performance.now();
      const interval = now - last;
      last = now;
      if (interval > 33) chunk = Math.max(4, chunk - 4);
      else if (interval < 20) chunk = Math.min(14, chunk + 1);
      const next = Math.min(
        layoutEdges.length,
        edgeMountLimitRef.current + chunk,
      );
      edgeMountLimitRef.current = next;
      perfMetric("edgeMountBatches");
      setEdgeMountLimit(next);
      if (next < layoutEdges.length) {
        edgeMountFrameRef.current = window.requestAnimationFrame(tick);
      }
    };
    edgeMountFrameRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (edgeMountFrameRef.current) {
        window.cancelAnimationFrame(edgeMountFrameRef.current);
        edgeMountFrameRef.current = 0;
      }
    };
  }, [layoutEdges]);

  useEffect(() => {
    if (!dragStickyRef.current) return;
    if (layoutEdges === stickyLayoutEdgesRef.current) return;
    dragStickyRef.current = false;
    stickyLayoutEdgesRef.current = undefined;
    dragNodesRef.current = undefined;
    dragEdgesRef.current = undefined;
    setDragNodes(undefined);
    setDragEdges(undefined);
  }, [layoutEdges]);

  const flowChains = useMemo(
    () => [...(current?.index.flowChains.values() ?? [])],
    [current],
  );

  useLayoutEffect(() => {
    const guide = topGuideRef.current;
    const shell = guide?.parentElement;
    if (!guide || !shell) return;
    const syncHeight = () => {
      const height = Math.ceil(guide.getBoundingClientRect().height);
      if (height > 0) {
        shell.style.setProperty("--flow-guide-height", `${height}px`);
      }
    };
    if (!topGuideVisible) {
      guide.hidden = false;
      syncHeight();
      guide.hidden = true;
      return;
    }
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncHeight);
    observer.observe(guide);
    return () => observer.disconnect();
  }, [flowChains.length, topGuideVisible]);

  useEffect(() => {
    if (
      activeChainId !== undefined &&
      !current?.index.flowChains.has(activeChainId)
    ) {
      setActiveChainId(undefined);
    }
  }, [activeChainId, current]);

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
      fetchModel: __SMV_STATIC__
        ? async () => {
            const text = readEmbeddedModelText();
            if (text === undefined) {
              throw new Error("静态产物缺少内嵌模型");
            }
            return text;
          }
        : async () => {
            const response = await fetch("/model", { cache: "no-store" });
            if (!response.ok) throw new Error(`模型请求失败 (${response.status})`);
            return response.text();
          },
      intervalMs: __SMV_STATIC__ ? 0 : 2000,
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
        if (
          reconcileFallbackRef.current === "overview" &&
          !next.selection &&
          !next.focus &&
          !next.dataFocus
        ) {
          cameraRef.current = { kind: "fit" };
        }
        reconcileFallbackRef.current = "ancestor";
        currentRef.current = { text, model, index };
        viewRef.current = next;
        setViewState(next);
        setCurrent({ text, model, index });
        setModelSource(__SMV_STATIC__ ? "static" : "server");
        pendingStatusRef.current = {
          text: next.notice ??
            (__SMV_STATIC__ ? "已加载 · 静态模型" : "已更新 · 只读浏览"),
          state: "ready",
        };
        trace("reconcile", "ok", {
          modules: index.modules.size,
          data: index.dataElements.size,
        });
      },
      onRecovered: () => {
        const recovered = {
          text: __SMV_STATIC__ ? "已恢复 · 静态模型" : "已恢复 · 只读浏览",
          state: "ready" as const,
        };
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
        void flow.fitView({
          padding: fitPadding(),
          duration: 0,
          minZoom: 0.08,
        });
      } else {
        const viewport = viewportForBox(
          request.box,
          element.clientWidth,
          element.clientHeight,
          readableMinZoom(),
          toolbarInset(),
        );
        if (viewport) void flow.setViewport(viewport, { duration: 0 });
      }
      initializedRef.current = true;
    }, 60);
    return () => window.clearTimeout(timer);
  }, [scene, fitPadding, flow, readableMinZoom, toolbarInset]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        (viewRef.current.selection || queryHighlight)
      ) {
        setQueryHighlight(undefined);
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
        void flow.fitView({
          padding: fitPadding(),
          duration: 0,
          minZoom: 0.08,
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commitView, fitPadding, flow, queryHighlight]);

  const select = useCallback(
    (selection?: Selection) => {
      setQueryHighlight(undefined);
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

  const locateFlow = useCallback(
    (flowRecord: FlowRecord) => {
      const active = currentRef.current;
      if (!active) return;
      let next = revealModules(
        viewRef.current,
        active.index,
        flowRecord.modulePath,
      );
      next = reduceView(
        next,
        {
          type: "select",
          selection: { kind: "data", id: flowRecord.dataId },
        },
        active.model,
      );
      next = {
        ...next,
        focus: flowRecord.sourceModuleId,
        dataFocus: undefined,
      };
      const nextScene = deriveScene(active.model, next, {
        dataBands: false,
        geometry: false,
      });
      const box = cameraBoxForFlow(nextScene, flowRecord);
      cameraRef.current = box ? { kind: "box", box } : { kind: "fit" };
      commitView(next);
      setQueryHighlight(highlightForFlow(flowRecord));
    },
    [commitView],
  );

  const locateModule = useCallback(
    (flowRecord: FlowRecord, moduleId: string) => {
      const active = currentRef.current;
      if (!active) return;
      let next = revealModules(viewRef.current, active.index, [moduleId]);
      next = reduceView(
        next,
        {
          type: "select",
          selection: { kind: "module", id: moduleId },
        },
        active.model,
      );
      next = reduceView(next, { type: "focus", id: moduleId }, active.model);
      const nextScene = deriveScene(active.model, next, {
        dataBands: false,
        geometry: false,
      });
      const box = cameraFor(nextScene, next);
      cameraRef.current = box ? { kind: "box", box } : { kind: "fit" };
      commitView(next);
      setQueryHighlight(highlightForModule(moduleId, flowRecord));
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
        const nextScene = deriveScene(model.model, next, {
          dataBands: false,
          geometry: false,
        });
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
  const moduleName = useCallback(
    (id: string) => current?.index.modules.get(id)?.name ?? id,
    [current],
  );
  const flowDataName = useCallback(
    (id: string) => {
      const names: string[] = [];
      let cursor: string | undefined = id;
      const elements: ModelIndex["dataElements"] | undefined =
        current?.index.dataElements;
      while (cursor !== undefined) {
        const entry: ReturnType<ModelIndex["dataElements"]["get"]> =
          elements?.get(cursor);
        if (!entry) break;
        if (entry.element.name.trim()) names.unshift(entry.element.name);
        cursor = entry.parentId;
      }
      return names.join(".") || id;
    },
    [current],
  );
  const activeChain = activeChainId
    ? current?.index.flowChains.get(activeChainId)
    : undefined;
  const focusRequestRef = useRef(0);
  const lastFocusPairRef = useRef<
    { producer: string; consumer: string } | undefined
  >(undefined);
  const focusModulePair = useCallback(
    (producer: string, consumer: string) => {
      const requestId = ++focusRequestRef.current;
      lastFocusPairRef.current = { producer, consumer };
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          if (requestId !== focusRequestRef.current) return;
          const element = containerRef.current;
          if (!element) return;
          const wanted = new Set([
            `module:${producer}`,
            `module:${consumer}`,
          ]);
          // Apply the focus synchronously. An animated viewport leaves the
          // previous pair centered while the next request reads a stale
          // viewport, so rapid step clicks can focus the wrong pair.
          void flow.fitView({
            nodes: [...wanted].map((id) => ({ id })),
            padding: fitPadding(),
            minZoom: 0.08,
            maxZoom: 1,
            duration: 0,
          });
        });
      });
    },
    [fitPadding, flow, readableMinZoom],
  );
  const fitChain = useCallback(
    (chainId: string) => {
      focusRequestRef.current += 1;
      const chain = currentRef.current?.index.flowChains.get(chainId);
      if (!chain) return;
      const visible = new Set(flow.getNodes().map((node) => node.id));
      const ids = [
        ...new Set(
          chain.steps.flatMap((step) => [
            `module:${step.flow.producer}`,
            `module:${step.flow.consumer}`,
          ]),
        ),
      ].filter((id) => visible.has(id));
      if (!ids.length) return;
      void flow.fitView({
        nodes: ids.map((id) => ({ id })),
        padding: fitPadding(),
        minZoom: 0.08,
        maxZoom: 1.2,
        duration: 220,
      });
    },
    [fitPadding, flow, readableMinZoom],
  );
  const refitAfterTopGuideToggle = useCallback(() => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const padding = fitPadding();
        const visible = new Set(flow.getNodes().map((node) => node.id));
        const pair = lastFocusPairRef.current;
        const pairIds = pair
          ? [`module:${pair.producer}`, `module:${pair.consumer}`].filter(
              (id) => visible.has(id),
            )
          : [];
        if (pairIds.length === 2) {
          void flow.fitView({
            nodes: pairIds.map((id) => ({ id })),
            padding,
            minZoom: 0.08,
            maxZoom: 1,
            duration: 0,
          });
          return;
        }
        const chain = activeChainId
          ? currentRef.current?.index.flowChains.get(activeChainId)
          : undefined;
        const chainIds = chain
          ? [
              ...new Set(
                chain.steps.flatMap((step) => [
                  `module:${step.flow.producer}`,
                  `module:${step.flow.consumer}`,
                ]),
              ),
            ].filter((id) => visible.has(id))
          : [];
        if (chainIds.length) {
          void flow.fitView({
            nodes: chainIds.map((id) => ({ id })),
            padding,
            minZoom: 0.08,
            maxZoom: 1.2,
            duration: 0,
          });
          return;
        }
        void flow.fitView({
          padding,
          duration: 0,
          minZoom: 0.08,
        });
      });
    });
  }, [activeChainId, fitPadding, flow]);
  const initialTopGuideFitRef = useRef(true);
  useEffect(() => {
    if (!current || !initialTopGuideFitRef.current) return;
    initialTopGuideFitRef.current = false;
    if (!topGuideVisible) refitAfterTopGuideToggle();
  }, [current, refitAfterTopGuideToggle, topGuideVisible]);
  const toggleTopGuide = useCallback(() => {
    const next = !topGuideVisible;
    setTopGuideVisible(next);
    try {
      sessionStorage.setItem(topGuideKey, next ? "shown" : "hidden");
    } catch {
      // The toggle still works when session storage is unavailable.
    }
    refitAfterTopGuideToggle();
  }, [refitAfterTopGuideToggle, topGuideVisible]);
  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let width = element.getBoundingClientRect().width;
    let height = element.getBoundingClientRect().height;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      const rect = element.getBoundingClientRect();
      if (
        Math.abs(rect.width - width) < 1 &&
        Math.abs(rect.height - height) < 1
      ) {
        return;
      }
      width = rect.width;
      height = rect.height;
      const pair = lastFocusPairRef.current;
      if (!pair) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        focusModulePair(pair.producer, pair.consumer);
      }, 80);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [focusModulePair]);
  const activateChain = useCallback(
    (chainId?: string) => {
      lastFocusPairRef.current = undefined;
      setActiveChainId(chainId);
      setChainStepsOpen(window.innerWidth > 760);
      const chain = chainId
        ? currentRef.current?.index.flowChains.get(chainId)
        : undefined;
      if (!chain) {
        cameraRef.current = { kind: "fit" };
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            void flow.fitView({
              padding: fitPadding(),
              duration: 220,
              minZoom: 0.08,
            });
          });
        });
        return;
      }
      window.requestAnimationFrame(() => {
        fitChain(chain.id);
      });
    },
    [fitPadding, flow, fitChain],
  );
  const toggleChainSteps = useCallback(() => {
    const next = !chainStepsOpen;
    setChainStepsOpen(next);
    const lastPair = lastFocusPairRef.current;
    if (activeChainId && lastPair) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          focusModulePair(lastPair.producer, lastPair.consumer);
        });
      });
    } else if (!next && activeChainId) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => fitChain(activeChainId));
      });
    }
  }, [activeChainId, chainStepsOpen, fitChain, focusModulePair]);
  const focusFlowStep = useCallback(
    (producer: string, consumer: string, flowId?: string) => {
      const visible = new Set(flow.getNodes().map((node) => node.id));
      const producerId = `module:${producer}`;
      const consumerId = `module:${consumer}`;
      if (visible.has(producerId) && visible.has(consumerId)) {
        focusModulePair(producer, consumer);
        return;
      }
      // A flow's producer/consumer can sit inside collapsed containers.
      // Focus the rendered edge endpoints (the nearest visible containers)
      // instead of leaving the unreadable overview scale in place.
      const edge = flowId
        ? flow
            .getEdges()
            .find(
              (candidate) =>
                (candidate.data as { flowId?: string } | undefined)?.flowId ===
                flowId,
            )
        : undefined;
      if (edge && visible.has(edge.source) && visible.has(edge.target)) {
        focusModulePair(
          edge.source.replace(/^module:/, ""),
          edge.target.replace(/^module:/, ""),
        );
      }
    },
    [flow, focusModulePair],
  );
  const expandAll = useCallback(() => {
    if (!currentRef.current) return;
    // Paint the button state first so the click always has feedback inside
    // one frame; the heavier scene/edge commit follows after that paint.
    expandPendingKeyRef.current = layoutKey;
    const button = document.getElementById("expand-all");
    if (button) {
      button.textContent = "展开中…";
      button.setAttribute("aria-busy", "true");
      (button as HTMLButtonElement).disabled = true;
    }
    setExpandPending(true);
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const model = currentRef.current;
        if (!model) {
          setExpandPending(false);
          return;
        }
        commitView({
          ...viewRef.current,
          expandedModules: new Set(
            [...model.index.modules]
              .filter(([, module]) => Boolean(module.children?.length))
              .map(([id]) => id),
          ),
          focus: undefined,
          dataFocus: undefined,
        });
        setActiveChainId(undefined);
        cameraRef.current = { kind: "fit" };
      }, 0);
    });
  }, [commitView, layoutKey]);

  useEffect(() => {
    if (!expandPending) return;
    if (layoutKey === expandPendingKeyRef.current) return;
    if (edgeMountComplete) setExpandPending(false);
  }, [expandPending, layoutKey, edgeMountComplete]);

  useEffect(() => {
    if (!expandPending) return;
    const timer = window.setTimeout(() => setExpandPending(false), 3000);
    return () => window.clearTimeout(timer);
  }, [expandPending]);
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
    setViewportVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    if (
      !labelsVisible ||
      !edgeMountComplete ||
      draggingModuleRef.current !== undefined ||
      settlingRef.current
    ) {
      return;
    }
    if (window.__viewerPerf) window.__viewerPerf.labelPending = 1;
    let cancelled = false;
    let timer = 0;
    let frame = 0;
    const cancel = () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      if (frame) window.cancelAnimationFrame(frame);
      timer = 0;
      frame = 0;
      labelJobRef.current?.cancel();
      labelJobRef.current = undefined;
      if (window.__viewerPerf) window.__viewerPerf.labelPending = 0;
    };
    const runSlice = () => {
      frame = 0;
      if (cancelled) return;
      if (
        draggingModuleRef.current !== undefined ||
        settlingRef.current
      ) {
        cancel();
        return;
      }
      const job = labelJobRef.current;
      if (!job) return;
      const started = performance.now();
      const step = job.step(12);
      const elapsed = performance.now() - started;
      perfMetric("labelMs", elapsed);
      perfMetric("labelSlices");
      const perf = window.__viewerPerf;
      if (perf) perf.labelMaxSliceMs = Math.max(perf.labelMaxSliceMs, elapsed);
      if (step.done) {
        labelJobRef.current = undefined;
        perfMetric("labelJobsDone");
        if (window.__viewerPerf) window.__viewerPerf.labelPending = 0;
        if (step.result) {
          (
            window as unknown as { __edgeLabelLayout?: unknown }
          ).__edgeLabelLayout = step.result;
        }
        return;
      }
      frame = window.requestAnimationFrame(runSlice);
    };
    const start = () => {
      frame = 0;
      if (cancelled) return;
      if (
        draggingModuleRef.current !== undefined ||
        settlingRef.current
      ) {
        cancel();
        return;
      }
      const container = containerRef.current;
      if (!container) return;
      const job = createLabelLayoutJob(container, flow.getZoom());
      labelJobRef.current = job;
      perfMetric("labelRuns");
      frame = window.requestAnimationFrame(runSlice);
    };
    const first = window.requestAnimationFrame(() => {
      timer = window.setTimeout(start, 90);
    });
    return () => {
      window.cancelAnimationFrame(first);
      cancel();
    };
  }, [
    layoutEdges,
    labelsVisible,
    edgeMountComplete,
    scene,
    viewportVersion,
    flow,
    draggingModuleId,
    settleVersion,
  ]);

  const flushDragPositions = useCallback(() => {
    dragFrameRef.current = 0;
    const pending = pendingPositionChangesRef.current;
    if (!pending.size) return;
    const previous = dragNodesRef.current;
    pendingPositionChangesRef.current = new Map();
    if (!previous || !scene) return;
    perfMetric("dragFlushes");
    const draggedModuleId = draggingModuleRef.current;
    const draggedPosition =
      draggedModuleId === undefined
        ? undefined
        : pending.get(`module:${draggedModuleId}`);
    let nextOffsets = dragOffsetsRef.current;
    if (draggedModuleId !== undefined && draggedPosition) {
      const positions = sceneModulePositions(scene, nextOffsets);
      const draggedNode = previous.find(
        (node) => node.id === `module:${draggedModuleId}`,
      );
      const parentId = draggedNode?.data.parentId ?? "root";
      const parent =
        parentId === "root"
          ? { x: 0, y: 0 }
          : positions.get(parentId) ?? { x: 0, y: 0 };
      nextOffsets = moveModuleSubtree(
        scene,
        nextOffsets,
        draggedModuleId,
        {
          x: draggedPosition.x + parent.x,
          y: draggedPosition.y + parent.y,
        },
        positions,
      );
      dragOffsetsRef.current = nextOffsets;
    }
    const next = previous.map((node) => {
      const position = pending.get(node.id);
      return position ? { ...node, position } : node;
    });
    const draggedNodeId =
      draggedModuleId === undefined ? undefined : `module:${draggedModuleId}`;
    const baseOffset = draggedNodeId
      ? dragBaseOffsetsRef.current[draggedNodeId] ?? { x: 0, y: 0 }
      : { x: 0, y: 0 };
    const currentOffset = draggedNodeId
      ? nextOffsets[draggedNodeId] ?? baseOffset
      : baseOffset;
    const delta = {
      x: currentOffset.x - baseOffset.x,
      y: currentOffset.y - baseOffset.y,
    };
    const dragStarted = performance.now();
    const nextEdges = buildDragEdges({
      baseEdges: dragEdgesRef.current ?? dragBaseEdgesRef.current,
      affectedEdgeIds: dragAffectedEdgeIdsRef.current,
      movedModuleIds: dragMovedModuleIdsRef.current,
      delta,
      baseGeometry: dragBaseGeometryRef.current,
      activeChainId,
      queryActive: queryHighlight !== undefined,
    });
    let fastPaths = 0;
    for (const edge of nextEdges) {
      if (
        dragAffectedEdgeIdsRef.current.has(edge.id) &&
        edge.data?.dragPath !== undefined
      ) {
        fastPaths++;
      }
    }
    perfMetric("dragAffectedEdges", dragAffectedEdgeIdsRef.current.size);
    perfMetric("dragFastPaths", fastPaths);
    perfMetric(
      "dragFallbacks",
      dragAffectedEdgeIdsRef.current.size - fastPaths,
    );
    perfMetric("dragMs", performance.now() - dragStarted);
    dragEdgesRef.current = nextEdges;
    dragNodesRef.current = next;
    setDragNodes(next);
    setDragEdges(nextEdges);
  }, [scene, activeChainId, queryHighlight]);
  const onNodesChange = useCallback(
    (changes: NodeChangeset<ViewerFlowNode>) => {
      if (draggingModuleRef.current === undefined) return;
      const positionChanges = changes
        .getByType("position")
        .filter((change) => change.position !== undefined);
      if (!positionChanges.length) return;
      perfMetric("nodeChanges", positionChanges.length);
      for (const change of positionChanges) {
        if (change.position) {
          pendingPositionChangesRef.current.set(change.id, change.position);
        }
      }
      if (!dragFrameRef.current) {
        dragFrameRef.current = window.requestAnimationFrame(() =>
          flushDragPositions(),
        );
      }
    },
    [flushDragPositions],
  );

  useEffect(() => {
    if (draggingModuleId === undefined) return;
    applyDragEdgeClasses(containerRef.current, dragAffectedEdgeIdsRef.current);
  }, [draggingModuleId]);

  useEffect(() => {
    nodeOffsetsRef.current = nodeOffsets;
    try {
      sessionStorage.setItem(nodeOffsetsKey, JSON.stringify(nodeOffsets));
    } catch {
      // Session storage may be unavailable in hardened contexts.
    }
  }, [nodeOffsets]);

  const onNodeDragStart: OnNodeDrag<ViewerFlowNode> = useCallback(
    (_event, node) => {
      if (node.type !== "module" || !scene) return;
      const settledEdges = dragStickyRef.current
        ? stickyLayoutEdgesRef.current
        : undefined;
      dragStickyRef.current = false;
      stickyLayoutEdgesRef.current = undefined;
      if (dragFrameRef.current) window.cancelAnimationFrame(dragFrameRef.current);
      dragFrameRef.current = 0;
      if (settleFrameRef.current) {
        window.cancelAnimationFrame(settleFrameRef.current);
        settleFrameRef.current = 0;
      }
      settlingRef.current = false;
      settleStartPendingRef.current = false;
      settleEdgesRef.current = undefined;
      settleIndexRef.current = 0;
      settleNodeTargetRef.current = undefined;
      settleNodeIndexRef.current = 0;
        pendingPositionChangesRef.current.clear();
      dragNodesRef.current = nodes;
      setDragNodes(nodes);
      dragOffsetsRef.current = nodeOffsetsRef.current;
      dragBaseOffsetsRef.current = nodeOffsetsRef.current;
      const movedModuleIds = new Set(
        descendantModuleIds(scene, node.data.module.id),
      );
      dragMovedModuleIdsRef.current = movedModuleIds;
      const liveEdges = dragEdgesRef.current;
      // After a settle the rendered edges are no longer in drag state, but
      // the sticky layout array still carries the routed geometry for the
      // current offsets. Reuse it so a second drag starts without re-running
      // the router for all 237 edges in one commit.
      const baseEdges =
        liveEdges ??
        settledEdges ??
        (edgeMountComplete
          ? layoutEdges
          : layoutEdges.slice(0, edgeMountLimitRef.current));
      const affectedEdgeIds = new Set<string>();
      for (const edge of baseEdges) {
        if (
          movedModuleIds.has(moduleIdForNode(edge.source)) ||
          movedModuleIds.has(moduleIdForNode(edge.target))
        ) {
          affectedEdgeIds.add(edge.id);
        }
      }
      dragAffectedEdgeIdsRef.current = affectedEdgeIds;
      dragBaseGeometryRef.current = captureEdgeGeometry(
        containerRef.current,
        affectedEdgeIds,
      );
      dragBaseEdgesRef.current = baseEdges;
      dragEdgesRef.current = baseEdges;
      setDragEdges(baseEdges);
      applyDragEdgeClasses(containerRef.current, affectedEdgeIds);
      draggingModuleRef.current = node.data.module.id;
      setDraggingModuleId(node.data.module.id);
    },
    [nodes, layoutEdges, scene, edgeMountComplete],
  );

  const finishSettle = useCallback(() => {
    if (settleFrameRef.current) {
      window.cancelAnimationFrame(settleFrameRef.current);
      settleFrameRef.current = 0;
    }
    restoreDragEdgeClasses(
      containerRef.current,
      settleEdgesRef.current ?? [],
    );
    settlingRef.current = false;
    settleStartPendingRef.current = false;
    settleEdgesRef.current = undefined;
    settleIndexRef.current = 0;
    settleNodeTargetRef.current = undefined;
    settleNodeIndexRef.current = 0;
    dragNodesRef.current = undefined;
    dragEdgesRef.current = undefined;
    dragBaseEdgesRef.current = [];
    dragBaseGeometryRef.current = new Map();
    dragAffectedEdgeIdsRef.current = new Set();
    dragMovedModuleIdsRef.current = new Set();
    dragBaseOffsetsRef.current = {};
    settleStepAtRef.current = 0;
    settleNodeChunkRef.current = initialSettleNodeChunk;
    settleEdgeChunkRef.current = initialSettleEdgeChunk;
    // Keep the settled node/edge arrays rendered. They already hold the exact
    // final geometry, so switching back to the freshly-built arrays here would
    // re-render every edge and re-run the router in one long commit.
    dragStickyRef.current = true;
    stickyLayoutEdgesRef.current = dragStickyLayoutRef.current;
    draggingModuleRef.current = undefined;
    setDraggingModuleId(undefined);
    setSettleVersion((version) => version + 1);
  }, []);

  // Settling hands React Flow the exact post-drop geometry. Each step has to
  // stay well under a long task, but repeating 70+ setTimeout rounds would
  // stretch the transition over seconds. Grow the batch while steps stay
  // cheap, shrink it as soon as one step starts to crowd the frame budget.
  const tuneSettleChunks = useCallback(() => {
    const now = performance.now();
    const previous = settleStepAtRef.current;
    settleStepAtRef.current = now;
    if (!previous) return;
    const interval = now - previous;
    if (interval > 45) {
      // One expensive route can dominate a whole slice. Drop to a single
      // edge so the next frame holds only that route, then let the cheap
      // edges rebuild the batch below.
      settleEdgeChunkRef.current = 1;
      settleNodeChunkRef.current = Math.max(
        1,
        settleNodeChunkRef.current - 1,
      );
    } else if (interval > 24) {
      settleNodeChunkRef.current = Math.max(
        1,
        settleNodeChunkRef.current - 1,
      );
      settleEdgeChunkRef.current = Math.max(
        1,
        settleEdgeChunkRef.current - 2,
      );
    } else if (interval < 18) {
      settleNodeChunkRef.current = Math.min(
        3,
        settleNodeChunkRef.current + 1,
      );
      settleEdgeChunkRef.current = Math.min(
        8,
        settleEdgeChunkRef.current + 2,
      );
    }
  }, []);

  // Yield to the compositor between settle slices. rAF keeps each slice
  // aligned with a paint so a slice that fits the frame budget costs no
  // dropped frame, instead of landing mid-frame via a clamped setTimeout.
  const scheduleSettleStep = useCallback((run: () => void) => {
    if (settleFrameRef.current) {
      window.cancelAnimationFrame(settleFrameRef.current);
    }
    settleFrameRef.current = window.requestAnimationFrame(() => {
      settleFrameRef.current = 0;
      if (!settlingRef.current) return;
      run();
    });
  }, []);

  const runSettleChunk = useCallback(() => {
    if (!settlingRef.current) return;
    const exactEdges = settleEdgesRef.current;
    const current = dragEdgesRef.current;
    if (!exactEdges || !current) {
      finishSettle();
      return;
    }
    const start = settleIndexRef.current;
    if (start >= exactEdges.length) {
      finishSettle();
      return;
    }
    tuneSettleChunks();
    const end = Math.min(
      exactEdges.length,
      start + settleEdgeChunkRef.current,
    );
    const next = current.slice();
    for (let index = start; index < end; index++) {
      const exact = exactEdges[index];
      if (exact) next[index] = exact;
    }
    dragEdgesRef.current = next;
    settleIndexRef.current = end;
    perfMetric("settleChunks");
    setDragEdges(next);
    scheduleSettleStep(
      end >= exactEdges.length ? finishSettle : runSettleChunk,
    );
  }, [finishSettle, scheduleSettleStep, tuneSettleChunks]);

  const runSettleNodeBatch = useCallback(() => {
    if (!settlingRef.current) return;
    const target = settleNodeTargetRef.current;
    const current = dragNodesRef.current;
    if (!target || !current) {
      runSettleChunk();
      return;
    }
    const start = settleNodeIndexRef.current;
    if (start >= target.length) {
      settleNodeTargetRef.current = undefined;
      dragNodesRef.current = undefined;
      setDragNodes(undefined);
      runSettleChunk();
      return;
    }
    tuneSettleChunks();
    const end = Math.min(
      target.length,
      start + settleNodeChunkRef.current,
    );
    const next = current.slice();
    for (let index = start; index < end; index++) {
      const node = target[index];
      if (node) next[index] = node;
    }
    settleNodeIndexRef.current = end;
    dragNodesRef.current = next;
    setDragNodes(next);
    scheduleSettleStep(runSettleNodeBatch);
  }, [runSettleChunk, scheduleSettleStep, tuneSettleChunks]);

  const startSettle = useCallback(
    (exactEdges: FlowEdge[], nextNodes: ViewerFlowNode[]) => {
      dragStickyLayoutRef.current = exactEdges;
      const current = dragEdgesRef.current;
      if (!current?.length || !exactEdges.length) {
        finishSettle();
        return;
      }
      const byId = new Map(exactEdges.map((edge) => [edge.id, edge]));
      settleEdgesRef.current = current.map(
        (edge) => byId.get(edge.id) ?? edge,
      );
      settleNodeTargetRef.current = nextNodes;
      settleNodeIndexRef.current = 0;
      settleIndexRef.current = 0;
      settleStepAtRef.current = 0;
      settleNodeChunkRef.current = initialSettleNodeChunk;
      settleEdgeChunkRef.current = initialSettleEdgeChunk;
      if (dragNodesRef.current && nextNodes.length) {
        runSettleNodeBatch();
      } else {
        runSettleChunk();
      }
    },
    [finishSettle, runSettleChunk, runSettleNodeBatch],
  );

  const onNodeDragStop: OnNodeDrag<ViewerFlowNode> = useCallback(
    (_event, node) => {
      if (node.type !== "module") return;
      if (dragFrameRef.current) {
        window.cancelAnimationFrame(dragFrameRef.current);
        dragFrameRef.current = 0;
      }
      // Apply a final position batch that arrived after the last animation
      // frame so release cannot snap back by one frame.
      flushDragPositions();
      const nextOffsets = dragOffsetsRef.current;
      settlingRef.current = true;
      settleStartPendingRef.current = false;
      draggingModuleRef.current = undefined;
      if (nextOffsets !== nodeOffsetsRef.current) {
        nodeOffsetsRef.current = nextOffsets;
        settleStartPendingRef.current = true;
        setNodeOffsets(nextOffsets);
      } else {
        startSettle(layoutEdges, layoutNodes);
      }
      trace("paint", "drag-stop", {
        module: node.data.module.id,
        x: node.position.x,
        y: node.position.y,
      });
    },
    [flushDragPositions, layoutEdges, layoutNodes, startSettle, trace],
  );

  useEffect(() => {
    if (!settlingRef.current || !settleStartPendingRef.current) return;
    settleStartPendingRef.current = false;
    startSettle(layoutEdges, layoutNodes);
  }, [layoutEdges, layoutNodes, startSettle]);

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
        const nextScene = deriveScene(result.model, next, {
          dataBands: false,
          geometry: false,
        });
        const box = cameraFor(nextScene, next);

        acceptRemoteRef.current = false;
        loopRef.current?.pause();
        cameraRef.current = box ? { kind: "box", box } : { kind: "fit" };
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
        setActiveChainId(undefined);
        setChainStepsOpen(window.innerWidth > 760);
        lastFocusPairRef.current = undefined;
        focusRequestRef.current += 1;
        draggingModuleRef.current = undefined;
        setDraggingModuleId(undefined);
        setNodeOffsets((offsets) => {
          const retained = Object.fromEntries(
            Object.entries(offsets).filter(([id]) =>
              result.index.modules.has(id),
            ),
          );
          return Object.keys(retained).length === Object.keys(offsets).length
            ? offsets
            : retained;
        });
        pendingStatusRef.current = {
          text: `已载入本地模型：${file.name} · ${
            __SMV_STATIC__ ? "静态模型已暂停" : "服务端轮询已暂停"
          }`,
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
    setStatus({
      text: __SMV_STATIC__ ? "正在重新读取内嵌模型…" : "正在重新读取服务端模型…",
      state: "loading",
    });
    trace("upload", "restore");
    void loopRef.current?.resume();
  }, [modelSource, trace]);

  const actions = useMemo(() => ({ select }), [select]);
  const breadcrumbs = scene?.breadcrumbs ?? [];

  return (
    <ViewerContext.Provider value={actions}>
      <div
        className="app-shell"
        data-top-guide={topGuideVisible ? "shown" : "hidden"}
      >
        <p
          id="status"
          className="status-sr"
          data-state={status.state}
          data-model-source={modelSource}
          data-model-id={current?.model.id}
          data-uploading={uploading ? "true" : "false"}
          data-visually-hidden="true"
          role="status"
          aria-live="polite"
        >
          {status.text}
        </p>

        {flowChains.length ? (
          <section
            id="flow-guide"
            ref={topGuideRef}
            className="flow-guide"
            aria-label="流向语义与可追踪链路"
            data-active-chain={activeChainId ?? ""}
            data-steps-open={chainStepsOpen ? "true" : "false"}
            hidden={!topGuideVisible}
          >
            <div className="flow-legend" aria-label="流类别图例">
              <span className="flow-guide-title">流向图例</span>
              {Object.entries(flowKindLabels).map(([kind, label]) => (
                <span key={kind} className="flow-legend-item" data-kind={kind}>
                  <i aria-hidden="true" />
                  {label}
                </span>
              ))}
            </div>
            <div className="flow-chains" aria-label="选择完整链路">
              <span className="flow-guide-title">可追踪链路</span>
              <button
                id="all-chains"
                type="button"
                className={activeChainId === undefined ? "active" : ""}
                onClick={() => activateChain()}
              >
                全部链路
              </button>
              {flowChains.map((chain) => (
                <button
                  key={chain.id}
                  type="button"
                  className={activeChainId === chain.id ? "active" : ""}
                  data-chain-id={chain.id}
                  data-chain-connected={chain.connected}
                  onClick={() => activateChain(chain.id)}
                >
                  {chain.name}
                  <span>
                    {chain.steps.length} 段 · {chain.connected ? "连通" : "未连通"}
                  </span>
                </button>
              ))}
              {activeChain ? (
                <button
                  id="toggle-chain-steps"
                  type="button"
                  aria-pressed={chainStepsOpen}
                  onClick={toggleChainSteps}
                >
                  {chainStepsOpen ? "收起步骤" : "展开步骤"}
                </button>
              ) : null}
            </div>
            {activeChain ? (
              <p className="flow-guide-hint">
                点击任一步骤可聚焦该段的产生方与接收方；步骤卡片可直接读出方向、载荷与触发/结果。
              </p>
            ) : null}
            {activeChain ? (
              <ol
                className="flow-chain-steps"
                data-chain-id={activeChain.id}
                aria-label={`${activeChain.name} 链路步骤`}
              >
                {activeChain.steps.map((step) => (
                  <li
                    key={`${step.connectionIndex}:${step.flow.id}`}
                    className={`kind-${step.flow.kind}`}
                    data-flow-id={step.flow.id}
                    data-flow-step={step.step}
                    data-flow-producer={step.flow.producer}
                    data-flow-consumer={step.flow.consumer}
                    data-flow-kind={step.flow.kind}
                    data-flow-payload={step.flow.payload}
                    role="button"
                    tabIndex={0}
                    title="点击聚焦这一段"
                    aria-label={`聚焦第 ${step.step} 段：${moduleName(step.flow.producer)} 到 ${moduleName(step.flow.consumer)}`}
                    onClick={() =>
                      focusFlowStep(step.flow.producer, step.flow.consumer, step.flow.id)
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        focusFlowStep(step.flow.producer, step.flow.consumer, step.flow.id);
                      }
                    }}
                  >
                    <b>{step.step}</b>
                    <span className={`flow-step-kind kind-${step.flow.kind}`}>
                      {flowKindLabels[step.flow.kind] ?? step.flow.kind} ·{" "}
                      {flowDirectionLabels[step.flow.direction] ?? step.flow.direction}
                    </span>
                    <span className="flow-step-path">
                      <span className="flow-step-role">产生</span>{" "}
                      {moduleName(step.flow.producer)}
                      <span className="flow-step-arrow" aria-hidden="true">
                        →
                      </span>
                      <span className="flow-step-role">接收</span>{" "}
                      {moduleName(step.flow.consumer)}
                    </span>
                    <span className="flow-step-payload">
                      载荷 {flowDataName(step.flow.payload)}
                    </span>
                    <span className="flow-step-detail">
                      {step.flow.trigger ?? step.flow.postcondition}
                    </span>
                  </li>
                ))}
              </ol>
            ) : null}
          </section>
        ) : null}

        {queryOpen && current ? (
          <QueryPanel
            key={current.model.id}
            model={current.model}
            index={current.index}
            catalog={catalog}
            onLocateFlow={locateFlow}
            onLocateModule={locateModule}
          />
        ) : null}

        <figure className="canvas-panel">
          <nav className="toolbar" aria-label="浏览控制">
            <button
              id="query-toggle"
              type="button"
              className={queryOpen ? "active" : undefined}
              aria-expanded={queryOpen}
              aria-controls="query-panel"
              disabled={!current}
              onClick={() => setQueryOpen((value) => !value)}
            >
              {queryOpen ? "关闭查询" : "查询"}
            </button>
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
              id="expand-all"
              type="button"
              onClick={expandAll}
              disabled={expandingUi}
              aria-busy={expandingUi}
            >
              {expandPending
                ? "展开中…"
                : expandingEdges
                  ? `展开中 ${edgeMountLimit}/${layoutEdges.length}`
                  : "展开全部"}
            </button>
            <button
              id="refresh"
              type="button"
              disabled={modelSource !== "server"}
              title={
                modelSource === "local"
                  ? "本地模型模式下暂停服务端刷新"
                  : modelSource === "static"
                    ? "静态模型已内嵌，无需刷新"
                    : "从服务端重新读取模型"
              }
              onClick={() => {
                loopRef.current?.refresh();
              }}
            >
              刷新
            </button>
            <button
              id="copy-reference"
              type="button"
              onClick={() => void copyReference()}
            >
              复制引用
            </button>
            <button
              id="toggle-labels"
              type="button"
              aria-pressed={!labelsVisible}
              onClick={() => setLabelsVisible((value) => !value)}
            >
              {labelsVisible ? "隐藏名称" : "显示名称"}
            </button>
            <label className="edge-style">
              <span>连线</span>
              <select
                id="edge-variant"
                value={edgeVariant}
                onChange={(event) =>
                  setEdgeVariant(event.target.value as EdgeVariant)
                }
              >
                <option value="straight">直线</option>
                <option value="bezier">曲线</option>
                <option value="smoothstep">折线</option>
              </select>
            </label>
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
            <button
              id="toggle-top-guide"
              type="button"
              aria-expanded={topGuideVisible}
              aria-controls="flow-guide"
              disabled={!flowChains.length}
              onClick={toggleTopGuide}
            >
              {topGuideVisible ? "隐藏顶部" : "显示顶部"}
            </button>
          </nav>
          <div
            className="react-flow-canvas"
            ref={containerRef}
            data-labels={labelsVisible ? "shown" : "hidden"}
            data-edge-variant={edgeVariant}
          >
            <ReactFlow
              id="native-flow"
              nodes={nodes}
              edges={renderedEdges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultViewport={savedViewportRef.current}
              fitView={false}
              minZoom={0.08}
              maxZoom={2.5}
              nodesDraggable
              nodesConnectable={false}
              nodesFocusable={false}
              edgesReconnectable={false}
              edgesFocusable={false}
              elementsSelectable={false}
              panOnDrag
              autoPanOnNodeDrag={false}
              zoomOnScroll
              zoomOnPinch
              preventScrolling
              onNodesChange={onNodesChange}
              onNodeDragStart={onNodeDragStart}
              onNodeDragStop={onNodeDragStop}
              onMoveEnd={onMoveEnd}
              onNodeClick={onNodeClick}
              onEdgeClick={onEdgeClick}
              onPaneClick={() => {
                setQueryHighlight(undefined);
                select(undefined);
              }}
              proOptions={{ hideAttribution: true }}
            >
              <Background
                variant={BackgroundVariant.Dots}
                gap={20}
                size={1}
                color="var(--flow-dot, #cbd8d9)"
              />
              <Controls showInteractive={false} />
              {activeChainId || draggingModuleId !== undefined ? null : (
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
              )}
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

        {toast ? (
          <div
            className="viewer-toast"
            data-state={toast.state}
            role="presentation"
            aria-hidden="true"
          >
            {toast.text}
          </div>
        ) : null}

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
