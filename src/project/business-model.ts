import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { parseModel, type AuthoredModel } from "../model.js";
import { convertBusinessModel, serializeAuthoredModel } from "./convert.js";
import {
  issue,
  pathFromParts,
  warning,
  type ValidationIssue,
} from "./issues.js";

export interface Meta {
  modelId: string;
  title: string;
  version: string;
  generatedAt: string;
  sourceRepo: string;
  sourceBranch: string;
  sourceCommit: string;
  scope: string[];
  outOfScope: string[];
  evidencePolicy: string;
  notClaimed: string[];
  apiCoverage?: Record<string, string>;
  unmodeledStateMachines?: string[];
  historicalStates?: Record<string, string[]>;
  [key: string]: unknown;
}

export interface Evidence {
  id: string;
  file: string;
  symbol: string;
  lineStart: number;
  lineEnd: number;
  kind: string;
  claim: string;
  [key: string]: unknown;
}

export interface Actor {
  id: string;
  name: string;
  description?: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface PermissionGroup {
  prefix: string;
  actions: string[];
  rules: string[];
  evidence: string[];
  [key: string]: unknown;
}

export interface Entity {
  id: string;
  table: string;
  purpose: string;
  keyFields: string[];
  constraints: string[];
  evidence: string[];
  [key: string]: unknown;
}

export interface Transition {
  id: string;
  entity: string;
  from: string;
  to: string;
  event: string;
  action: string;
  guard: string;
  effects: string[];
  evidence: string[];
  [key: string]: unknown;
}

export interface Api {
  id: string;
  method: string;
  path: string;
  permission: string;
  response: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface FlowStep {
  order: number;
  actor: string;
  action: string;
  system: string;
  persistence: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface Flow {
  id: string;
  name: string;
  steps: FlowStep[];
  [key: string]: unknown;
}

export interface Integration {
  id: string;
  name: string;
  protocol: string;
  endpoint: string;
  auth: string;
  businessType: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface DataFlow {
  id: string;
  from: string;
  to: string;
  data: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface CrossApplication {
  id: string;
  shared: string;
  tripUsage: string;
  cashUsage: string;
  rule: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface Assumption {
  id: string;
  topic: string;
  statement: string;
  impact: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface Fact {
  id: string;
  statement: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface Storage {
  id: string;
  name: string;
  kind: string;
  purpose: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface Gap {
  id: string;
  status: string;
  subject: string;
  statement: string;
  evidence: string[];
  [key: string]: unknown;
}

export interface Coverage {
  requirement: string;
  modelRefs: string[];
  status: "covered" | "partial" | "gap";
  [key: string]: unknown;
}

export interface BusinessModel {
  meta: Meta;
  actors: Actor[];
  permissions: Record<string, PermissionGroup>;
  entities: Entity[];
  states: Record<string, Record<string, string>>;
  transitions: Transition[];
  apis: Api[];
  flows: Flow[];
  integrations: Integration[];
  dataFlows: DataFlow[];
  crossApplication: CrossApplication[];
  evidence: Evidence[];
  assumptions: Assumption[];
  facts: Fact[];
  storages?: Storage[];
  gaps?: Gap[];
  coverage: Coverage[];
  [key: string]: unknown;
}

export interface BusinessValidationResult {
  model?: BusinessModel;
  authored?: AuthoredModel;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface BusinessValidationOptions {
  root?: string;
  modelDir?: string;
  checkEvidence?: boolean;
}

const requiredTopLevelArrays = [
  "actors",
  "entities",
  "transitions",
  "apis",
  "flows",
  "integrations",
  "dataFlows",
  "crossApplication",
  "evidence",
  "assumptions",
  "facts",
  "coverage",
] as const;

const requiredTopLevelObjects = ["meta", "permissions", "states"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) return undefined;
  return value as string[];
}

function stringOrStringArray(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value];
  return stringArray(value);
}

function integerValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function requireString(
  item: Record<string, unknown>,
  field: string,
  path: string,
  errors: ValidationIssue[],
  hint: string,
): string | undefined {
  const value = nonEmptyString(item[field]);
  if (value === undefined) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: `${path}.${field} must be a non-empty string`,
      path: `${path}.${field}`,
      hint,
    }));
  }
  return value;
}

function requireStringArray(
  item: Record<string, unknown>,
  field: string,
  path: string,
  errors: ValidationIssue[],
  hint: string,
): string[] {
  const value = stringArray(item[field]);
  if (value === undefined) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: `${path}.${field} must be an array of strings`,
      path: `${path}.${field}`,
      hint,
    }));
    return [];
  }
  return value;
}

function optionalStringOrArray(
  item: Record<string, unknown>,
  field: string,
  path: string,
  errors: ValidationIssue[],
  hint: string,
): string[] {
  const value = item[field];
  if (value === undefined || value === null) return [];
  const parsed = stringOrStringArray(value);
  if (parsed === undefined) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: `${path}.${field} must be a string or an array of strings`,
      path: `${path}.${field}`,
      hint,
    }));
    return [];
  }
  return parsed;
}

function requireObject(
  item: Record<string, unknown>,
  field: string,
  path: string,
  errors: ValidationIssue[],
  hint: string,
): Record<string, unknown> {
  const value = item[field];
  if (!isRecord(value)) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: `${path}.${field} must be an object`,
      path: `${path}.${field}`,
      hint,
    }));
    return {};
  }
  return value;
}

