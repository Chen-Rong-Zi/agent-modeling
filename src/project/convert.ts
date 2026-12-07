import { createHash } from "node:crypto";
import type { AuthoredModel, Connection, DataElement, FlowChain, Module } from "../model.js";
import type { BusinessModel } from "./business-model.js";
import { warning, type ValidationIssue } from "./issues.js";

type Flow = NonNullable<Connection["flow"]>;
type FlowKind = Flow["kind"];
type FlowDirection = Flow["direction"];
type EndpointTuple = [string, string];

interface Descriptor {
  module: Module;
  aliases: string[];
}

interface ConnectionSpec {
  key: string;
  source: Module;
  target: Module;
  dataId: string;
  kind: FlowKind;
  direction: FlowDirection;
  trigger: string;
  postcondition: string;
  chainName: string;
  chainDescription: string;
}

export interface ProjectionStats {
  modules: number;
  data: number;
  connections: number;
  chains: number;
}

export interface ProjectionResult {
  model: AuthoredModel;
  warnings: ValidationIssue[];
  stats: ProjectionStats;
}

const domainDefinitions = {
  actors: ["domain:actors", "角色", "业务参与角色。"],
  entities: ["domain:entities", "实体", "业务实体与持久化表。"],
  flows: ["domain:flows", "流程与系统阶段", "业务流及其显式系统阶段。"],
  integrations: ["domain:integrations", "外部集成", "外部协议与适配边界。"],
  dataflows: ["domain:dataflows", "数据流声明端点", "业务模型中以自由文本声明、但未匹配到结构化条目的端点。"],
  cross: ["domain:cross", "跨应用共享", "多个业务域共享的主数据与规则。"],
  apis: ["domain:apis", "接口", "已登记 HTTP 接口。"],
} as const;

type DomainKey = keyof typeof domainDefinitions;

export function displayName(value: string, fallback: string, max = 80): string {
  const trimmed = value.trim();
  return truncate(trimmed.length > 0 ? trimmed : fallback, max);
}

function truncate(value: string, max: number): string {
  const characters = Array.from(value);
  return characters.length <= max ? value : `${characters.slice(0, Math.max(0, max - 1)).join("")}…`;
}

function slug(value: string, prefix: string): string {
  const normalized = value
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  const base = normalized.slice(0, 36) || prefix;
  const suffix = createHash("sha256").update(value).digest("hex").slice(0, 8);
  return `${base}-${suffix}`;
}

function module(id: string, name: string, description?: string): Module {
  return {
    id,
    name: displayName(name, id),
    ...(description === undefined || description.length === 0 ? {} : { description }),
  };
}

function countModules(root: Module): number {
  return 1 + (root.children ?? []).reduce((total, child) => total + countModules(child), 0);
}

