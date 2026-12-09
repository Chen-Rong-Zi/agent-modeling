import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runServe } from "./serve.js";
import { runValidate } from "./validate-command.js";
import { runBuild } from "./build.js";
import { ModelInputError } from "./model-input.js";
import { queryFlow, queryModule } from "./query-command.js";
import { formatTraceText, traceModel } from "./trace-command.js";

const usage = `system-model-viewer <command> [options]

Commands:
  serve <model.json> [--port 3000] [--host 127.0.0.1]
  validate <model.json> [--root <dir>] [--json]
  build <model.json> --out <dir> [--base-path ./] [--title "..."]
  export <model.json> --out <dir> [--base-path ./] [--title "..."]
  query module <model.json> --id <id> | --name <name>
  query flow <model.json> --id <flowId>
  trace <model.json> --module <id> --field <name> [--depth N] [--json]

Inputs:
  business model   meta/actors/entities/states/transitions/apis/flows/...
  viewer model     id/root/data/connections/chains (AuthoredModel)

Exit codes:
  0  success (warnings allowed)
  1  validation/input/model error
  2  unreadable file or invalid JSON (validate); trace has unresolved nodes

Other:
  --help, -h       show this help
  --version, -v    print the package version
`;

const serveUsage = `Usage: system-model-viewer serve <model.json> [--port 3000] [--host 127.0.0.1]

Serve a business model or viewer AuthoredModel over read-only HTTP.

Options:
  --port <n>    listen port; 0 asks the OS for a free port (default: 3000)
  --host <ip>   bind address (default: 127.0.0.1)
  --help, -h    show this help
`;

const validateUsage = `Usage: system-model-viewer validate <model.json> [--root <dir>] [--json]

Validate a business model or viewer AuthoredModel.

Options:
  --root <dir>  evidence resolution root, tried before the model directory
  --json        print a machine-readable issue array
  --help, -h    show this help
`;

const buildUsage = `Usage: system-model-viewer build <model.json> --out <dir> [--base-path ./] [--title "..."]

Build a self-contained static viewer with the model embedded in the page.

Options:
  --out <dir>        output directory; replaced on success (required)
  --base-path <path> prefix for asset URLs (default: ./)
  --title <text>     browser title for the static page
  --help, -h         show this help
`;

const queryUsage = `Usage: system-model-viewer query module <model.json> --id <id> | --name <name>
       system-model-viewer query flow <model.json> --id <flowId>

Query a business model or viewer AuthoredModel without writing it.

Commands:
  module <model>   module details, boundary flows and internal entry/exit mapping
  flow <model>     ordered module chain, edges and data fields for one flow id

Options:
  --id <id>       stable module id, or exact flow id
  --name <name>   module name (case-insensitive; unique exact match wins)
  --help, -h      show this help

Exit codes: 0 result found, 1 input/model error or selector not found.
`;

const traceUsage = `Usage: system-model-viewer trace <model.json> --module <id> --field <name> [--depth N] [--json]

Trace a field upstream through incoming flows. Read-only; never writes the model.

Options:
  --module <id>   consumer module id (required)
  --field <name>  field or data identity to resolve (required)
  --depth <n>     maximum provider hops from the consumer (default: 3)
  --json          print the stable JSON result instead of the text tree
  --help, -h      show this help

Exit codes:
  0  trace resolved (gaps and cycles may still be reported)
  1  input/model error
  2  trace is partial: unresolved entries are present
`;

interface ParsedFlags {
  positionals: string[];
  values: Map<string, string | true>;
  error?: string;
}