function validateOptionalString(
  item: Record<string, unknown>,
  field: string,
  path: string,
  errors: ValidationIssue[],
): string | undefined {
  if (item[field] === undefined) return undefined;
  const value = stringValue(item[field]);
  if (value === undefined) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: `${path}.${field} must be a string when present`,
      path: `${path}.${field}`,
      hint: "Remove the field or use a string value.",
    }));
  }
  return value;
}

interface EvidenceIndex {
  items: Evidence[];
  byId: Map<string, Evidence>;
}

async function validateEvidence(
  raw: unknown,
  options: BusinessValidationOptions,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): Promise<EvidenceIndex> {
  const empty: EvidenceIndex = { items: [], byId: new Map() };
  if (!Array.isArray(raw)) {
    return empty;
  }
  const byId = new Map<string, Evidence>();
  const items: Evidence[] = [];
  for (const [index, entry] of raw.entries()) {
    const path = `evidence[${index}]`;
    if (!isRecord(entry)) {
      errors.push(issue({
        code: "INVALID_ITEM",
        message: `${path} must be an object`,
        path,
        hint: "Each evidence entry needs id, file, symbol, lineStart, lineEnd, kind and claim.",
      }));
      continue;
    }
    const id = requireString(entry, "id", path, errors, "Use a unique evidence id such as E011.");
    const file = requireString(entry, "file", path, errors, "Use a repository-relative path.");
    const symbol = requireString(entry, "symbol", path, errors, "Name the function, class, SQL object or page component.");
    const kind = requireString(entry, "kind", path, errors, "Describe the evidence kind, e.g. lifecycle or migration.");
    const claim = requireString(entry, "claim", path, errors, "State only the fact this code proves.");
    const lineStart = integerValue(entry.lineStart);
    const lineEnd = integerValue(entry.lineEnd);
    if (lineStart === undefined || lineStart < 1) {
      errors.push(issue({
        code: "INVALID_EVIDENCE_RANGE",
        message: `${path}.lineStart must be a positive integer`,
        path: `${path}.lineStart`,
        file,
        line: lineStart,
        hint: "Use the real 1-based line number in the current commit.",
      }));
    }
    if (lineEnd === undefined || lineEnd < 1) {
      errors.push(issue({
        code: "INVALID_EVIDENCE_RANGE",
        message: `${path}.lineEnd must be a positive integer`,
        path: `${path}.lineEnd`,
        file,
        line: lineEnd,
        hint: "Use the real 1-based line number in the current commit.",
      }));
    }
    if (lineStart !== undefined && lineEnd !== undefined && lineEnd < lineStart) {
      errors.push(issue({
        code: "INVALID_EVIDENCE_RANGE",
        message: `${path}.lineEnd (${lineEnd}) must be greater than or equal to lineStart (${lineStart})`,
        path: `${path}.lineEnd`,
        file,
        line: lineStart,
        hint: "Swap the line numbers or widen the evidence range.",
      }));
    }
    if (id !== undefined && byId.has(id)) {
      errors.push(issue({
        code: "DUPLICATE_ID",
        message: `Duplicate evidence id ${id}`,
        path: `${path}.id`,
        file,
        line: lineStart,
        hint: "Evidence ids must be unique across the model.",
      }));
    }
    if (id !== undefined && file !== undefined) {
      const evidence: Evidence = {
        id,
        file,
        symbol: symbol ?? "",
        lineStart: lineStart ?? 0,
        lineEnd: lineEnd ?? 0,
        kind: kind ?? "",
        claim: claim ?? "",
      };
      if (!byId.has(id)) byId.set(id, evidence);
      items.push(evidence);
      if (options.checkEvidence !== false) {
        await validateEvidenceFile(
          evidence,
          path,
          options.root ?? process.cwd(),
          options.modelDir,
          errors,
        );
      }
    }
  }
  if (items.length === 0) {
    warnings.push(warning({
      code: "EMPTY_EVIDENCE",
      message: "evidence is empty; no source evidence can be reviewed",
      path: "evidence",
      hint: "Add at least the evidence that supports the key model claims.",
    }));
  }
  return { items, byId };
}

