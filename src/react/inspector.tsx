import type { AuthoredModel, ModelIndex } from "../model.js";
import {
  formatReference,
  type Scene,
  type SceneEndpoint,
  type Selection,
} from "../view.js";

function dataPath(index: ModelIndex, id: string): string {
  const names: string[] = [];
  let current: string | undefined = id;
  while (current !== undefined) {
    const entry = index.dataElements.get(current);
    if (!entry) break;
    names.unshift(entry.element.name);
    current = entry.parentId;
  }
  return names.join(".") || id;
}

function list(values: string[]) {
  return values.length ? values.join(" · ") : "未说明";
}

interface Line {
  label: string;
  value: string;
}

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

function lines(
  scene: Scene,
  model: AuthoredModel,
  index: ModelIndex,
): Line[] {
  const selection: Selection | undefined = scene.selection;
  if (!selection) {
    return [
      {
        label: "",
        value: "选择一个模块或数据项查看明确范围。",
      },
    ];
  }
  const name =
    selection.kind === "module"
      ? index.modules.get(selection.id)?.name
      : index.dataElements.get(selection.id)?.element.name;
  const result: Line[] = [
    { label: name ?? selection.id, value: formatReference(model, selection) },
  ];
  if (selection.kind === "data" && selection.endpoint) {
    result.push({
      label: "原始端点",
      value: `${selection.endpoint[0]} / ${selection.endpoint[1]}`,
    });
    result.push({
      label: "明确范围",
      value: `${dataPath(index, selection.id)} (${selection.id})`,
    });
  }
  if (selection.kind === "data" && selection.flowId) {
    const step = index.flows.get(selection.flowId);
    if (step) {
      const producer = index.modules.get(step.flow.producer);
      const consumer = index.modules.get(step.flow.consumer);
      result.push({
        label: "流向类型",
        value: `${flowKindLabels[step.flow.kind] ?? step.flow.kind} · ${flowDirectionLabels[step.flow.direction] ?? step.flow.direction}`,
      });
      result.push({
        label: "生产者",
        value: producer ? `${producer.name} (${producer.id})` : step.flow.producer,
      });
      result.push({
        label: "消费者",
        value: consumer ? `${consumer.name} (${consumer.id})` : step.flow.consumer,
      });
      result.push({
        label: "载荷",
        value: dataPath(index, step.flow.payload),
      });
      result.push({
        label: "链路",
        value: step.flow.chains
          .map((membership) => `${membership.id} · 第 ${membership.step} 步`)
          .join("；"),
      });
      if (step.flow.trigger) {
        result.push({ label: "触发", value: step.flow.trigger });
      }
      if (step.flow.postcondition) {
        result.push({ label: "后置", value: step.flow.postcondition });
      }
    }
  }
  if (selection.kind === "module") {
    const module = index.modules.get(selection.id);
    const access = index.moduleAccess.get(selection.id);
    result.push({ label: "说明", value: module?.description ?? "未说明" });
    result.push({
      label: "内部细节",
      value: module?.children?.length ? "已描述部分" : "暂无已描述细节",
    });
    result.push({
      label: "输入",
      value: list([...(access?.inputs ?? [])].map((id) => dataPath(index, id))),
    });
    result.push({
      label: "输出",
      value: list([...(access?.outputs ?? [])].map((id) => dataPath(index, id))),
    });
    result.push({
      label: "变化",
      value: list(
        (module?.changes ?? []).map(
          (change) =>
            `${dataPath(index, change.on)} → ${dataPath(index, change.target)}：${change.text}`,
        ),
      ),
    });
    result.push({
      label: "血缘",
      value: list(
        (module?.lineage ?? []).map(
          (lineage) =>
            `${dataPath(index, lineage.from)} → ${dataPath(index, lineage.to)}`,
        ),
      ),
    });
  } else {
    const entry = index.dataElements.get(selection.id);
    result.push({
      label: "说明",
      value: entry?.element.description ?? "未说明",
    });
    result.push({
      label: "结构",
      value: entry?.element.components?.length ? "已描述部分" : "暂无已描述细节",
    });
    if (entry?.parentId) {
      result.push({
        label: "所属数据",
        value: formatReference(model, { kind: "data", id: entry.parentId }),
      });
    }
    const flows = scene.routes.filter(
      (route) =>
        route.dataId === selection.id ||
        index.dataScopes.get(route.dataId)?.has(selection.id),
    );
    const describe = (endpoint: SceneEndpoint): string => {
      const port = index.ports.get(
        `${endpoint.original[0]}\0${endpoint.original[1]}`,
      )?.port;
      const moduleName =
        index.modules.get(endpoint.original[0])?.name ?? endpoint.original[0];
      const bindings = port?.bind?.map(([moduleId, portId]) => {
        const bound = index.ports.get(`${moduleId}\0${portId}`)?.port;
        return `${index.modules.get(moduleId)?.name ?? moduleId}：${dataPath(index, bound?.data ?? endpoint.scopeId)} (${bound?.data ?? endpoint.scopeId})`;
      });
      return `${moduleName} [${endpoint.original.join("/")}]：${dataPath(index, endpoint.scopeId)} (${endpoint.scopeId})${bindings?.length ? `；明确绑定 ${bindings.join("、")}` : ""}`;
    };
    result.push({
      label: "当前流向",
      value: list(
        flows.map(
          (route) =>
            `${describe(route.from)} → ${route.to.map(describe).join("；")}`,
        ),
      ),
    });
    const changes = [...index.modules.values()].flatMap((module) =>
      (module.changes ?? [])
        .filter((change) => change.target === selection.id)
        .map((change) => `${module.name}：${change.text}`),
    );
    result.push({ label: "状态影响", value: list(changes) });
    result.push({
      label: "包含",
      value: list(
        (entry?.element.components ?? []).map((child) => child.name),
      ),
    });
  }
  return result;
}

export function Inspector({
  scene,
  model,
  index,
}: {
  scene: Scene;
  model: AuthoredModel;
  index: ModelIndex;
}) {
  return (
    <section
      id="inspector"
      className="inspector"
      aria-live="polite"
      aria-label="只读对象检查器"
    >
      {lines(scene, model, index).map((line, i) => (
        <p key={`${line.label}-${i}`}>
          <strong>{line.label}</strong>
          <span>{line.value}</span>
        </p>
      ))}
    </section>
  );
}