function parseFlags(
  args: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[],
): ParsedFlags {
  const values = new Map<string, string | true>();
  const positionals: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    if (argument === "--") {
      positionals.push(...args.slice(index + 1));
      break;
    }
    if (!argument.startsWith("--")) {
      positionals.push(argument);
      continue;
    }
    const body = argument.slice(2);
    const equals = body.indexOf("=");
    const name = equals >= 0 ? body.slice(0, equals) : body;
    const inline = equals >= 0 ? body.slice(equals + 1) : undefined;
    if (valueFlags.includes(name)) {
      if (values.has(name)) return { positionals, values, error: `--${name} was provided more than once` };
      const value = inline ?? args[++index];
      if (value === undefined || value.length === 0 || value.startsWith("--")) {
        return { positionals, values, error: `--${name} requires a value` };
      }
      values.set(name, value);
      continue;
    }
    if (booleanFlags.includes(name)) {
      if (inline !== undefined) return { positionals, values, error: `--${name} does not take a value` };
      if (values.has(name)) return { positionals, values, error: `--${name} was provided more than once` };
      values.set(name, true);
      continue;
    }
    return { positionals, values, error: `unknown option --${name}` };
  }
  return { positionals, values };
}

function usageError(message: string): number {
  process.stderr.write(`system-model-viewer: ${message}\n\n${usage}`);
  return 2;
}

function findPackageRoot(start: string): string {
  let current = start;
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(current, "package.json"))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

