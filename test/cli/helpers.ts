import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));
export const cliPath = join(packageRoot, "dist", "cli.js");

export interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export function runProcess(
  command: string,
  args: readonly string[],
  options: { cwd?: string; timeout?: number } = {},
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? packageRoot,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`command timed out: ${command} ${args.join(" ")}`));
    }, options.timeout ?? 30_000);
    child.stdout!.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr!.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export function runCli(
  args: readonly string[],
  options: { cwd?: string; timeout?: number } = {},
): Promise<ProcessResult> {
  return runCliAt(cliPath, args, options);
}

export function runCliAt(
  executable: string,
  args: readonly string[],
  options: { cwd?: string; timeout?: number } = {},
): Promise<ProcessResult> {
  return runProcess(process.execPath, [executable, ...args], options);
}

export interface RunningServe {
  url: string;
  port: number;
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  stop: () => Promise<number | null>;
}

export async function startServe(
  args: readonly string[],
  options: { cwd?: string; executable?: string } = {},
): Promise<RunningServe> {
  const child = spawn(process.execPath, [options.executable ?? cliPath, "serve", ...args], {
    cwd: options.cwd ?? packageRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`serve did not print an address: ${stderr}`));
    }, 15_000);
    child.stdout!.on("data", (chunk) => {
      stdout += String(chunk);
      const match = /Serving .*? at (http:\/\/[^\s]+)/.exec(stdout);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
    child.stderr!.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`serve exited before listening (${code}): ${stderr}`));
    });
  });
  const parsed = new URL(url);
  const port = Number(parsed.port);
  assert.ok(Number.isInteger(port) && port > 0, `expected a real port in ${url}`);
  const stop = () => new Promise<number | null>((resolve, reject) => {
    if (child.exitCode !== null) {
      resolve(child.exitCode);
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`serve did not exit gracefully: ${stderr}`));
    }, 8_000);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    child.kill("SIGINT");
  });
  return {
    url,
    port,
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    stop,
  };
}

export interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export function rawRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      port,
      method,
      path,
      headers,
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks),
      }));
    });
    request.on("error", reject);
    request.end();
  });
}

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function readJson<T = unknown>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

export interface BusinessFixture {
  dir: string;
  modelPath: string;
  root: string;
  cleanup: () => Promise<void>;
}

export async function businessFixture(): Promise<BusinessFixture> {
  const dir = await mkdtemp(join(tmpdir(), "smv-cli-"));
  await cp(join(packageRoot, "examples", "evidence"), join(dir, "evidence"), { recursive: true });
  await cp(join(packageRoot, "examples", "business-model.json"), join(dir, "model.json"));
  return {
    dir,
    modelPath: join(dir, "model.json"),
    root: dir,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

export async function mutateJson(path: string, mutate: (value: any) => void): Promise<void> {
  const value = await readJson<any>(path);
  mutate(value);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function parseIssues(stdout: string): Array<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(stdout);
  assert.ok(Array.isArray(parsed), `expected a JSON array, got: ${stdout.slice(0, 300)}`);
  return parsed as Array<Record<string, unknown>>;
}

export function issueWith(
  issues: readonly Record<string, unknown>[],
  predicate: (issue: Record<string, unknown>) => boolean,
): Record<string, unknown> {
  const found = issues.find(predicate);
  assert.ok(found, `expected an issue matching the predicate; got ${JSON.stringify(issues, null, 2)}`);
  return found;
}