async function validateEvidenceFile(
  evidence: Evidence,
  path: string,
  root: string,
  modelDir: string | undefined,
  errors: ValidationIssue[],
): Promise<void> {
  const bases = [resolve(root)];
  if (modelDir !== undefined) {
    const resolvedModelDir = resolve(modelDir);
    if (!bases.includes(resolvedModelDir)) bases.push(resolvedModelDir);
  }

  for (const base of bases) {
    const location = resolveEvidencePath(base, evidence.file);
    if (location.invalid) {
      errors.push(issue({
        code: "EVIDENCE_PATH_INVALID",
        message: `${path}.file is not a safe repository-relative path: ${location.invalid}`,
        path: `${path}.file`,
        file: evidence.file,
        line: evidence.lineStart,
        hint: "Remove null bytes, backslashes and traversal segments.",
      }));
      return;
    }
    if (location.escaped) {
      errors.push(issue({
        code: "EVIDENCE_PATH_ESCAPE",
        message: `${path}.file escapes the evidence search root: ${evidence.file}`,
        path: `${path}.file`,
        file: evidence.file,
        line: evidence.lineStart,
        hint: "Keep evidence files inside --root or the model file directory.",
      }));
      return;
    }

    let stats: Awaited<ReturnType<typeof stat>>;
    try {
      stats = await stat(location.path);
    } catch {
      continue;
    }
    if (!stats.isFile()) {
      errors.push(issue({
        code: "EVIDENCE_FILE_NOT_FILE",
        message: `${path}.file is not a regular file: ${evidence.file}`,
        path: `${path}.file`,
        file: evidence.file,
        line: evidence.lineStart,
        hint: "Point evidence at a source file, not a directory.",
      }));
      return;
    }
    if (!(await validateRealPath(base, evidence.file))) {
      errors.push(issue({
        code: "EVIDENCE_PATH_ESCAPE",
        message: `${path}.file resolves outside the evidence search root through a symlink: ${evidence.file}`,
        path: `${path}.file`,
        file: evidence.file,
        line: evidence.lineStart,
        hint: "Point evidence at a file physically inside --root or the model file directory.",
      }));
      return;
    }

    let lineCount: number;
    try {
      lineCount = countLines(await readFile(location.path, "utf8"));
    } catch (error) {
      errors.push(issue({
        code: "EVIDENCE_FILE_UNREADABLE",
        message: `${path}.file cannot be read: ${error instanceof Error ? error.message : String(error)}`,
        path: `${path}.file`,
        file: evidence.file,
        line: evidence.lineStart,
        hint: "Check the file permissions and encoding.",
      }));
      return;
    }
    if (evidence.lineEnd > lineCount) {
      errors.push(issue({
        code: "EVIDENCE_LINE_OUT_OF_RANGE",
        message: `${path}.lineEnd (${evidence.lineEnd}) is outside ${evidence.file} (${lineCount} lines)`,
        path: `${path}.lineEnd`,
        file: evidence.file,
        line: evidence.lineStart,
        hint: "Re-read the file at the current commit and update the line range.",
      }));
    }
    return;
  }

  errors.push(issue({
    code: "EVIDENCE_FILE_MISSING",
    message: `${path}.file does not exist: ${evidence.file}`,
    path: `${path}.file`,
    file: evidence.file,
    line: evidence.lineStart,
    hint: "Check --root, place the file beside the model, or update the evidence path.",
  }));
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  const lines = text.split(/\r\n|\r|\n/);
  if (text.endsWith("\n") || text.endsWith("\r")) lines.pop();
  return lines.length;
}

function resolveEvidencePath(rootInput: string, file: string): { path: string; escaped: boolean; invalid?: string } {
  if (file.includes("\0")) return { path: file, escaped: false, invalid: "null byte" };
  const normalized = file.replace(/\\/g, "/");
  const root = resolve(rootInput);
  const absolute = isAbsolute(normalized) ? resolve(normalized) : resolve(root, normalized);
  const rel = relative(root, absolute);
  const escaped = rel === ".." || rel.startsWith("../") || isAbsolute(rel);
  return { path: absolute, escaped };
}

async function validateRealPath(
  rootInput: string,
  file: string,
): Promise<boolean> {
  const location = resolveEvidencePath(rootInput, file);
  if (location.invalid || location.escaped) return false;
  try {
    const realRoot = await realpath(resolve(rootInput));
    const realFile = await realpath(location.path);
    const rel = relative(realRoot, realFile);
    return !(rel === ".." || rel.startsWith("../") || isAbsolute(rel));
  } catch {
    return true;
  }
}

function addDuplicateIdErrors(
  ids: readonly (string | undefined)[],
  collection: string,
  errors: ValidationIssue[],
): void {
  const seen = new Map<string, number>();
  for (const [index, id] of ids.entries()) {
    if (id === undefined) continue;
    const first = seen.get(id);
    if (first !== undefined) {
      errors.push(issue({
        code: "DUPLICATE_ID",
        message: `Duplicate ${collection} id ${id}`,
        path: `${collection}[${index}].id`,
        hint: `The first occurrence is ${collection}[${first}]. Ids must be unique.`,
      }));
    } else {
      seen.set(id, index);
    }
  }
}

function checkEvidenceReferences(
  item: Record<string, unknown>,
  path: string,
  evidence: EvidenceIndex,
  errors: ValidationIssue[],
  required: boolean,
): void {
  const refs = item.evidence;
  if (refs === undefined) {
    if (required) {
      errors.push(issue({
        code: "MISSING_EVIDENCE",
        message: `${path}.evidence is required`,
        path: `${path}.evidence`,
        hint: "Add at least one evidence id from the evidence collection.",
      }));
    }
    return;
  }
  if (!Array.isArray(refs)) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: `${path}.evidence must be an array of evidence ids`,
      path: `${path}.evidence`,
      hint: "Use an array such as [\"E001\"].",
    }));
    return;
  }
  for (const [index, ref] of refs.entries()) {
    if (typeof ref !== "string" || ref.length === 0) {
      errors.push(issue({
        code: "INVALID_FIELD",
        message: `${path}.evidence[${index}] must be a non-empty string`,
        path: `${path}.evidence[${index}]`,
        hint: "Use an evidence id declared in evidence[].",
      }));
      continue;
    }
    if (!evidence.byId.has(ref)) {
      errors.push(issue({
        code: "EVIDENCE_REF_UNKNOWN",
        message: `${path}.evidence[${index}] references unknown evidence ${ref}`,
        path: `${path}.evidence[${index}]`,
        hint: "Add the evidence entry or fix the reference.",
      }));
    }
  }
  if (required && refs.length === 0) {
    errors.push(issue({
      code: "MISSING_EVIDENCE",
      message: `${path}.evidence is empty`,
      path: `${path}.evidence`,
      hint: "Add at least one evidence id so the claim can be reviewed.",
    }));
  }
}

