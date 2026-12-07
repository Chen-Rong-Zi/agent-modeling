import { createServer as createHttpServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseModel } from "../model.js";
import {
  validateBusinessModel,
} from "../project/business-model.js";
import { serializeAuthoredModel } from "../project/convert.js";
import { formatIssuesText, type ValidationIssue } from "../project/issues.js";

interface StaticAsset {
  path: string;
  contentType: string;
}

export interface ServeOptions {
  modelPath: string;
  displayPath?: string;
  port: number;
  host: string;
  packageRoot: string;
}

type HttpMethod = "GET" | "HEAD";

function staticAssets(packageRoot: string): Map<string, StaticAsset> {
  return new Map([
    ["/", { path: join(packageRoot, "public", "index.html"), contentType: "text/html; charset=utf-8" }],
    ["/style.css", { path: join(packageRoot, "dist", "public", "style.css"), contentType: "text/css; charset=utf-8" }],
    ["/app.js", { path: join(packageRoot, "dist", "public", "app.js"), contentType: "text/javascript; charset=utf-8" }],
  ]);
}

function rawPathname(url: string): string {
  const raw = url.split("?")[0]?.split("#")[0] ?? "/";
  return raw.startsWith("/") ? raw : `/${raw}`;
}

function hasTraversal(rawPath: string): boolean {
  if (rawPath.includes("\0")) return true;
  const variants = [rawPath];
  let current = rawPath;
  for (let index = 0; index < 3; index += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      variants.push(next);
      current = next;
    } catch {
      return true;
    }
  }
  return variants.some((value) => value.includes("..") || value.includes("\\") || value.includes("\0"));
}

function end(
  response: import("node:http").ServerResponse,
  method: HttpMethod,
  status: number,
  headers: Record<string, string | number>,
  body?: Buffer | string,
): void {
  const payload = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  response.writeHead(status, {
    ...headers,
    ...(payload === undefined ? {} : { "Content-Length": payload.byteLength }),
  });
  if (method === "HEAD" || payload === undefined) response.end();
  else response.end(payload);
}