async function packageVersion(packageRoot: string): Promise<string> {
  try {
    const raw = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as { version?: unknown };
    return typeof raw.version === "string" ? raw.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const packageRoot = findPackageRoot(dirname(fileURLToPath(import.meta.url)));
  const [command, ...rest] = argv;

  if (command === undefined) return usageError("missing command");
  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(usage);
    return 0;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    process.stdout.write(`${await packageVersion(packageRoot)}\n`);
    return 0;
  }
  if (command === "serve" && (rest.includes("--help") || rest.includes("-h"))) {
    process.stdout.write(serveUsage);
    return 0;
  }
  if (command === "validate" && (rest.includes("--help") || rest.includes("-h"))) {
    process.stdout.write(validateUsage);
    return 0;
  }
  if ((command === "build" || command === "export") &&
      (rest.includes("--help") || rest.includes("-h"))) {
    process.stdout.write(buildUsage);
    return 0;
  }
  if (command === "query" && (rest.includes("--help") || rest.includes("-h"))) {
    process.stdout.write(queryUsage);
    return 0;
  }
  if (command === "trace" && (rest.includes("--help") || rest.includes("-h"))) {
    process.stdout.write(traceUsage);
    return 0;
  }

  if (command === "serve") {
    const parsed = parseFlags(rest, ["port", "host"], []);
    if (parsed.error) return usageError(parsed.error);
    if (parsed.positionals.length !== 1) return usageError("serve requires exactly one <model.json>");
    const portText = parsed.values.get("port");
    const port = portText === undefined ? 3000 : Number(portText);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      return usageError("--port must be an integer from 0 to 65535");
    }
    const hostValue = parsed.values.get("host");
    const host = typeof hostValue === "string" ? hostValue : "127.0.0.1";
    if (host.trim().length === 0) return usageError("--host must not be empty");
    try {
      return await runServe({
        modelPath: resolve(parsed.positionals[0]!),
        displayPath: parsed.positionals[0]!,
        port,
        host,
        packageRoot,
      });
    } catch (error) {
      process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  if (command === "validate") {
    const parsed = parseFlags(rest, ["root"], ["json"]);
    if (parsed.error) return usageError(parsed.error);
    if (parsed.positionals.length !== 1) return usageError("validate requires exactly one <model.json>");
    const rootValue = parsed.values.get("root");
    const root = typeof rootValue === "string" ? resolve(rootValue) : process.cwd();
    try {
      return await runValidate({
        modelPath: resolve(parsed.positionals[0]!),
        displayPath: parsed.positionals[0]!,
        root,
        json: parsed.values.has("json"),
      });
    } catch (error) {
      process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  if (command === "build" || command === "export") {
    const parsed = parseFlags(rest, ["out", "base-path", "title"], []);
    if (parsed.error) return usageError(parsed.error);
    if (parsed.positionals.length !== 1) {
      return usageError(`${command} requires exactly one <model.json>`);
    }
    const out = parsed.values.get("out");
    if (typeof out !== "string") return usageError("build requires --out <dir>");
    const basePathValue = parsed.values.get("base-path");
    const titleValue = parsed.values.get("title");
    try {
      return await runBuild({
        modelPath: resolve(parsed.positionals[0]!),
        displayPath: parsed.positionals[0]!,
        out,
        basePath: typeof basePathValue === "string" ? basePathValue : "./",
        title: typeof titleValue === "string" ? titleValue : "系统模型查看器",
        packageRoot,
      });
    } catch (error) {
      process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  if (command === "query") {
    const [subcommand, ...queryArgs] = rest;
    if (subcommand !== "module" && subcommand !== "flow") {
      process.stderr.write(`system-model-viewer: query requires "module" or "flow"\n\n${queryUsage}`);
      return 1;
    }
    const parsed = parseFlags(queryArgs, ["id", "name"], []);
    if (parsed.error) {
      process.stderr.write(`system-model-viewer: ${parsed.error}\n\n${queryUsage}`);
      return 1;
    }
    if (parsed.positionals.length !== 1) {
      process.stderr.write(`system-model-viewer: query ${subcommand} requires exactly one <model.json>\n\n${queryUsage}`);
      return 1;
    }
    const modelPath = parsed.positionals[0]!;
    try {
      if (subcommand === "module") {
        const id = parsed.values.get("id");
        const name = parsed.values.get("name");
        if ((id === undefined) === (name === undefined)) {
          process.stderr.write(`system-model-viewer: query module requires exactly one of --id or --name\n\n${queryUsage}`);
          return 1;
        }
        const result = await queryModule({
          modelPath,
          ...(typeof id === "string" ? { id } : {}),
          ...(typeof name === "string" ? { name } : {}),
        });
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }
      const id = parsed.values.get("id");
      if (typeof id !== "string") {
        process.stderr.write(`system-model-viewer: query flow requires --id <flowId>\n\n${queryUsage}`);
        return 1;
      }
      if (parsed.values.has("name")) {
        process.stderr.write(`system-model-viewer: query flow uses --id, not --name\n\n${queryUsage}`);
        return 1;
      }
      const result = await queryFlow({ modelPath, id });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    } catch (error) {
      if (error instanceof ModelInputError) {
        process.stderr.write(`system-model-viewer: ${error.message}\n`);
        return 1;
      }
      throw error;
    }
  }

  if (command === "trace") {
    const parsed = parseFlags(rest, ["module", "field", "depth"], ["json"]);
    if (parsed.error) {
      process.stderr.write(`system-model-viewer: ${parsed.error}\n\n${traceUsage}`);
      return 1;
    }
    if (parsed.positionals.length !== 1) {
      process.stderr.write(`system-model-viewer: trace requires exactly one <model.json>\n\n${traceUsage}`);
      return 1;
    }
    const moduleId = parsed.values.get("module");
    const field = parsed.values.get("field");
    if (typeof moduleId !== "string" || typeof field !== "string") {
      process.stderr.write(`system-model-viewer: trace requires --module <id> and --field <name>\n\n${traceUsage}`);
      return 1;
    }
    const depthText = parsed.values.get("depth");
    const depth = depthText === undefined ? undefined : Number(depthText);
    if (depthText !== undefined && (!Number.isInteger(depth) || depth! < 1)) {
      process.stderr.write(`system-model-viewer: --depth must be an integer greater than or equal to 1\n\n${traceUsage}`);
      return 1;
    }
    try {
      const result = await traceModel({ modelPath: parsed.positionals[0]!, moduleId, field, ...(depth === undefined ? {} : { depth }) });
      process.stdout.write(
        parsed.values.has("json") ? `${JSON.stringify(result, null, 2)}\n` : formatTraceText(result),
      );
      return result.status === "partial" ? 2 : 0;
    } catch (error) {
      if (error instanceof ModelInputError) {
        process.stderr.write(`system-model-viewer: ${error.message}\n`);
        return 1;
      }
      throw error;
    }
  }

  return usageError(`unknown command ${command}`);
}

const invokedPath = process.argv[1] === undefined ? "" : resolve(process.argv[1]);
const selfPath = fileURLToPath(import.meta.url);
if (invokedPath === selfPath) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
