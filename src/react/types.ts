import type { Edge, Node } from "@xyflow/react";
import type { SceneEndpoint, SceneModule, Selection } from "../view.js";

export type HandleRole = "source" | "target";

export interface HandleSpec {
  id: string;
  role: HandleRole;
  side: "left" | "right";
  top: number;
  label: string;
  fullLabel: string;
  scopeId: string;
  portId?: string;
  unresolved: boolean;
}

export type ModuleNodeData = {
  kind: "module";
  module: SceneModule;
  selected: boolean;
  depth: number;
  handles: HandleSpec[];
  unresolved: boolean;
} & Record<string, unknown>;

export type FlowEdgeData = {
  kind: "flow";
  routeIndex: number;
  dataId: string;
  scopeId: string;
  endpoint: SceneEndpoint["original"];
  role: "source" | "via" | "target";
  flowId: string;
  variant: EdgeVariant;
  labelOffset: number;
} & Record<string, unknown>;

export type ModuleFlowNode = Node<ModuleNodeData, "module">;
export type ViewerFlowNode = ModuleFlowNode;
export type FlowEdge = Edge<FlowEdgeData>;

export type EdgeVariant = "smoothstep" | "bezier" | "straight";

export type ViewerSelection = Selection;
