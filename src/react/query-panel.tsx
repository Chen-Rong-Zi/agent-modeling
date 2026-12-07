import { useMemo, useState } from "react";
import type { AuthoredModel, ModelIndex } from "../model.js";
import {
  flowModules,
  queryFlowRecords,
  queryFlowsByModel,
  type FlowRecord,
} from "../query.js";

interface QueryPanelProps {
  model: AuthoredModel;
  index: ModelIndex;
  catalog: FlowRecord[];
  onLocateFlow(flow: FlowRecord): void;
  onLocateModule(flow: FlowRecord, moduleId: string): void;
}

type QueryMode = "model" | "flow";

function moduleName(index: ModelIndex, id: string): string {
  return index.modules.get(id)?.name ?? id;
}

function flowLabel(flow: FlowRecord, index: ModelIndex): string {
  return `${flow.flowId} · ${flow.flowName} · ${moduleName(index, flow.sourceModuleId)} → ${moduleName(index, flow.targetModuleId)}`;
}

export function QueryPanel({
  model,
  index,
  catalog,
  onLocateFlow,
  onLocateModule,
}: QueryPanelProps) {
  const [mode, setMode] = useState<QueryMode>("model");
  const [modelQuery, setModelQuery] = useState("");
  const [flowQuery, setFlowQuery] = useState("");
  const [selectedFlowKey, setSelectedFlowKey] = useState<string>();

  const modelResult = useMemo(
    () => queryFlowsByModel(model, index, modelQuery, catalog),
    [model, index, modelQuery, catalog],
  );
  const flowResult = useMemo(
    () => queryFlowRecords(index, flowQuery, catalog),
    [index, flowQuery, catalog],
  );
  const selectedFlow =
    flowResult.flows.find((flow) => flow.key === selectedFlowKey) ??
    flowResult.flows[0];
  const steps = selectedFlow ? flowModules(selectedFlow, index) : [];

  const modelMessage =
    modelResult.reason === "empty-query"
      ? "输入模块名或数据标识开始查询。"
      : modelResult.reason === "no-match"
        ? `无匹配：没有模块名或数据标识包含“${modelResult.query}”。`
        : modelResult.reason === "unconnected-data"
          ? `匹配到数据“${modelResult.matchedData.map((match) => match.path).join("、")}”，但没有显式数据流。无 dataFlow 的 crossApplication 不会生成边。`
          : modelResult.reason === "no-linked-flows"
            ? `匹配到模块“${modelResult.matchedModules.map((match) => match.name).join("、")}”，但没有关联数据流。`
            : undefined;
  const flowMessage =
    flowResult.reason === "no-flows"
      ? "当前模型没有显式数据流。"
      : flowResult.reason === "no-match"
        ? `无匹配数据流：没有 ID、名称或数据标识包含“${flowResult.query}”。`
        : undefined;

  return (
    <section id="query-panel" className="query-panel" aria-label="双向只读查询">
      <div className="query-heading">
        <div>
          <strong>双向查询</strong>
          <span className="query-kicker">只读 · 复用当前画布拓扑</span>
        </div>
        <div className="query-tabs" role="tablist" aria-label="查询方向">
          <button
            id="query-mode-model"
            type="button"
            role="tab"
            aria-selected={mode === "model"}
            className={mode === "model" ? "active" : undefined}
            onClick={() => setMode("model")}
          >
            模型 → 数据流
          </button>
          <button
            id="query-mode-flow"
            type="button"
            role="tab"
            aria-selected={mode === "flow"}
            className={mode === "flow" ? "active" : undefined}
            onClick={() => setMode("flow")}
          >
            数据流 → 模块
          </button>
        </div>
      </div>

      {mode === "model" ? (
        <div className="query-section" role="tabpanel" aria-labelledby="query-mode-model">
          <label className="query-field" htmlFor="query-model-input">
            <span>模块名或数据标识</span>
            <input
              id="query-model-input"
              type="search"
              value={modelQuery}
              placeholder="例如：订单 / order / dataflow:DF-ORDER"
              autoComplete="off"
              onChange={(event) => setModelQuery(event.currentTarget.value)}
            />
          </label>
          <p className="query-hint">大小写不敏感，支持部分匹配。模块名与数据 ID、名称均可查询。</p>
          <div
            id="query-results"
            className="query-results"
            data-state={modelResult.reason ? "empty" : modelResult.flows.length ? "results" : "idle"}
            aria-live="polite"
          >
            {modelMessage ? (
              <p id="query-empty" className="query-empty">{modelMessage}</p>
            ) : modelResult.flows.length ? (
              modelResult.flows.map((flow) => (
                <button
                  key={flow.key}
                  type="button"
                  className="query-flow-result"
                  data-flow-key={flow.key}
                  data-flow-id={flow.flowId}
                  onClick={() => onLocateFlow(flow)}
                  title={`定位 ${flow.flowId}`}
                >
                  <span className="query-result-line">
                    <span className="query-result-id">{flow.flowId}</span>
                    <span className="query-result-name">{flow.flowName}</span>
                  </span>
                  <span className="query-result-route">
                    {moduleName(index, flow.sourceModuleId)} → {moduleName(index, flow.targetModuleId)}
                  </span>
                  <span className="query-result-data">数据：{flow.dataName}</span>
                </button>
              ))
            ) : null}
          </div>
        </div>
      ) : (
        <div className="query-section" role="tabpanel" aria-labelledby="query-mode-flow">
          <div className="query-flow-controls">
            <label className="query-field" htmlFor="query-flow-input">
              <span>筛选数据流</span>
              <input
                id="query-flow-input"
                type="search"
                value={flowQuery}
                placeholder="flow id / 名称 / 数据标识"
                autoComplete="off"
                onChange={(event) => setFlowQuery(event.currentTarget.value)}
              />
            </label>
            <label className="query-field query-select-field" htmlFor="query-flow-select">
              <span>选择数据流</span>
              <select
                id="query-flow-select"
                value={selectedFlow?.key ?? ""}
                disabled={flowResult.flows.length === 0}
                onChange={(event) => setSelectedFlowKey(event.currentTarget.value)}
              >
                {flowResult.flows.length === 0 ? <option value="">无可用数据流</option> : null}
                {flowResult.flows.map((flow) => (
                  <option key={flow.key} value={flow.key}>
                    {flowLabel(flow, index)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div
            className="query-results query-flow-results"
            data-state={flowMessage ? "empty" : selectedFlow ? "results" : "idle"}
            aria-live="polite"
          >
            {flowMessage ? (
              <p id="query-empty" className="query-empty">{flowMessage}</p>
            ) : selectedFlow ? (
              <>
                <div className="query-selected-summary">
                  <span className="query-result-id">{selectedFlow.flowId}</span>
                  <span>{selectedFlow.flowName}</span>
                  <span className="query-result-data">数据：{selectedFlow.dataName}</span>
                </div>
                <ol id="query-module-list" className="query-module-list">
                  {steps.map((step, position) => (
                    <li key={`${step.moduleId}:${position}`}>
                      <button
                        type="button"
                        className="query-module-result"
                        data-module-id={step.moduleId}
                        data-step-role={step.role}
                        onClick={() => onLocateModule(selectedFlow, step.moduleId)}
                      >
                        <span className="query-step-index">{position + 1}</span>
                        <span className="query-step-name">{step.name}</span>
                        <span className="query-step-role">
                          {step.role === "start" ? "起点" : step.role === "end" ? "终点" : "中间"}
                        </span>
                      </button>
                    </li>
                  ))}
                </ol>
                <p className="query-hint">点击模块可定位并高亮该模块及这条数据流的相关链路。</p>
              </>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
