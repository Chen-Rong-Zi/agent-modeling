import {
  parseModel,
  type AuthoredModel,
  type ModelIndex,
  type ModelIssue,
} from "./model.js";

export const MAX_MODEL_FILE_BYTES = 5 * 1024 * 1024;
const MAX_REPORTED_ISSUES = 4;

export interface ModelFile {
  readonly name?: string;
  readonly size: number;
  text(): Promise<string>;
}

export type ReadModelFileResult =
  | { ok: true; text: string; model: AuthoredModel; index: ModelIndex }
  | {
      ok: false;
      reason: "size" | "read" | "parse";
      message: string;
      issues?: ModelIssue[];
    };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function issuePath(path: ModelIssue["path"]): string {
  return path.length ? path.join(".") : "模型根";
}

export function formatModelIssues(issues: ModelIssue[]): string {
  if (!issues.length) return "模型内容无效。";
  const shown = issues
    .slice(0, MAX_REPORTED_ISSUES)
    .map((issue) => `${issuePath(issue.path)}: ${issue.message}`);
  const hidden = issues.length - shown.length;
  return hidden > 0
    ? `${shown.join("；")}；另有 ${hidden} 处问题`
    : shown.join("；");
}

function tooLarge(bytes: number): ReadModelFileResult {
  return {
    ok: false,
    reason: "size",
    message: `文件超过 5 MB 上限（当前 ${formatBytes(bytes)}）。`,
  };
}

export async function readModelFile(
  file: ModelFile,
): Promise<ReadModelFileResult> {
  if (!Number.isFinite(file.size) || file.size < 0) {
    return {
      ok: false,
      reason: "read",
      message: "无法读取文件大小。",
    };
  }
  if (file.size > MAX_MODEL_FILE_BYTES) return tooLarge(file.size);

  let text: string;
  try {
    text = await file.text();
  } catch (error) {
    return {
      ok: false,
      reason: "read",
      message: `无法读取${file.name ? ` ${file.name}` : "文件"}：${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }

  const textBytes = new TextEncoder().encode(text).byteLength;
  if (textBytes > MAX_MODEL_FILE_BYTES) return tooLarge(textBytes);

  const parsed = parseModel(text);
  if (!parsed.ok) {
    return {
      ok: false,
      reason: "parse",
      issues: parsed.issues,
      message: formatModelIssues(parsed.issues),
    };
  }
  return {
    ok: true,
    text,
    model: parsed.model,
    index: parsed.index,
  };
}