export function convertBusinessModel(source: BusinessModel): ProjectionResult {
  const warnings: ValidationIssue[] = [];
  const data: DataElement[] = [];
  const connections: Connection[] = [];
  const chains: FlowChain[] = [];
  const connectionKeys = new Set<string>();
  const descriptors: Descriptor[] = [];
  const domains = new Map<string, Module>();
  const parentDomain = new Map<string, string>();

  const root = module(
    "root",
    source.meta.title || source.meta.modelId,
    `由业务模型 ${source.meta.modelId} 确定性投影。证据、假设与覆盖矩阵保留在源模型，不进入画布。`,
  );
  root.children = [];

  const ensureDomain = (key: DomainKey): Module => {
    const [id, name, description] = domainDefinitions[key];
    const existing = domains.get(id);
    if (existing) return existing;
    const created = module(id, name, description);
    created.children = [];
    domains.set(id, created);
    root.children!.push(created);
    return created;
  };

  const addLeaf = (
    domainKey: DomainKey,
    leaf: Module,
    aliases: readonly string[],
  ): Module => {
    const domain = ensureDomain(domainKey);
    domain.children!.push(leaf);
    parentDomain.set(leaf.id, domain.id);
    descriptors.push({
      module: leaf,
      aliases: [leaf.id, leaf.name, ...aliases].map((value) => value.trim()).filter((value) => value.length > 0),
    });
    return leaf;
  };

  const addData = (id: string, name: string, description: string): string => {
    data.push({ id, name: displayName(name, id), description });
    return id;
  };

  const addConnection = (spec: ConnectionSpec): void => {
    let key = spec.key;
    let suffix = 2;
    while (connectionKeys.has(key)) {
      key = `${spec.key}#${suffix}`;
      suffix += 1;
    }
    connectionKeys.add(key);
    const sourcePorts = (spec.source.ports ??= []);
    const targetPorts = (spec.target.ports ??= []);
    const outPortId = `out:${key}`;
    const inPortId = `in:${key}`;
    sourcePorts.push({ id: outPortId, direction: "out", data: spec.dataId });
    targetPorts.push({ id: inPortId, direction: "in", data: spec.dataId });

    const sourceDomainId = parentDomain.get(spec.source.id);
    const targetDomainId = parentDomain.get(spec.target.id);
    let from: EndpointTuple = [spec.source.id, outPortId];
    let to: EndpointTuple = [spec.target.id, inPortId];

    if (sourceDomainId !== undefined && targetDomainId !== undefined && sourceDomainId !== targetDomainId) {
      const sourceDomain = domains.get(sourceDomainId)!;
      const targetDomain = domains.get(targetDomainId)!;
      const bridgeOutId = `bridge-out:${key}`;
      const bridgeInId = `bridge-in:${key}`;
      (sourceDomain.ports ??= []).push({
        id: bridgeOutId,
        direction: "out",
        data: spec.dataId,
        bind: [[spec.source.id, outPortId]],
      });
      (targetDomain.ports ??= []).push({
        id: bridgeInId,
        direction: "in",
        data: spec.dataId,
        bind: [[spec.target.id, inPortId]],
      });
      from = [sourceDomain.id, bridgeOutId];
      to = [targetDomain.id, bridgeInId];
    }

    const flowId = `F-${key}`;
    const chainId = `chain:${key}`;
    const flow: Flow = {
      id: flowId,
      chains: [{ id: chainId, step: 1 }],
      kind: spec.kind,
      direction: spec.direction,
      producer: spec.source.id,
      consumer: spec.target.id,
      payload: spec.dataId,
      trigger: spec.trigger,
      postcondition: spec.postcondition,
    };
    chains.push({
      id: chainId,
      name: displayName(spec.chainName, chainId, 120),
      description: spec.chainDescription,
    });
    connections.push({
      data: spec.dataId,
      from,
      to: [to],
      flow,
    });
  };

  const registerSystemStage = (system: string): Module | undefined => {
    const name = system.trim();
    if (name.length === 0) return undefined;
    const existing = descriptors.find((item) => item.aliases.includes(name));
    if (existing) return existing.module;
    const id = `system:${slug(name, "system")}`;
    const created = module(id, name, `flows[].steps[].system 声明的系统阶段：${name}`);
    return addLeaf("flows", created, [name]);
  };

  for (const actor of source.actors) {
    const leaf = module(`actor:${actor.id}`, actor.name || actor.id, actor.description);
    addLeaf("actors", leaf, [actor.id, actor.name]);
  }

  for (const entity of source.entities) {
    const leaf = module(`entity:${entity.id}`, entity.table || entity.id, entity.purpose);
    addLeaf("entities", leaf, [entity.id, entity.table]);
  }

  for (const flow of source.flows) {
    const leaf = module(`flow:${flow.id}`, flow.name || flow.id, `业务流 ${flow.id}`);
    addLeaf("flows", leaf, [flow.id, flow.name]);
    for (const step of flow.steps) {
      registerSystemStage(step.system);
    }
  }

  for (const integration of source.integrations) {
    const leaf = module(
      `integration:${integration.id}`,
      integration.name || integration.id,
      `${integration.protocol || "未声明协议"}；${integration.endpoint || "未声明端点"}`,
    );
    addLeaf("integrations", leaf, [integration.id, integration.name, integration.endpoint]);
    const external = module(
      `external:${integration.id}`,
      `外部系统：${integration.name || integration.id}`,
      `integrations.${integration.id} 的外部协议边界。`,
    );
    addLeaf("integrations", external, [integration.endpoint]);
  }

  for (const cross of source.crossApplication) {
    const leaf = module(
      `cross:${cross.id}`,
      cross.shared || cross.id,
      `${cross.rule || ""}${cross.tripUsage ? ` 出差用法：${cross.tripUsage}` : ""}${cross.cashUsage ? ` 备用金用法：${cross.cashUsage}` : ""}`.trim(),
    );
    addLeaf("cross", leaf, [cross.id, cross.shared]);
  }

  for (const api of source.apis) {
    const label = `${api.method || "ANY"} ${api.path || api.id}`.trim();
    const leaf = module(`api:${api.id}`, label, `接口 ${api.id}；权限 ${api.permission || "未声明"}`);
    addLeaf("apis", leaf, [api.id, api.path, label]);
  }

  const resolveEndpoint = (text: string, sourcePath: string): Module => {
    const value = text.trim();
    const exact = descriptors.filter((item) => item.aliases.includes(value));
    if (exact.length === 1) return exact[0]!.module;
    if (exact.length > 1) {
      const chosen = [...exact].sort((left, right) => left.module.id.localeCompare(right.module.id))[0]!;
      warnings.push(warning({
        code: "ENDPOINT_AMBIGUOUS",
        message: `${sourcePath} "${value}" matches multiple modules; using ${chosen.module.id}.`,
        path: sourcePath,
        hint: "Use a stable id instead of a display name to make the projection unambiguous.",
      }));
      return chosen.module;
    }

    const lower = value.toLowerCase();
    const caseInsensitive = descriptors.filter((item) => item.aliases.some((alias) => alias.toLowerCase() === lower));
    if (caseInsensitive.length === 1) return caseInsensitive[0]!.module;

    const scored = descriptors
      .map((item) => {
        let score = 0;
        for (const alias of item.aliases) {
          if (alias.length < 3) continue;
          if (value.includes(alias) || alias.includes(value)) score = Math.max(score, alias.length);
        }
        return { item, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score || left.item.module.id.localeCompare(right.item.module.id));

    if (scored.length > 0) {
      if (scored.length > 1 && scored[0]!.score === scored[1]!.score) {
        warnings.push(warning({
          code: "ENDPOINT_AMBIGUOUS",
          message: `${sourcePath} "${value}" matches multiple modules at the same specificity; using ${scored[0]!.item.module.id}.`,
          path: sourcePath,
          hint: "Use a stable id instead of a display name to make the projection unambiguous.",
        }));
      }
      return scored[0]!.item.module;
    }

    const id = `endpoint:${slug(value || sourcePath, "endpoint")}`;
    const declared = module(
      id,
      value || sourcePath,
      `投影自 ${sourcePath}；该自由文本端点未匹配到 actor/entity/flow/system/integration/API，已作为显式声明端点保留。`,
    );
    addLeaf("dataflows", declared, [value]);
    warnings.push(warning({
      code: "ENDPOINT_UNRESOLVED",
      message: `${sourcePath} "${value || "(empty)"}" did not match a typed module; projected as an explicit declared endpoint.`,
      path: sourcePath,
      hint: "Add a matching actor, entity, flow step system, integration or API so the endpoint keeps a typed identity.",
    }));
    return declared;
  };

  for (const dataFlow of source.dataFlows) {
    const dataId = addData(
      `dataflow:${dataFlow.id}`,
      dataFlow.data || dataFlow.id,
      `dataFlows.${dataFlow.id}: ${dataFlow.from} → ${dataFlow.to}`,
    );
    const sourceModule = resolveEndpoint(dataFlow.from, `dataFlows.${dataFlow.id}.from`);
    const targetModule = resolveEndpoint(dataFlow.to, `dataFlows.${dataFlow.id}.to`);
    addConnection({
      key: `C-${dataFlow.id}`,
      source: sourceModule,
      target: targetModule,
      dataId,
      kind: "internal-transfer",
      direction: "internal",
      trigger: `dataFlows.${dataFlow.id}.from 声明`,
      postcondition: `${targetModule.name} 接收 ${dataFlow.data || dataFlow.id}`,
      chainName: `${dataFlow.id} 单步链`,
      chainDescription: `${sourceModule.name} → ${targetModule.name}；数据身份 ${dataFlow.id}。`,
    });
  }

  const httpMethod = /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD)\b/i;
  for (const integration of source.integrations) {
    const dataId = addData(
      `integration:${integration.id}`,
      integration.name || integration.id,
      `integrations.${integration.id}: ${integration.endpoint || "未声明端点"}`,
    );
    const integrationModule = descriptors.find((item) => item.module.id === `integration:${integration.id}`)!.module;
    const externalModule = descriptors.find((item) => item.module.id === `external:${integration.id}`)!.module;
    const inbound = httpMethod.test(integration.endpoint ?? "");
    const sourceModule = inbound ? externalModule : integrationModule;
    const targetModule = inbound ? integrationModule : externalModule;
    addConnection({
      key: `C-${integration.id}`,
      source: sourceModule,
      target: targetModule,
      dataId,
      kind: inbound ? "external-input" : "external-output",
      direction: inbound ? "response" : "request",
      trigger: `integrations.${integration.id}.endpoint 声明`,
      postcondition: `${targetModule.name} 接收 ${integration.name || integration.id}`,
      chainName: `${integration.id} 单步链`,
      chainDescription: `${sourceModule.name} → ${targetModule.name}；数据身份 ${integration.id}。`,
    });
  }

  for (const cross of source.crossApplication) {
    addData(
      `cross:${cross.id}`,
      cross.shared || cross.id,
      `crossApplication.${cross.id}: ${cross.shared}`,
    );
    warnings.push(warning({
      code: "CROSS_APPLICATION_UNCONNECTED",
      message: `crossApplication.${cross.id} has no explicit from/to endpoint; projected as a module and data identity without an edge.`,
      path: `crossApplication.${cross.id}`,
      hint: "Declare the shared data as a dataFlow when a concrete source and consumer are known.",
    }));
  }

  const model: AuthoredModel = {
    id: displayName(source.meta.modelId, "model", 120),
    root,
    data,
    connections,
    ...(chains.length === 0 ? {} : { chains }),
  };

  return {
    model,
    warnings,
    stats: {
      modules: countModules(root),
      data: data.length,
      connections: connections.length,
      chains: chains.length,
    },
  };
}

export function serializeAuthoredModel(model: AuthoredModel): string {
  return `${JSON.stringify(model, null, 2)}\n`;
}
