export type IssueSeverity = "error" | "warning";

export interface ValidationIssue {
  code: string;
  message: string;
  path: string;
  severity: IssueSeverity;
  file?: string;
  line?: number;
  hint?: string;
}

export interface IssueInput extends Omit<ValidationIssue, "severity"> {
  severity?: IssueSeverity;
}

export interface JsonValidationIssue {
  code: string;
  message: string;
  path: string;
  file: string | null;
  line: number | null;
  hint: string | null;
  severity: IssueSeverity;
}

export function issue(input: IssueInput): ValidationIssue {
  return { severity: "error", ...input };
}

export function warning(input: Omit<IssueInput, "severity">): ValidationIssue {
  return { ...input, severity: "warning" };
}

export function pathFromParts(parts: readonly (string | number)[]): string {
  let result = "";
  for (const part of parts) {
    if (typeof part === "number") {
      result += `[${part}]`;
    } else if (result.length === 0) {
      result = part;
    } else {
      result += `.${part}`;
    }
  }
  return result.length > 0 ? result : "$";
}

export function childPath(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${key}]`;
  return parent.length === 0 ? key : `${parent}.${key}`;
}

export function countBySeverity(issues: readonly ValidationIssue[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const item of issues) {
    if (item.severity === "error") errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}

export function toJsonIssues(issues: readonly ValidationIssue[]): JsonValidationIssue[] {
  return issues.map((item) => ({
    code: item.code,
    message: item.message,
    path: item.path,
    file: item.file ?? null,
    line: item.line ?? null,
    hint: item.hint ?? null,
    severity: item.severity,
  }));
}

export function formatIssuesText(label: string, issues: readonly ValidationIssue[]): string {
  const counts = countBySeverity(issues);
  const lines = [`${label}: ${counts.errors} error(s), ${counts.warnings} warning(s)`];
  for (const item of issues) {
    lines.push(`${item.severity}: ${item.path}: ${item.message}`);
    if (item.hint) lines.push(`  hint: ${item.hint}`);
    if (item.file) lines.push(`  evidence: ${item.file}${item.line === undefined ? "" : `:${item.line}`}`);
  }
  return `${lines.join("\n")}\n`;
}