function actorReferences(
  actorText: string,
  actors: ReadonlySet<string>,
): string[] {
  return actorText
    .split("|")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry !== "NONE" && entry !== "SYSTEM");
}

function isKnownStateMachine(entity: string, states: Record<string, unknown>): boolean {
  const normalize = (value: string) => value.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const target = normalize(entity);
  return Object.keys(states).some((key) => {
    const candidate = normalize(key);
    return candidate === target || candidate.startsWith(target) || target.startsWith(candidate);
  });
}

function checkApiAction(
  action: string,
  apis: readonly Api[],
  path: string,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): void {
  const http = /^\s*(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\S+)/i.exec(action);
  if (!http) {
    if (!/内部|internal|[./]/i.test(action)) {
      warnings.push(warning({
        code: "TRANSITION_ACTION_UNREGISTERED",
        message: `${path}.action does not look like an HTTP route or an explicit internal action`,
        path: `${path}.action`,
        hint: "Use 'METHOD /path' for an API entry, an api id, or state that this is an internal action.",
      }));
    }
    return;
  }
  const method = http[1]!.toUpperCase();
  const route = http[2]!;
  const found = apis.some((api) => api.method.toUpperCase() === method && api.path === route);
  if (!found) {
    errors.push(issue({
      code: "TRANSITION_ACTION_UNKNOWN",
      message: `${path}.action ${method} ${route} is not registered in apis[]`,
      path: `${path}.action`,
      hint: "Add the API to apis[] or change the action to an explicit internal action.",
    }));
  }
}

function checkCoverageRefs(
  refs: readonly string[],
  path: string,
  sets: ReadonlyMap<string, ReadonlySet<string>>,
  meta: Record<string, unknown>,
  evidenceIds: ReadonlySet<string>,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
): boolean {
  let hasEvidence = false;
  const allIds = new Set<string>();
  for (const values of sets.values()) {
    for (const value of values) allIds.add(value);
  }
  for (const [index, ref] of refs.entries()) {
    if (evidenceIds.has(ref)) {
      hasEvidence = true;
      continue;
    }
    if (sets.has(ref)) continue;
    if (allIds.has(ref)) continue;
    if (ref === "meta") continue;
    const dot = ref.indexOf(".");
    if (dot > 0) {
      const collection = ref.slice(0, dot);
      const id = ref.slice(dot + 1);
      const known = sets.get(collection);
      if (known !== undefined) {
        if (known.has(id)) continue;
        errors.push(issue({
          code: "COVERAGE_REF_UNKNOWN",
          message: `${path}.modelRefs[${index}] references missing ${collection}.${id}`,
          path: `${path}.modelRefs[${index}]`,
          hint: "Add the referenced entry or correct the collection/id.",
        }));
        continue;
      }
      if (collection === "meta") {
        if (id in meta) continue;
        errors.push(issue({
          code: "COVERAGE_REF_UNKNOWN",
          message: `${path}.modelRefs[${index}] references missing meta.${id}`,
          path: `${path}.modelRefs[${index}]`,
          hint: "Reference an existing meta field.",
        }));
        continue;
      }
    }
    warnings.push(warning({
      code: "COVERAGE_REF_UNRECOGNIZED",
      message: `${path}.modelRefs[${index}] "${ref}" is not a known collection.id reference`,
      path: `${path}.modelRefs[${index}]`,
      hint: "Use collection.id (for example entities.ORDER) or an evidence id.",
    }));
  }
  return hasEvidence;
}

