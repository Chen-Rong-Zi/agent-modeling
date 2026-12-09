import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseModel } from "../model.js";
import { validateBusinessModel } from "../project/business-model.js";
import { serializeAuthoredModel } from "../project/convert.js";
import {
  issue,
  pathFromParts,
  type ValidationIssue,
} from "../project/issues.js";

export interface ModelValidationOptions {
  modelPath: string;
  displayPath: string;
  root: string;
  checkEvidence: boolean;
}

export interface ModelValidationResult {
  issues: ValidationIssue[];
  code: number;
  authoredText?: string;
  parseFailed: boolean;
}

export async function validateModelInput(
  options: ModelValidationOptions,
): Promise<ModelValidationResult> {
  const displayPath = options.displayPath;
  let text: string;
  try {
    text = await readFile(options.modelPath, "utf8");
  } catch (error) {
    return {
      issues: [issue({
        code: "FILE_READ",
        message: `cannot read ${displayPath}: ${error instanceof Error ? error.message : String(error)}`,
        path: "$",
        file: displayPath,
        hint: "Check that the path exists and is readable.",
      })],
      code: 2,
      parseFailed: true,
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return {
      issues: [issue({
        code: "JSON_PARSE",
        message: error instanceof Error ? error.message : "invalid JSON",
        path: "$",
        file: displayPath,
        hint: "The input must be a single JSON document.",
      })],
      code: 2,
      parseFailed: true,
    };
  }

  const object = typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : undefined;
  const isAuthored = object !== undefined && "root" in object && "data" in object && "connections" in object;
  const isBusiness = object !== undefined && "meta" in object && !isAuthored;

  if (isAuthored) {
    const parsed = parseModel(text);
    const issues: ValidationIssue[] = parsed.ok
      ? []
      : parsed.issues.map((item) => issue({
        code: "AUTHORED_MODEL_INVALID",
        message: item.message,
        path: pathFromParts(item.path),
        hint: "The viewer schema is strict; remove unknown keys and fix references, ports and chains.",
      }));
    return {
      issues,
      code: issues.some((item) => item.severity === "error") ? 1 : 0,
      authoredText: parsed.ok ? text : undefined,
      parseFailed: false,
    };
  }

  if (isBusiness) {
    const validation = await validateBusinessModel(raw, {
      root: options.root,
      modelDir: dirname(options.modelPath),
      checkEvidence: options.checkEvidence,
    });
    const issues = [...validation.errors, ...validation.warnings];
    return {
      issues,
      code: issues.some((item) => item.severity === "error") ? 1 : 0,
      authoredText: validation.authored === undefined
        ? undefined
        : serializeAuthoredModel(validation.authored),
      parseFailed: false,
    };
  }

  return {
    issues: [issue({
      code: "UNKNOWN_MODEL_FORMAT",
      message: "input is neither a business model nor a viewer AuthoredModel",
      path: "$",
      file: displayPath,
      hint: "Business models start with meta; viewer models start with root/data/connections.",
    })],
    code: 1,
    parseFailed: false,
  };
}
