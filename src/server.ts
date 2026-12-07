import { createServer as createHttpServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const staticFiles = new Map<string, readonly [string, string]>([
  ["/", ["public/index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["dist/public/style.css", "text/css; charset=utf-8"]],
  ["/app.js", ["dist/public/app.js", "text/javascript; charset=utf-8"]],
] as const);

export function isUnsafeRawPath(rawUrl: string) {
  const rawPath = rawUrl.split(/[?#]/, 1)[0] ?? "";
  if (!rawPath.startsWith("/") || rawPath.startsWith("//")) return true;
  let decoded = rawPath;
  for (let depth = 0; depth < 8; depth++) {
    if (/%2f|%5c/i.test(decoded)) return true;
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return true;
    }
    if (next === decoded) break;
    decoded = next;
  }
  if (decoded.includes("\\")) return true;
  return decoded.split("/").some((segment) => segment === "." || segment === "..");
}

export function createServer(modelPath: string): Server {
  const configuredModel = resolve(modelPath);
  return createHttpServer(async (request, response) => {
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET" }).end();
      return;
    }
    if (isUnsafeRawPath(request.url ?? "/")) {
      response.writeHead(404).end();
      return;
    }
    let pathname: string;
    try {
      pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      response.writeHead(404).end();
      return;
    }
    if (pathname === "/model") {
      try {
        const contents = await readFile(configuredModel);
        response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(contents);
      } catch {
        response.writeHead(404).end();
      }
      return;
    }
    const asset = staticFiles.get(pathname);
    if (!asset) {
      response.writeHead(404).end();
      return;
    }
    try {
      const contents = await readFile(resolve(asset[0]));
      response.writeHead(200, { "Content-Type": asset[1] }).end(contents);
    } catch {
      response.writeHead(404).end();
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const modelArgument = process.argv.indexOf("--model");
  const modelPath = modelArgument >= 0 ? process.argv[modelArgument + 1] : undefined;
  if (!modelPath) throw new Error("Usage: node dist/src/server.js --model <path>");
  const server = createServer(modelPath);
  server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
    const address = server.address();
    if (address && typeof address !== "string") process.stdout.write(`Listening at http://127.0.0.1:${address.port}\n`);
  });
}