export async function validateBusinessModel(
  raw: unknown,
  options: BusinessValidationOptions = {},
): Promise<BusinessValidationResult> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!isRecord(raw)) {
    errors.push(issue({
      code: "MODEL_NOT_OBJECT",
      message: "model root must be a JSON object",
      path: "$",
      hint: "A business model starts with meta, actors, entities and the other top-level collections.",
    }));
    return { errors, warnings };
  }

  for (const key of requiredTopLevelObjects) {
    if (!(key in raw)) {
      errors.push(issue({
        code: "MISSING_TOP_LEVEL",
        message: `missing top-level field ${key}`,
        path: key,
        hint: "See AGENT-MODELING-GUIDE §4 for the required shape.",
      }));
    } else if (!isRecord(raw[key])) {
      errors.push(issue({
        code: "INVALID_TOP_LEVEL_TYPE",
        message: `top-level field ${key} must be an object`,
        path: key,
        hint: "Replace the value with a JSON object.",
      }));
    }
  }
  for (const key of requiredTopLevelArrays) {
    if (!(key in raw)) {
      errors.push(issue({
        code: "MISSING_TOP_LEVEL",
        message: `missing top-level field ${key}`,
        path: key,
        hint: "See AGENT-MODELING-GUIDE §4 for the required shape.",
      }));
    } else if (!Array.isArray(raw[key])) {
      errors.push(issue({
        code: "INVALID_TOP_LEVEL_TYPE",
        message: `top-level field ${key} must be an array`,
        path: key,
        hint: "Replace the value with a JSON array.",
      }));
    }
  }
  for (const key of ["storages", "gaps"] as const) {
    if (key in raw && !Array.isArray(raw[key])) {
      errors.push(issue({
        code: "INVALID_TOP_LEVEL_TYPE",
        message: `optional top-level field ${key} must be an array when present`,
        path: key,
        hint: "Remove the field or use a JSON array.",
      }));
    }
  }

  const meta = isRecord(raw.meta) ? raw.meta : {};
  const requiredMetaStrings = [
    "modelId",
    "title",
    "version",
    "generatedAt",
    "sourceRepo",
    "sourceBranch",
    "sourceCommit",
    "evidencePolicy",
  ] as const;
  for (const field of requiredMetaStrings) {
    requireString(meta, field, "meta", errors, "Fill in the meta field from the current source snapshot.");
  }
  for (const field of ["scope", "outOfScope", "notClaimed"] as const) {
    const value = requireStringArray(meta, field, "meta", errors, "Use an array of short strings.");
    if (value.length === 0) {
      warnings.push(warning({
        code: "META_FIELD_EMPTY",
        message: `meta.${field} is empty`,
        path: `meta.${field}`,
        hint: "State the scope, non-goals and unclaimed conclusions explicitly.",
      }));
    }
  }
  if (meta.apiCoverage !== undefined && !isRecord(meta.apiCoverage)) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: "meta.apiCoverage must be an object when present",
      path: "meta.apiCoverage",
      hint: "Map controller/name to coverage text.",
    }));
  }
  if (meta.unmodeledStateMachines !== undefined && stringArray(meta.unmodeledStateMachines) === undefined) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: "meta.unmodeledStateMachines must be an array of strings when present",
      path: "meta.unmodeledStateMachines",
      hint: "List the state machines that were intentionally not modeled.",
    }));
  }
  if (meta.historicalStates !== undefined && !isRecord(meta.historicalStates)) {
    errors.push(issue({
      code: "INVALID_FIELD",
      message: "meta.historicalStates must be an object when present",
      path: "meta.historicalStates",
      hint: "Map state-machine names to historical state arrays.",
    }));
  }
  if (!("apiCoverage" in meta) || !("unmodeledStateMachines" in meta) || !("historicalStates" in meta)) {
    warnings.push(warning({
      code: "META_OPTIONAL_MISSING",
      message: "meta.apiCoverage, meta.unmodeledStateMachines or meta.historicalStates is missing",
      path: "meta",
      hint: "These fields make coverage and historical-state boundaries reviewable.",
    }));
  }

  const evidence = await validateEvidence(raw.evidence, options, errors, warnings);

  const asRecordArray = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? value.filter(isRecord) : [];

  const actors = asRecordArray(raw.actors);
  const entities = asRecordArray(raw.entities);
  const transitions = asRecordArray(raw.transitions);
  const apis = asRecordArray(raw.apis);
  const flows = asRecordArray(raw.flows);
  const integrations = asRecordArray(raw.integrations);
  const dataFlows = asRecordArray(raw.dataFlows);
  const crossApplication = asRecordArray(raw.crossApplication);
  const assumptions = asRecordArray(raw.assumptions);
  const facts = asRecordArray(raw.facts);
  const storages = asRecordArray(raw.storages);
  const gaps = asRecordArray(raw.gaps);
  const coverage = asRecordArray(raw.coverage);
  const permissions = isRecord(raw.permissions) ? raw.permissions : {};
  const states = isRecord(raw.states) ? raw.states : {};

  const ids = {
    actors: actors.map((item) => nonEmptyString(item.id)),
    entities: entities.map((item) => nonEmptyString(item.id)),
    transitions: transitions.map((item) => nonEmptyString(item.id)),
    apis: apis.map((item) => nonEmptyString(item.id)),
    flows: flows.map((item) => nonEmptyString(item.id)),
    integrations: integrations.map((item) => nonEmptyString(item.id)),
    dataFlows: dataFlows.map((item) => nonEmptyString(item.id)),
    crossApplication: crossApplication.map((item) => nonEmptyString(item.id)),
    assumptions: assumptions.map((item) => nonEmptyString(item.id)),
    facts: facts.map((item) => nonEmptyString(item.id)),
    storages: storages.map((item) => nonEmptyString(item.id)),
    gaps: gaps.map((item) => nonEmptyString(item.id)),
  };
  for (const [collection, values] of Object.entries(ids)) {
    addDuplicateIdErrors(values, collection, errors);
    for (const [index, id] of values.entries()) {
      if (id === undefined) {
        errors.push(issue({
          code: "MISSING_ID",
          message: `${collection}[${index}].id must be a non-empty string`,
          path: `${collection}[${index}].id`,
          hint: "Every modeled item needs a stable id.",
        }));
      }
    }
  }

  const actorIds = new Set(ids.actors.filter((id): id is string => id !== undefined));
  const entityIds = new Set(ids.entities.filter((id): id is string => id !== undefined));
  const apiIds = new Set(ids.apis.filter((id): id is string => id !== undefined));
  const assumptionIds = new Set(ids.assumptions.filter((id): id is string => id !== undefined));
  const factIds = new Set(ids.facts.filter((id): id is string => id !== undefined));
  const flowIds = new Set(ids.flows.filter((id): id is string => id !== undefined));
  const integrationIds = new Set(ids.integrations.filter((id): id is string => id !== undefined));
  const dataFlowIds = new Set(ids.dataFlows.filter((id): id is string => id !== undefined));
  const crossIds = new Set(ids.crossApplication.filter((id): id is string => id !== undefined));
  const evidenceIds = new Set(evidence.byId.keys());
  const permissionIds = new Set(Object.keys(permissions));
  const stateIds = new Set(Object.keys(states));

  for (const [index, item] of actors.entries()) {
    const path = `actors[${index}]`;
    requireString(item, "name", path, errors, "Use the role name shown to humans.");
    validateOptionalString(item, "description", path, errors);
    checkEvidenceReferences(item, path, evidence, errors, true);
    if (nonEmptyString(item.description) === undefined) {
      warnings.push(warning({
        code: "DISPLAY_FIELD_MISSING",
        message: `${path}.description is missing`,
        path: `${path}.description`,
        hint: "A short description improves the viewer inspector.",
      }));
    }
  }

  for (const [index, item] of entities.entries()) {
    const path = `entities[${index}]`;
    requireString(item, "table", path, errors, "Use the SQL table or persistence object name.");
    requireString(item, "purpose", path, errors, "Describe the entity in business terms.");
    requireStringArray(item, "keyFields", path, errors, "List only fields that matter for review.");
    optionalStringOrArray(item, "constraints", path, errors, "List real database or code constraints.");
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  for (const [index, item] of transitions.entries()) {
    const path = `transitions[${index}]`;
    const entity = requireString(item, "entity", path, errors, "Reference an entity id.");
    requireString(item, "from", path, errors, "Use state names separated by | or NONE.");
    requireString(item, "to", path, errors, "Use state names separated by |.");
    requireString(item, "event", path, errors, "Name the domain event.");
    const action = requireString(item, "action", path, errors, "Use METHOD /path, an api id or an explicit internal action.");
    requireString(item, "guard", path, errors, "State the actual guard conditions.");
    requireStringArray(item, "effects", path, errors, "List real writes, logs, tasks or external calls.");
    checkEvidenceReferences(item, path, evidence, errors, true);
    if (entity !== undefined && !entityIds.has(entity) && !isKnownStateMachine(entity, states)) {
      errors.push(issue({
        code: "ENTITY_REF_UNKNOWN",
        message: `${path}.entity references unknown entity ${entity}`,
        path: `${path}.entity`,
        hint: "Add the entity to entities[] or correct the id.",
      }));
    }
    if (action !== undefined) {
      checkApiAction(action, apis as unknown as Api[], `${path}`, errors, warnings);
      if (apiIds.has(action)) continue;
    }
    const fromStates = stringValue(item.from)?.split("|").map((state) => state.trim()) ?? [];
    const toStates = stringValue(item.to)?.split("|").map((state) => state.trim()) ?? [];
    const knownStates = Object.values(states).filter(isRecord);
    const hasState = (state: string) => state === "NONE" || state === "ANY" || state === "*" || knownStates.some((map) => state in map);
    for (const state of [...fromStates, ...toStates]) {
      if (!hasState(state)) {
        warnings.push(warning({
          code: "STATE_REF_UNKNOWN",
          message: `${path} references state "${state}" that is not declared in states`,
          path,
          hint: "Add the state to states or correct the transition.",
        }));
      }
    }
  }

  for (const [index, item] of apis.entries()) {
    const path = `apis[${index}]`;
    requireString(item, "method", path, errors, "Use the HTTP method registered by the controller.");
    requireString(item, "path", path, errors, "Use the exact route.");
    requireString(item, "permission", path, errors, "Use the permission code or isAuthenticated.");
    requireString(item, "response", path, errors, "Describe the response contract.");
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  for (const [index, item] of flows.entries()) {
    const path = `flows[${index}]`;
    requireString(item, "name", path, errors, "Give the end-to-end flow a human name.");
    const steps = item.steps;
    if (!Array.isArray(steps)) {
      errors.push(issue({
        code: "INVALID_FIELD",
        message: `${path}.steps must be an array`,
        path: `${path}.steps`,
        hint: "Each step needs order, actor, action, system and persistence.",
      }));
      continue;
    }
    const orders = new Set<number>();
    for (const [stepIndex, step] of steps.entries()) {
      const stepPath = `${path}.steps[${stepIndex}]`;
      if (!isRecord(step)) {
        errors.push(issue({
          code: "INVALID_ITEM",
          message: `${stepPath} must be an object`,
          path: stepPath,
          hint: "Each flow step is an object.",
        }));
        continue;
      }
      const order = integerValue(step.order);
      if (order === undefined || order < 1) {
        errors.push(issue({
          code: "INVALID_FIELD",
          message: `${stepPath}.order must be a positive integer`,
          path: `${stepPath}.order`,
          hint: "Steps are ordered starting at 1.",
        }));
      } else if (orders.has(order)) {
        errors.push(issue({
          code: "DUPLICATE_STEP_ORDER",
          message: `${stepPath}.order ${order} is duplicated in ${path}`,
          path: `${stepPath}.order`,
          hint: "Use a unique order for each step.",
        }));
      } else {
        orders.add(order);
      }
      const actorText = requireString(step, "actor", stepPath, errors, "Reference actor ids separated by |.");
      requireString(step, "action", stepPath, errors, "Describe the human action.");
      requireString(step, "system", stepPath, errors, "Name the system component.");
      requireString(step, "persistence", stepPath, errors, "Name the persistence effect or 无.");
      checkEvidenceReferences(step, stepPath, evidence, errors, true);
      if (actorText !== undefined) {
        for (const actor of actorReferences(actorText, actorIds)) {
          if (!actorIds.has(actor)) {
            errors.push(issue({
              code: "ACTOR_REF_UNKNOWN",
              message: `${stepPath}.actor references unknown actor ${actor}`,
              path: `${stepPath}.actor`,
              hint: "Add the actor to actors[] or correct the id.",
            }));
          }
        }
      }
    }
  }

  for (const [index, item] of integrations.entries()) {
    const path = `integrations[${index}]`;
    requireString(item, "name", path, errors, "Name the integration.");
    requireString(item, "protocol", path, errors, "Name the protocol or signature scheme.");
    requireString(item, "endpoint", path, errors, "Use the real endpoint or method + path.");
    requireString(item, "auth", path, errors, "Describe the authentication boundary.");
    validateOptionalString(item, "businessType", path, errors);
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  for (const [index, item] of dataFlows.entries()) {
    const path = `dataFlows[${index}]`;
    requireString(item, "from", path, errors, "Name the declared source component.");
    requireString(item, "to", path, errors, "Name the declared target component.");
    requireString(item, "data", path, errors, "Name the data identity carried by this flow.");
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  for (const [index, item] of crossApplication.entries()) {
    const path = `crossApplication[${index}]`;
    requireString(item, "shared", path, errors, "Name the shared table or master data.");
    requireString(item, "tripUsage", path, errors, "Describe how the trip domain uses it.");
    requireString(item, "cashUsage", path, errors, "Describe how the cash domain uses it.");
    requireString(item, "rule", path, errors, "State the shared rule.");
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  for (const [index, item] of assumptions.entries()) {
    const path = `assumptions[${index}]`;
    requireString(item, "topic", path, errors, "Name the assumption topic.");
    requireString(item, "statement", path, errors, "State the unverified rule.");
    requireString(item, "impact", path, errors, "State what the assumption affects.");
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  for (const [index, item] of facts.entries()) {
    const path = `facts[${index}]`;
    requireString(item, "statement", path, errors, "State the code-proven fact.");
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  for (const [index, item] of storages.entries()) {
    const path = `storages[${index}]`;
    requireString(item, "name", path, errors, "Name the storage or configuration data identity.");
    requireString(item, "kind", path, errors, "Describe the storage kind, e.g. spring-config.");
    requireString(item, "purpose", path, errors, "Describe what the storage determines.");
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  for (const [index, item] of gaps.entries()) {
    const path = `gaps[${index}]`;
    requireString(item, "status", path, errors, "Describe the gap status.");
    requireString(item, "subject", path, errors, "Name the gap subject.");
    requireString(item, "statement", path, errors, "State the explicit gap.");
    checkEvidenceReferences(item, path, evidence, errors, true);
  }

  const coverageSets = new Map<string, ReadonlySet<string>>([
    ["actors", actorIds],
    ["entities", entityIds],
    ["transitions", new Set(ids.transitions.filter((id): id is string => id !== undefined))],
    ["apis", apiIds],
    ["flows", flowIds],
    ["integrations", integrationIds],
    ["dataFlows", dataFlowIds],
    ["crossApplication", crossIds],
    ["evidence", evidenceIds],
    ["assumptions", assumptionIds],
    ["facts", factIds],
    ["storages", new Set(ids.storages.filter((id): id is string => id !== undefined))],
    ["gaps", new Set(ids.gaps.filter((id): id is string => id !== undefined))],
    ["permissions", permissionIds],
    ["states", stateIds],
  ]);
  for (const [index, item] of coverage.entries()) {
    const path = `coverage[${index}]`;
    requireString(item, "requirement", path, errors, "Name the requirement covered by the model.");
    const refs = requireStringArray(item, "modelRefs", path, errors, "Reference collection.id or evidence ids.");
    const status = requireString(item, "status", path, errors, "Use covered, partial or gap.");
    if (status !== undefined && !["covered", "partial", "gap"].includes(status)) {
      errors.push(issue({
        code: "INVALID_COVERAGE_STATUS",
        message: `${path}.status must be covered, partial or gap`,
        path: `${path}.status`,
        hint: "Use one of the three documented coverage statuses.",
      }));
    }
    const hasEvidence = checkCoverageRefs(refs, path, coverageSets, meta, evidenceIds, errors, warnings);
    if (!hasEvidence) {
      warnings.push(warning({
        code: "COVERAGE_WITHOUT_EVIDENCE",
        message: `${path}.modelRefs does not reference any evidence id`,
        path: `${path}.modelRefs`,
        hint: "Add at least one evidence id so the coverage claim is reviewable.",
      }));
    }
  }

  for (const [key, value] of Object.entries(permissions)) {
    const path = `permissions.${key}`;
    if (!isRecord(value)) {
      errors.push(issue({
        code: "INVALID_ITEM",
        message: `${path} must be an object`,
        path,
        hint: "Each permission group needs prefix, actions, rules and evidence.",
      }));
      continue;
    }
    requireString(value, "prefix", path, errors, "Use the real permission prefix.");
    requireStringArray(value, "actions", path, errors, "List the actions registered by the code.");
    optionalStringOrArray(value, "rules", path, errors, "State the real guard rules.");
    checkEvidenceReferences(value, path, evidence, errors, true);
  }

  for (const [key, value] of Object.entries(states)) {
    const path = `states.${key}`;
    if (!isRecord(value)) {
      errors.push(issue({
        code: "INVALID_ITEM",
        message: `${path} must be an object mapping state names to descriptions`,
        path,
        hint: "Use {\"DRAFT\": \"...\"} for each state machine.",
      }));
      continue;
    }
    for (const [state, description] of Object.entries(value)) {
      if (typeof description !== "string" || description.trim().length === 0) {
        errors.push(issue({
          code: "INVALID_FIELD",
          message: `${path}.${state} must be a non-empty string`,
          path: `${path}.${state}`,
          hint: "Describe when the state is reachable and what it means.",
        }));
      }
    }
  }

  const referenceText = [
    ...dataFlows.flatMap((item) => [stringValue(item.id), stringValue(item.from), stringValue(item.to), stringValue(item.data)]),
    ...flows.flatMap((item) => (Array.isArray(item.steps) ? item.steps.flatMap((step) => isRecord(step) ? [stringValue(step.system), stringValue(step.persistence), stringValue(step.action)] : []) : [])),
    ...integrations.flatMap((item) => [stringValue(item.endpoint), stringValue(item.businessType), stringValue(item.name)]),
    ...crossApplication.flatMap((item) => [stringValue(item.shared), stringValue(item.tripUsage), stringValue(item.cashUsage), stringValue(item.rule)]),
    ...transitions.flatMap((item) => [stringValue(item.entity), stringValue(item.action), ...(stringArray(item.effects) ?? [])]),
    ...apis.flatMap((item) => [stringValue(item.path), stringValue(item.id)]),
  ].filter((value): value is string => value !== undefined).join("\n").toLowerCase();
  for (const [index, entity] of entities.entries()) {
    const id = nonEmptyString(entity.id);
    const table = nonEmptyString(entity.table);
    if (id === undefined && table === undefined) continue;
    const idHit = id !== undefined && referenceText.includes(id.toLowerCase());
    const tableHit = table !== undefined && referenceText.includes(table.toLowerCase());
    if (!idHit && !tableHit) {
      warnings.push(warning({
        code: "ENTITY_NOT_REFERENCED",
        message: `entities[${index}] ${id ?? table} is not referenced by any dataFlow, flow step, integration or cross-application entry`,
        path: `entities[${index}]`,
        hint: "Support-only tables may stay unmodeled; confirm this is intentional.",
      }));
    }
  }

  const model: BusinessModel = {
    meta: meta as unknown as Meta,
    actors: actors as unknown as Actor[],
    permissions: permissions as unknown as Record<string, PermissionGroup>,
    entities: entities as unknown as Entity[],
    states: states as unknown as Record<string, Record<string, string>>,
    transitions: transitions as unknown as Transition[],
    apis: apis as unknown as Api[],
    flows: flows as unknown as Flow[],
    integrations: integrations as unknown as Integration[],
    dataFlows: dataFlows as unknown as DataFlow[],
    crossApplication: crossApplication as unknown as CrossApplication[],
    evidence: evidence.items,
    assumptions: assumptions as unknown as Assumption[],
    facts: facts as unknown as Fact[],
    storages: storages as unknown as Storage[],
    gaps: gaps as unknown as Gap[],
    coverage: coverage as unknown as Coverage[],
  };

  let authored: AuthoredModel | undefined;
  if (errors.length === 0) {
    try {
      const projection = convertBusinessModel(model);
      warnings.push(...projection.warnings);
      const parsed = parseModel(serializeAuthoredModel(projection.model));
      if (!parsed.ok) {
        for (const item of parsed.issues) {
          errors.push(issue({
            code: "PROJECTION_INVALID",
            message: item.message,
            path: `projection.${pathFromParts(item.path)}`,
            hint: "The business model is structurally valid but its viewer projection is not. Report this as a converter bug.",
          }));
        }
      } else {
        authored = projection.model;
      }
    } catch (error) {
      errors.push(issue({
        code: "PROJECTION_FAILED",
        message: `could not project the business model to AuthoredModel: ${error instanceof Error ? error.message : String(error)}`,
        path: "projection",
        hint: "Check ids and endpoint names; report this if the model is otherwise valid.",
      }));
    }
  }

  return { model, authored, errors, warnings };
}
