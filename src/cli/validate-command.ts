import { readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { parseModel } from "../model.js";
import { validateBusinessModel } from "../project/business-model.js";
import {
  formatIssuesText,
  issue,
  pathFromParts,
  toJsonIssues,
  type ValidationIssue,
} from "../project/issues.js";

export interface ValidateOptions {
  modelPath: string;
  displayPath?: string;
  root: string;
  json: boolean;
}

function printIssues(modelPath: string, issues: readonly ValidationIssue[], json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(toJsonIssues(issues), null, 2)}\n`);
    return;
  }
  process.stdout.write(formatIssuesText(basename(modelPath), issues));
}

function exitCode(issues: readonly ValidationIssue[], parseFailed: boolean): number {
  if (parseFailed) return 2;
  return issues.some((item) => item.severity === "error") ? 1 : 0;
}

export async function runValidate(options: ValidateOptions): Promise<number> {
  const displayPath = options.displayPath ?? options.modelPath;
  let text: string;
  try {
    text = await readFile(options.modelPath, "utf8");
  } catch (error) {
    const item = issue({
      code: "FILE_READ",
      message: `cannot read ${displayPath}: ${error instanceof Error ? error.message : String(error)}`,
      path: "$",
      file: displayPath,
      hint: "Check that the path exists and is readable.",
    });
    printIssues(options.modelPath, [item], options.json);
    return 2;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    const item = issue({
      code: "JSON_PARSE",
      message: error instanceof Error ? error.message : "invalid JSON",
      path: "$",
      file: displayPath,
      hint: "The input must be a single JSON document.",
    });
    printIssues(options.modelPath, [item], options.json);
    return 2;
  }

  const object = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  const isAuthored = object !== undefined && "root" in object && "data" in object && "connections" in object;
  const isBusiness = object !== undefined && "meta" in object && !isAuthored;

  if (isAuthored) {
    const parsed = parseModel(text);
    const items: ValidationIssue[] = parsed.ok
      ? []
      : parsed.issues.map((item) => issue({
        code: "AUTHORED_MODEL_INVALID",
        message: item.message,
        path: pathFromParts(item.path),
        hint: "The viewer schema is strict; remove unknown keys and fix references, ports and chains.",
      }));
    printIssues(options.modelPath, items, options.json);
    return exitCode(items, false);
  }

  if (isBusiness) {
    const validation = await validateBusinessModel(raw, {
      root: options.root,
      modelDir: dirname(options.modelPath),
      checkEvidence: true,
    });
    const items = [...validation.errors, ...validation.warnings];
    printIssues(options.modelPath, items, options.json);
    return exitCode(items, false);
  }

  const item = issue({
    code: "UNKNOWN_MODEL_FORMAT",
    message: "input is neither a business model nor a viewer AuthoredModel",
    path: "$",
    file: displayPath,
    hint: "Business models start with meta; viewer models start with root/data/connections.",
  });
  printIssues(options.modelPath, [item], options.json);
  return 1;
}
