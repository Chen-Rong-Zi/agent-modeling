import { Handle, Position, type NodeProps } from "@xyflow/react";
import { memo, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import type { HandleSpec, ModuleFlowNode } from "./types.js";
import { useViewerActions } from "./viewer-context.js";

const positions = {
  left: Position.Left,
  right: Position.Right,
  top: Position.Top,
  bottom: Position.Bottom,
} as const;

function activate(
  event: MouseEvent | KeyboardEvent,
  run: () => void,
) {
  event.stopPropagation();
  run();
}

function Handles({ handles }: { handles: HandleSpec[] }) {
  return (
    <>
      {handles.map((handle) => (
        <Handle
          key={handle.id}
          id={handle.id}
          type={handle.role}
          position={positions[handle.side]}
          isConnectable={false}
          className={`boundary-handle${handle.unresolved ? " unresolved" : ""}`}
          style={
            (handle.boundary
              ? {
                  ...(handle.side === "left" || handle.side === "right"
                    ? { top: handle.top }
                    : { left: handle.left }),
                  // React Flow offsets a handle by half its size along the
                  // side normal. A boundary anchor is the shared connection
                  // point, so flip that normal offset: the handle's outer edge
                  // (the edge path endpoint) sits on the corner/edge.
                  transform:
                    handle.side === "left"
                      ? "translate(50%, -50%)"
                      : handle.side === "right"
                        ? "translate(-50%, -50%)"
                        : handle.side === "top"
                          ? "translate(-50%, 50%)"
                          : "translate(-50%, -50%)",
                }
              : handle.side === "left" || handle.side === "right"
                ? { top: handle.top }
                : { left: handle.left }) as CSSProperties
          }
          data-handle-key={handle.id}
          data-handle-role={handle.role}
          data-handle-side={handle.side}
          data-scope={handle.scopeId}
          data-port={handle.portId}
          data-label={handle.label}
          aria-label={handle.fullLabel}
          title={handle.fullLabel}
        />
      ))}
    </>
  );
}

export const ModuleNode = memo(function ModuleNode({
  data,
}: NodeProps<ModuleFlowNode>) {
  const actions = useViewerActions();
  const { module, parentId, selected, unresolved, depth, highlighted } = data;
  const select = (event: MouseEvent | KeyboardEvent) => {
    activate(event, () => actions.select({ kind: "module", id: module.id }));
  };
  return (
    <div
      className={`module-node module-node-native${selected ? " selected" : ""}${highlighted ? " query-highlighted" : ""}`}
      data-kind="module"
      data-id={module.id}
      data-parent-id={parentId}
      data-depth={depth}
      data-query-highlight={highlighted ? "true" : "false"}
      data-occurrence={`module:${module.id}`}
      style={{ width: "100%", height: "100%" }}
    >
      <div className="module-frame" aria-hidden="true" />
      <button
        type="button"
        className="module-hit"
        onClick={select}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            select(event);
          }
        }}
        aria-label={`${module.name} 模块`}
      >
        <span className="module-title">{module.name}</span>
        <span className="module-meta">模块</span>
        {module.children.length ? (
          <span className="module-action" aria-hidden="true">
            {selected ? "−" : "＋"}
          </span>
        ) : null}
      </button>
      {unresolved ? (
        <span className="module-unresolved">内部承接未说明</span>
      ) : null}
      <Handles handles={data.handles} />
    </div>
  );
});