function notFound(response: import("node:http").ServerResponse, method: HttpMethod): void {
  end(response, method, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
}

export function createReadOnlyServer(modelBytes: Buffer, packageRoot: string): Server {
  const assets = staticAssets(packageRoot);
  return createHttpServer(async (request, response) => {
    const rawMethod = request.method ?? "GET";
    if (rawMethod !== "GET" && rawMethod !== "HEAD") {
      end(response, "GET", 405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" }, "Method Not Allowed\n");
      return;
    }
    const method = rawMethod as HttpMethod;
    const rawPath = rawPathname(request.url ?? "/");
    if (hasTraversal(rawPath)) {
      notFound(response, method);
      return;
    }
    let pathname: string;
    try {
      pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      notFound(response, method);
      return;
    }
    if (pathname === "/model") {
      end(response, method, 200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      }, modelBytes);
      return;
    }
    const asset = assets.get(pathname);
    if (!asset) {
      notFound(response, method);
      return;
    }
    try {
      const contents = await readFile(asset.path);
      end(response, method, 200, { "Content-Type": asset.contentType }, contents);
    } catch {
      notFound(response, method);
    }
  });
}

function reportIssues(label: string, issues: readonly ValidationIssue[]): void {
  process.stderr.write(formatIssuesText(label, issues));
}

function reportWarnings(label: string, issues: readonly ValidationIssue[]): void {
  if (issues.length === 0) return;
  const shown = issues.slice(0, 10);
  process.stderr.write(`${label}: ${issues.length} warning(s)\n`);
  for (const item of shown) {
    process.stderr.write(`warning: ${item.path}: ${item.message}\n`);
  }
  if (issues.length > shown.length) {
    process.stderr.write(`... ${issues.length - shown.length} more warning(s); run validate for details.\n`);
  }
}

async function loadModelBytes(
  modelPath: string,
  modelText: string,
): Promise<{ bytes?: Buffer; errors?: ValidationIssue[] }> {
  let raw: unknown;
  try {
    raw = JSON.parse(modelText);
  } catch (error) {
    return {
      errors: [{
        code: "JSON_PARSE",
        message: error instanceof Error ? error.message : "Invalid JSON",
        path: "$",
        severity: "error",
        hint: "The input must be a JSON document.",
      }],
    };
  }
  const object = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  const isAuthored = object !== undefined && "root" in object && "data" in object && "connections" in object;
  const isBusiness = object !== undefined && "meta" in object && !isAuthored;

  if (isAuthored) {
    const parsed = parseModel(modelText);
    if (!parsed.ok) {
      return {
        errors: parsed.issues.map((item) => ({
          code: "AUTHORED_MODEL_INVALID",
          message: item.message,
          path: item.path.map((part) => typeof part === "number" ? `[${part}]` : part).join(".").replace(/\.\[/g, "["),
          severity: "error" as const,
          hint: "Fix the AuthoredModel schema before serving it.",
        })),
      };
    }
    return { bytes: Buffer.from(modelText, "utf8") };
  }

  if (isBusiness) {
    const validation = await validateBusinessModel(raw, { checkEvidence: false });
    const all = [...validation.errors, ...validation.warnings];
    const blocking = all.filter((item) => item.severity === "error");
    if (blocking.length > 0 || validation.authored === undefined) {
      return { errors: blocking.length > 0 ? blocking : [{
        code: "PROJECTION_FAILED",
        message: "business model could not be projected to AuthoredModel",
        path: "projection",
        severity: "error",
        hint: "Run system-model-viewer validate for details.",
      }] };
    }
    reportWarnings(basename(modelPath), validation.warnings);
    return { bytes: Buffer.from(serializeAuthoredModel(validation.authored), "utf8") };
  }

  return {
    errors: [{
      code: "UNKNOWN_MODEL_FORMAT",
      message: "input is neither a business model (meta/actors/...) nor a viewer model (root/data/connections)",
      path: "$",
      severity: "error",
      hint: "Use model.json from the modeling guide or viewer/system.json from the viewer.",
    }],
  };
}

export async function runServe(options: ServeOptions): Promise<number> {
  const displayPath = options.displayPath ?? options.modelPath;
  let modelText: string;
  try {
    modelText = await readFile(options.modelPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason = code === "ENOENT" ? "not found" : `cannot read (${code ?? "unknown error"})`;
    process.stderr.write(`Error: model file ${reason}: ${displayPath}\n`);
    return 2;
  }
  const loaded = await loadModelBytes(options.modelPath, modelText);
  if (loaded.errors) {
    const parseFailure = loaded.errors.find((item) => item.code === "JSON_PARSE");
    if (parseFailure) {
      process.stderr.write(`Error: invalid JSON in ${displayPath}: ${parseFailure.message}\n`);
      return 2;
    }
    reportIssues(displayPath, loaded.errors);
    return 1;
  }
  const server = createReadOnlyServer(loaded.bytes!, options.packageRoot);
  return await new Promise<number>((resolvePromise) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      if (timer !== undefined) clearTimeout(timer);
    };
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(code);
    };
    const onSignal = () => {
      if (settled) return;
      process.stderr.write("Shutting down.\n");
      server.close(() => finish(0));
      server.closeIdleConnections?.();
      timer = setTimeout(() => {
        server.closeAllConnections?.();
        finish(0);
      }, 1500);
      timer.unref();
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        process.stderr.write(`Error: port ${options.port} is already in use; choose another --port.\n`);
      } else {
        process.stderr.write(`Error: cannot listen on ${options.host}:${options.port}: ${error.message}\n`);
      }
      finish(1);
    });
    server.listen(options.port, options.host, () => {
      const address = server.address();
      const actualPort = address !== null && typeof address === "object" ? address.port : options.port;
      process.stdout.write(`Serving ${options.displayPath ?? options.modelPath} at http://${options.host}:${actualPort}\n`);
    });
  });
}
