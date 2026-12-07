import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { parseModel } from "../dist/src/model.js";

const read = (path) => readFile(path, "utf8");
const checks = [];
const check = (name, pass, detail) => checks.push({ name, pass, detail });
const containsAll = (name, text, markers) => {
  const missing = markers.filter((marker) => !text.includes(marker));
  check(name, missing.length === 0, missing.length === 0 ? "all markers present" : `missing: ${missing.join(", ")}`);
};

const [app, index, style, react, nginx, modelText] = await Promise.all([
  read("runtime/app.js"),
  read("runtime/index.html"),
  read("runtime/style.css"),
  read("runtime/react.css"),
  read("runtime/nginx.conf"),
  read("runtime/model/system.json"),
]);

containsAll("index.html wires the viewer bundle", index, [
  'href="/style.css"',
  'src="/app.js"',
  'type="module"',
]);
containsAll("app.js keeps upload and persistence", app, [
  'id: "upload-model"',
  'id: "model-file"',
  "readModelFile",
  "system-model-viewer:view",
  "system-model-viewer:reactflow-viewport",
  "system-model-viewer:node-offsets:v1",
]);
containsAll("app.js keeps expansion, drag and label performance", app, [
  "onNodeDragStart",
  "onNodeDragStop",
  "__viewerPerf",
  "dragFlushes",
  "layoutEdgeLabels",
  "expand-all",
]);
containsAll("app.js keeps the chain bar", app, [
  "flow-guide",
  "flow-chains",
  "flow-chain-steps",
  "toggle-chain-steps",
]);
containsAll("app.js keeps the query surface", app, [
  "query-panel",
  "query-toggle",
  "query-flow-result",
  "query-highlighted",
  "flow-edge-highlighted",
]);
containsAll("style.css keeps the chain bar layout", style, [
  ".flow-guide",
  ".flow-chain-steps",
  "--xy-edge-stroke-default",
]);
containsAll("style.css keeps the query layout", style, [
  ".query-panel",
  ".query-flow-controls",
  ".query-module-list",
]);
containsAll("react.css keeps highlighted modules and boundary handles", react, [
  ".module-node.query-highlighted",
  ".flow-edge.flow-edge-highlighted",
  ".react-flow__handle.boundary-handle",
]);
containsAll("nginx.conf keeps the read-only runtime boundary", nginx, [
  "if ($request_method != GET)",
  "location = /model",
  'Cache-Control "no-store"',
  "location / { return 404; }",
]);

const parsed = parseModel(modelText);
const countModules = (module) =>
  1 + (module.children ?? []).reduce((total, child) => total + countModules(child), 0);
const countData = (items) =>
  items.reduce(
    (total, item) => total + 1 + countData(item.components ?? []),
    0,
  );
const stats = parsed.ok
  ? {
      modules: countModules(parsed.model.root),
      data: countData(parsed.model.data),
      connections: parsed.model.connections.length,
      chains: (parsed.model.chains ?? []).length,
      connectedChains: [...parsed.index.flowChains.values()].filter(
        (chain) => chain.connected,
      ).length,
    }
  : undefined;
check("model/system.json parses under the merged schema", parsed.ok, parsed.ok ? "ok" : JSON.stringify(parsed.issues));
check(
  "model/system.json keeps the rf20 model scale",
  stats?.modules === 74 &&
    stats.data === 65 &&
    stats.connections === 85 &&
    stats.connectedChains === 78,
  JSON.stringify(stats),
);

const files = [
  "runtime/app.js",
  "runtime/index.html",
  "runtime/style.css",
  "runtime/react.css",
  "runtime/model/system.json",
  "runtime/nginx.conf",
];
const hashes = {};
for (const path of files) {
  hashes[path] = createHash("sha256").update(await readFile(path)).digest("hex");
}

const failed = checks.filter((item) => !item.pass);
const summary = {
  generatedAt: new Date().toISOString(),
  checks,
  stats,
  hashes,
};
await mkdir("evidence/integration-20261207", { recursive: true });
await writeFile(
  "evidence/integration-20261207/runtime-verification.json",
  `${JSON.stringify(summary, null, 2)}\n`,
);
process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
if (failed.length > 0) process.exitCode = 1;
