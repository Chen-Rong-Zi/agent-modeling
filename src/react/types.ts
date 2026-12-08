import type { Edge, Node } from "@xyflow/react";
import type { SceneEndpoint, SceneModule, Selection } from "../view.js";
import type { ConnectionFlow } from "../model.js";

export type HandleRole = "source" | "target";
export type HandleSide = "left" | "right" | "top" | "bottom";

export interface HandleSpec {
  id: string;
  role: HandleRole;
  side: HandleSide;
  top: number;
  left: number;
  label: string;
  fullLabel: string;
  scopeId: string;
  portId?: string;
  unresolved: boolean;
  boundary?: BoundaryPort;
}

export interface BoundaryPort {
  id: string;
  side: HandleSide;
  x: number;
  y: number;
}

export type ModuleNodeData = {
  kind: "module";
  module: SceneModule;
  parentId: string;
  selected: boolean;
  highlighted: boolean;
  depth: number;
  handles: HandleSpec[];
  unresolved: boolean;
} & Record<string, unknown>;

export type RouteSegmentKind =
  | "trunk"
  | "source-binding"
  | "target-binding";

export type FlowEdgeData = {
  kind: "flow";
  routeIndex: number;
  segmentKind: RouteSegmentKind;
  dataId: string;
  scopeId: string;
  endpoint: SceneEndpoint["original"];
  role: "source" | "via" | "target";
  flowId: string;
  flow?: ConnectionFlow;
  flowKind?: ConnectionFlow["kind"];
  flowDirection?: ConnectionFlow["direction"];
  flowChains?: ConnectionFlow["chains"];
  flowProducer?: string;
  flowConsumer?: string;
  flowPayload?: string;
  flowTrigger?: string;
  flowPostcondition?: string;
  variant: EdgeVariant;
  labelOffset: { x: number; y: number };
  sourceSide: HandleSide;
  targetSide: HandleSide;
  obstacles: {
    id?: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }[];
  sourceRect?: { x: number; y: number; width: number; height: number };
  targetRect?: { x: number; y: number; width: number; height: number };
  highlighted: boolean;
  dimmed: boolean;
  labelVisible: boolean;
  sourceHandle: string;
  targetHandle: string;
  boundaryPort?: string;
  boundarySide?: HandleSide;
  boundaryAnchor?: { x: number; y: number };
  sourceBoundaryPort?: string;
  targetBoundaryPort?: string;
  sourceBoundaryAnchor?: { x: number; y: number };
  targetBoundaryAnchor?: { x: number; y: number };
  connectionIndex?: number;
  targetIndex?: number;
  queryHighlighted?: boolean;
  dragPath?: string;
  dragLabelX?: number;
  dragLabelY?: number;
} & Record<string, unknown>;

export type ModuleFlowNode = Node<ModuleNodeData, "module">;
export type ViewerFlowNode = ModuleFlowNode;
export type FlowEdge = Edge<FlowEdgeData>;

export type EdgeVariant = "smoothstep" | "bezier" | "straight";

export type ViewerSelection = Selection;
