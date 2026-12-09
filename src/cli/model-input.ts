import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseModel, type AuthoredModel, type ModelIndex } from "../model.js";
import { buildFlowCatalog, type FlowRecord } from "../query.js";
import { validateBusinessModel } from "../project/business-model.js";

export class ModelInputError extends Error {}

export interface ModelSummary {
  id: string;
  path: string;
  format: "authored" | "business";
  modules: number;
  data: number;
  connections: number;
  chains: number;
}

export interface LoadedModel {
  model: AuthoredModel;
  index: ModelIndex;
  catalog: FlowRecord[];
  summary: ModelSummary;
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatIssues(
  issues: readonly { path: string | readonly (string | number)[]; message: string }[],
): string {
  return issues
    .slice(0, 8)
    .map((item) => {
      const path = Array.isArray(item.path) ? item.path.join(".") : item.path;
      return `${path.length === 0 ? "$" : path}: ${item.message}`;
    })
    .join("; ");
}

function summary(
  model: AuthoredModel,
  displayPath: string,
  format: ModelSummary["format"],
): ModelSummary {
  return {
    id: model.id,
    path: displayPath,
    format,
    modules: countModules(model.root),
    data: countData(model),
    connections: model.connections.length,
    chains: model.chains?.length ?? 0,
  };
}

function countModules(module: AuthoredModel["root"]): number {
  return 1 + (module.children ?? []).reduce((total, child) => total + countModules(child), 0);
}

function countData(model: AuthoredModel): number {
  const visit = (element: AuthoredModel["data"][number]): number =>
    1 + (element.components ?? []).reduce((total, child) => total + visit(child), 0);
  return model.data.reduce((total, element) => total + visit(element), 0);
}

export async function loadQueryModel(displayPath: string): Promise<LoadedModel> {
  const absolutePath = resolve(displayPath);
  let text: string;
  try {
    text = await readFile(absolutePath, "utf8");
  } catch (error) {
    throw new ModelInputError(
      `cannot read ${displayPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ModelInputError(
      `${displayPath}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (isRecord(raw) && "root" in raw && "data" in raw && "connections" in raw) {
    const parsed = parseModel(text);
    if (!parsed.ok) {
      throw new ModelInputError(`${displayPath}: invalid AuthoredModel: ${formatIssues(parsed.issues)}`);
    }
    const catalog = buildFlowCatalog(parsed.model, parsed.index);
    return {
      model: parsed.model,
      index: parsed.index,
      catalog,
      summary: summary(parsed.model, displayPath, "authored"),
      warnings: [],
    };
  }

  if (isRecord(raw) && "meta" in raw) {
    const validation = await validateBusinessModel(raw, {
      root: dirname(absolutePath),
      modelDir: dirname(absolutePath),
      checkEvidence: false,
    });
    if (validation.errors.length > 0) {
      throw new ModelInputError(
        `${displayPath}: invalid business model: ${formatIssues(validation.errors)}`,
      );
    }
    if (validation.authored === undefined) {
      throw new ModelInputError(`${displayPath}: business model did not project to an AuthoredModel`);
    }
    const parsed = parseModel(JSON.stringify(validation.authored));
    if (!parsed.ok) {
      throw new ModelInputError(
        `${displayPath}: projected model is invalid: ${formatIssues(parsed.issues)}`,
      );
    }
    const catalog = buildFlowCatalog(parsed.model, parsed.index);
    return {
      model: parsed.model,
      index: parsed.index,
      catalog,
      summary: summary(parsed.model, displayPath, "business"),
      warnings: validation.warnings.map((item) => `${item.code}: ${item.message}`),
    };
  }

  throw new ModelInputError(
    `${displayPath}: input is neither a business model nor a viewer AuthoredModel`,
  );
}
