import {
  BaseEdge,
  EdgeText,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
  type EdgeProps,
} from "@xyflow/react";
import { routeEdge } from "./edge-routing.js";
import type { FlowEdge } from "./types.js";

export function DataFlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  style,
  interactionWidth,
  label,
  labelStyle,
  labelShowBg,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
  data,
  source,
  target,
}: EdgeProps<FlowEdge>) {
  // A boundary port is a single logical connection point shared by the
  // internal binding segment and the external trunk segment. React Flow
  // derives each segment's endpoint from its own Handle measurement, and a
  // flipped boundary handle can be measured one handle-width away from the
  // anchor. Route both segments from the shared anchor so the two path
  // endpoints coincide exactly regardless of handle side or measurement.
  const sourcePoint = data?.sourceBoundaryAnchor ?? { x: sourceX, y: sourceY };
  const targetPoint = data?.targetBoundaryAnchor ?? { x: targetX, y: targetY };
  const params = {
    sourceX: sourcePoint.x,
    sourceY: sourcePoint.y,
    sourcePosition,
    targetX: targetPoint.x,
    targetY: targetPoint.y,
    targetPosition,
  };
  const routed =
    data?.variant === "bezier"
      ? routeEdge({
          source: sourcePoint,
          target: targetPoint,
          sourceSide: data.sourceSide ?? "right",
          targetSide: data.targetSide ?? "left",
          obstacles: data.obstacles ?? [],
          ...(data.sourceRect ? { sourceRect: data.sourceRect } : {}),
          ...(data.targetRect ? { targetRect: data.targetRect } : {}),
        })
      : undefined;
  const [path, labelX, labelY] =
    data?.variant === "straight"
      ? getStraightPath(params)
      : data?.variant === "smoothstep"
        ? getSmoothStepPath({ ...params, borderRadius: 8, offset: 10 })
        : routed
          ? [routed.path, routed.labelX, routed.labelY]
          : getBezierPath({ ...params, curvature: 0.25 });
  const highlighted = Boolean(data?.highlighted);
  const edgeStyle = highlighted
    ? { ...style, strokeWidth: 4.2 }
    : style;
  const labelText = typeof label === "string" ? label.trim() : label;
  const semanticTitle = data?.flow
    ? [
        data.flowKind,
        data.flowDirection,
        `producer: ${data.flowProducer}`,
        `consumer: ${data.flowConsumer}`,
        `payload: ${data.flowPayload}`,
        data.flowTrigger ? `trigger: ${data.flowTrigger}` : "",
        data.flowPostcondition ? `postcondition: ${data.flowPostcondition}` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined;

  return (
    <g
      className={`flow-edge-content${data?.flowKind ? ` flow-edge-kind-${data.flowKind}` : ""}`}
      data-route-index={data?.routeIndex}
      data-segment-kind={data?.segmentKind}
      data-data-id={data?.dataId}
      data-flow-id={data?.flowId}
      data-flow-chains={data?.flowChains ? JSON.stringify(data.flowChains) : undefined}
      data-flow-kind={data?.flowKind}
      data-flow-direction={data?.flowDirection}
      data-flow-producer={data?.flowProducer}
      data-flow-consumer={data?.flowConsumer}
      data-flow-payload={data?.flowPayload}
      data-flow-trigger={data?.flowTrigger}
      data-flow-postcondition={data?.flowPostcondition}
      data-source-node={source}
      data-source-handle={data?.sourceHandle}
      data-target-node={target}
      data-target-handle={data?.targetHandle}
      data-source-boundary-port={data?.sourceBoundaryPort}
      data-target-boundary-port={data?.targetBoundaryPort}
      data-source-boundary-anchor={
        data?.sourceBoundaryAnchor
          ? JSON.stringify(data.sourceBoundaryAnchor)
          : undefined
      }
      data-target-boundary-anchor={
        data?.targetBoundaryAnchor
          ? JSON.stringify(data.targetBoundaryAnchor)
          : undefined
      }
      data-endpoint={data?.endpoint?.join("/")}
    >
      {semanticTitle ? <title>{semanticTitle}</title> : null}
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={edgeStyle}
        interactionWidth={interactionWidth}
        className={`flow-edge-path${highlighted ? " highlighted" : ""}`}
      />
      {labelText ? (
        <EdgeText
          x={labelX + (data?.labelOffset?.x ?? 0)}
          y={labelY + (data?.labelOffset?.y ?? 0)}
          label={label}
          labelStyle={labelStyle}
          labelShowBg={labelShowBg}
          labelBgStyle={labelBgStyle}
          labelBgPadding={labelBgPadding}
          labelBgBorderRadius={labelBgBorderRadius}
          className={`flow-edge-label${highlighted ? " highlighted" : ""}`}
        />
      ) : null}
    </g>
  );
}
