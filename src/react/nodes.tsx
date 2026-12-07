import { Handle, Position, type NodeProps } from "@xyflow/react";
import type { CSSProperties, KeyboardEvent, MouseEvent } from "react";
import type { HandleSpec, ModuleFlowNode } from "./types.js";
import { useViewerActions } from "./viewer-context.js";

function activate(
  event: MouseEvent | KeyboardEvent,
  run: () => void,
) {
  event.stopPropagation();
  run();
}

function stopPointer(event: { stopPropagation(): void }) {
  event.stopPropagation();
}

function Handles({ handles }: { handles: HandleSpec[] }) {
  return (
    <>
      {handles.map((handle) => (
        <Handle
          key={handle.id}
          id={handle.id}
          type={handle.role}
          position={handle.side === "left" ? Position.Left : Position.Right}
          isConnectable={false}
          className={`boundary-handle${handle.unresolved ? " unresolved" : ""}`}
          style={{ top: handle.top } as CSSProperties}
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

export function ModuleNode({ data }: NodeProps<ModuleFlowNode>) {
  const actions = useViewerActions();
  const { module, selected, unresolved } = data;
  const select = (event: MouseEvent | KeyboardEvent) => {
    activate(event, () => actions.select({ kind: "module", id: module.id }));
  };
  return (
    <div
      className={`module-node module-node-native${selected ? " selected" : ""}`}
      data-kind="module"
      data-id={module.id}
      data-occurrence={`module:${module.id}`}
      style={{ width: "100%", height: "100%" }}
      onPointerDown={stopPointer}
      onMouseDown={stopPointer}
      onTouchStart={stopPointer}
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
}
