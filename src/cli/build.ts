import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  formatIssuesText,
  issue,
  type ValidationIssue,
} from "../project/issues.js";
import { validateModelInput } from "./model-validation.js";

export interface BuildOptions {
  modelPath: string;
  displayPath: string;
  out: string;
  basePath: string;
  title: string;
  packageRoot: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case "\"": return "&quot;";
      default: return "&#39;";
    }
  });
}

function normalizeBasePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed === ".") return "./";
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

function scriptString(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

async function packageVersion(packageRoot: string): Promise<string> {
  try {
    const raw = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof raw.version === "string" ? raw.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function reportIssues(label: string, issues: readonly ValidationIssue[]): void {
  process.stderr.write(formatIssuesText(label, issues));
}

export async function runBuild(options: BuildOptions): Promise<number> {
  const displayPath = options.displayPath;
  const validation = await validateModelInput({
    modelPath: options.modelPath,
    displayPath,
    root: process.cwd(),
    checkEvidence: true,
  });
  const errors = validation.issues.filter((item) => item.severity === "error");
  const warnings = validation.issues.filter((item) => item.severity === "warning");
  if (warnings.length > 0) reportIssues(`${displayPath} (warnings)`, warnings);
  if (validation.code !== 0) {
    reportIssues(displayPath, errors.length > 0 ? errors : validation.issues);
    return validation.code;
  }
  if (validation.authoredText === undefined) {
    reportIssues(displayPath, [
      issue({
        code: "PROJECTION_FAILED",
        message: "validated model did not produce a viewer AuthoredModel",
        path: "$",
        file: displayPath,
        hint: "Run system-model-viewer validate for details.",
      }),
    ]);
    return 1;
  }

  const outPath = resolve(options.out);
  if (outPath === resolve(process.cwd()) || dirname(outPath) === outPath) {
    reportIssues(displayPath, [
      issue({
        code: "OUTPUT_PATH_UNSAFE",
        message: `refusing to replace ${options.out}`,
        path: "$",
        hint: "Choose a dedicated --out directory such as _site or dist/site.",
      }),
    ]);
    return 2;
  }

  let template: string;
  let style: Buffer;
  let app: Buffer;
  try {
    [template, style, app] = await Promise.all([
      readFile(join(options.packageRoot, "public", "static-index.html"), "utf8"),
      readFile(join(options.packageRoot, "dist", "public", "style.css")),
      readFile(join(options.packageRoot, "dist", "public", "app.static.js")),
    ]);
  } catch (error) {
    reportIssues(displayPath, [
      issue({
        code: "STATIC_ASSETS_MISSING",
        message: error instanceof Error ? error.message : String(error),
        path: "$",
        hint: "Run npm run build before system-model-viewer build.",
      }),
    ]);
    return 1;
  }

  const basePath = normalizeBasePath(options.basePath);
  const title = options.title.trim().length > 0 ? options.title.trim() : "系统模型查看器";
  const html = template
    .replaceAll("__BASE_PATH__", escapeHtml(basePath))
    .replaceAll("__TITLE__", escapeHtml(title));
  const modelText = validation.authoredText;
  const digest = createHash("sha256").update(modelText).digest("hex");
  const version = await packageVersion(options.packageRoot);
  const metadata = {
    file: basename(options.modelPath),
    title,
    bytes: Buffer.byteLength(modelText, "utf8"),
    sha256: digest,
    generator: `system-model-viewer@${version}`,
  };
  const embedded = [
    `window.__EMBEDDED_MODEL__ = ${scriptString(modelText)};`,
    `window.__EMBEDDED_MODEL_META__ = ${JSON.stringify(metadata)};`,
    "",
  ].join("\n");

  await mkdir(dirname(outPath), { recursive: true });
  const temporary = await mkdtemp(join(dirname(outPath), `.${basename(outPath)}.tmp-`));
  try {
    await writeFile(join(temporary, "index.html"), html, "utf8");
    await writeFile(join(temporary, "style.css"), style);
    await writeFile(join(temporary, "app.js"), app);
    await writeFile(join(temporary, "model-embedded.js"), embedded, "utf8");
    await rm(outPath, { recursive: true, force: true });
    await rename(temporary, outPath);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }

  process.stdout.write(`Built static viewer: ${displayPath} -> ${options.out}\n`);
  process.stdout.write(`Model SHA-256: ${digest}\n`);
  process.stdout.write("Files: index.html, app.js, style.css, model-embedded.js\n");
  return 0;
}
