import { basename } from "node:path";
import {
  formatIssuesText,
  toJsonIssues,
  type ValidationIssue,
} from "../project/issues.js";
import { validateModelInput } from "./model-validation.js";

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

export async function runValidate(options: ValidateOptions): Promise<number> {
  const result = await validateModelInput({
    modelPath: options.modelPath,
    displayPath: options.displayPath ?? options.modelPath,
    root: options.root,
    checkEvidence: true,
  });
  printIssues(options.modelPath, result.issues, options.json);
  return result.code;
}
