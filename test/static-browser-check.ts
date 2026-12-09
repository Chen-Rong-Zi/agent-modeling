import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { launchCDP } from "./browser-cdp.js";
import { runProcess } from "./cli/helpers.js";

const root = resolve(new URL("../..", import.meta.url).pathname);
const out = join(root, "evidence", "static-site");
const evidence = join(root, "evidence", "static");
const prefix = "/agent-modeling/";

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

interface RequestRecord {
  at: number;
  method: string;
  path: string;
  status: number;
  source: "browser" | "server";
}

async function startStaticServer(directory: string) {
  const requests: RequestRecord[] = [];
  const server: Server = createHttpServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      response.writeHead(400).end();
      requests.push({
        at: Date.now(),
        method: request.method ?? "GET",
        path: url.pathname,
        status: 400,
        source: "server",
      });
      return;
    }
    if (!pathname.startsWith(prefix)) {
      requests.push({
        at: Date.now(),
        method: request.method ?? "GET",
        path: pathname,
        status: 404,
        source: "server",
      });
      response.writeHead(404, { "Content-Type": "text/plain" }).end("Not Found\n");
      return;
    }
    const relative = pathname.slice(prefix.length) || "index.html";
    if (relative.includes("..")) {
      requests.push({
        at: Date.now(),
        method: request.method ?? "GET",
        path: pathname,
        status: 404,
        source: "server",
      });
      response.writeHead(404).end();
      return;
    }
    const file = join(directory, relative);
    try {
      const contents = await readFile(file);
      const extension = file.slice(file.lastIndexOf("."));
      requests.push({
        at: Date.now(),
        method: request.method ?? "GET",
        path: pathname,
        status: 200,
        source: "server",
      });
      response.writeHead(200, {
        "Content-Type": contentTypes[extension] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      }).end(contents);
    } catch {
      requests.push({
        at: Date.now(),
        method: request.method ?? "GET",
        path: pathname,
        status: 404,
        source: "server",
      });
      response.writeHead(404, { "Content-Type": "text/plain" }).end("Not Found\n");
    }
  });
  await new Promise<void>((resolveListen) =>
    server.listen(0, "127.0.0.1", resolveListen),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, requests, port: address.port };
}

async function main() {
  const build = await runProcess(
    process.execPath,
    [
      join(root, "bin", "system-model-viewer.js"),
      "build",
      join(root, "site", "model.json"),
      "--out",
      out,
      "--title",
      "系统模型静态查看器",
    ],
    { timeout: 60_000 },
  );
  assert.equal(build.code, 0, build.stderr + build.stdout);
  await mkdir(evidence, { recursive: true });
  await writeFile(join(evidence, "build.log"), build.stdout + build.stderr);

  const staticServer = await startStaticServer(out);
  const baseUrl = `http://127.0.0.1:${staticServer.port}${prefix}`;
  let cdp: Awaited<ReturnType<typeof launchCDP>> | undefined;
  const browserRequests: RequestRecord[] = [];
  const errors: { phase: string; text: string }[] = [];
  let phase = "boot";

  const summary: {
    url: string;
    output: string;
    chromium: string | null;
    phases: Record<string, unknown>;
    requests: RequestRecord[];
    errors: { phase: string; text: string }[];
  } = {
    url: baseUrl,
    output: "evidence/static-site",
    chromium: null,
    phases: {},
    requests: [],
    errors,
  };

  try {
    if (!process.env.CHROME_BIN && existsSync("/usr/bin/google-chrome")) {
      process.env.CHROME_BIN = "/usr/bin/google-chrome";
    }
    cdp = await launchCDP({ width: 1440, height: 900 });
    summary.chromium = (await cdp.call("Browser.getVersion")).result.product;
    cdp.on(
      "Network.requestWillBeSent",
      ({ request }: { request: { method: string; url: string } }) => {
        try {
          const url = new URL(request.url);
          browserRequests.push({
            at: Date.now(),
            method: request.method,
            path: url.pathname,
            status: 0,
            source: "browser",
          });
        } catch {
          browserRequests.push({
            at: Date.now(),
            method: request.method,
            path: request.url,
            status: 0,
            source: "browser",
          });
        }
      },
    );
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }: any) =>
      errors.push({
        phase,
        text: exceptionDetails.exception?.description ?? exceptionDetails.text,
      }),
    );
    cdp.on("Log.entryAdded", ({ entry }: any) => {
      if (entry.level === "error") errors.push({ phase, text: entry.text });
    });
    await cdp.call("Network.enable");
    await cdp.call("Runtime.enable");
    await cdp.call("Log.enable");
    await cdp.call("Page.enable");

    const evaluate = async (expression: string) => {
      const result = await cdp!.call("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        timeout: 15000,
      });
      if (result.error) throw new Error(result.error.message);
      if (result.result?.exceptionDetails) {
        throw new Error(JSON.stringify(result.result.exceptionDetails));
      }
      return result.result?.result?.value;
    };
    const wait = async (expression: string, label: string) => {
      for (let attempt = 0; attempt < 300; attempt++) {
        if (await evaluate(expression)) return;
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      throw new Error(`timeout: ${label}`);
    };
    const screenshot = async (name: string) => {
      const result = await cdp!.call("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      const png = Buffer.from(result.result.data, "base64");
      await writeFile(join(evidence, `${name}.png`), png);
    };
    const click = async (selector: string) => {
      const found = await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return false;
        element.click();
        return true;
      })()`);
      assert.equal(found, true, `missing click target ${selector}`);
    };
    const setInput = async (selector: string, value: string) => {
      const changed = await evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return false;
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set;
        setter.call(element, ${JSON.stringify(value)});
        element.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`);
      assert.equal(changed, true, `missing input ${selector}`);
    };
    const ready = `document.querySelector('#status')?.dataset.modelSource === 'static'
      && document.querySelector('#status')?.dataset.state === 'ready'
      && document.querySelectorAll('.react-flow__node').length > 0`;

    phase = "desktop";
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.call("Page.navigate", { url: baseUrl });
    await wait(ready, "desktop static viewer");
    await screenshot("desktop-overview");

    const desktop = await evaluate(`(() => ({
      source: document.querySelector('#status')?.dataset.modelSource,
      modelId: document.querySelector('#status')?.dataset.modelId,
      nodes: document.querySelectorAll('.react-flow__node').length,
      edges: document.querySelectorAll('.react-flow__edge').length,
      embedded: window.__EMBEDDED_MODEL_META__,
      docW: document.scrollingElement.scrollWidth,
      innerW: innerWidth,
    }))()`);
    assert.equal(desktop.source, "static");
    assert.equal(desktop.modelId, "system-model-viewer");
    assert.ok(desktop.nodes > 5);
    assert.ok(desktop.edges > 5);
    assert.equal(desktop.embedded.file, "model.json");
    assert.match(String(desktop.embedded.sha256), /^[a-f0-9]{64}$/);
    summary.phases.desktop = desktop;

    phase = "query";
    await click("#query-toggle");
    await wait(`!!document.querySelector('#query-panel')`, "query panel");
    await click("#query-mode-flow");
    await wait(
      `document.querySelectorAll('#query-module-list .query-module-result').length >= 2`,
      "flow to module results",
    );
    const queryFlow = await evaluate(
      `document.querySelector('#query-flow-select')?.value`,
    );
    assert.ok(queryFlow);
    await click("#query-module-list li:last-child .query-module-result");
    await wait(
      `document.querySelectorAll('.module-node.query-highlighted').length >= 1`,
      "module highlight",
    );
    const moduleHighlight = await evaluate(`(() => ({
      modules: [...document.querySelectorAll('.module-node.query-highlighted')].map((node) => node.dataset.id),
      edges: document.querySelectorAll('.react-flow__edge.flow-edge-highlighted').length,
    }))()`);
    assert.ok(moduleHighlight.modules.length >= 1);
    assert.ok(moduleHighlight.edges >= 1, "module highlight keeps related flow links");
    await screenshot("query-module-highlight");

    await click("#query-mode-model");
    await setInput("#query-model-input", "DF-QUERY-CATALOG");
    await wait(
      `document.querySelectorAll('.query-flow-result').length > 0`,
      "model to flow results",
    );
    await click(".query-flow-result");
    await wait(
      `document.querySelectorAll('.react-flow__edge.flow-edge-highlighted').length > 0`,
      "flow edge highlight",
    );
    const flowQuery = await evaluate(`(() => ({
      results: document.querySelectorAll('.query-flow-result').length,
      modules: document.querySelectorAll('.module-node.query-highlighted').length,
      edges: document.querySelectorAll('.react-flow__edge.flow-edge-highlighted').length,
    }))()`);
    assert.ok(flowQuery.modules >= 1);
    await screenshot("query-flow-highlight");
    summary.phases.query = { queryFlow, moduleHighlight, flowQuery };

    phase = "top-hidden";
    await cdp.call("Page.navigate", { url: `${baseUrl}?top=hidden` });
    await wait(ready, "top hidden viewer");
    const hiddenState = await evaluate(`(() => ({
      hidden: document.querySelector('#flow-guide')?.hidden,
      data: document.querySelector('.app-shell')?.dataset.topGuide,
      text: document.querySelector('#toggle-top-guide')?.textContent,
    }))()`);
    assert.equal(hiddenState.hidden, true);
    assert.equal(hiddenState.data, "hidden");
    assert.match(String(hiddenState.text), /显示顶部/);
    await screenshot("top-hidden");
    await click("#toggle-top-guide");
    await wait(
      `document.querySelector('.app-shell')?.dataset.topGuide === 'shown'`,
      "top guide shown",
    );
    await screenshot("top-shown");
    await click("#toggle-top-guide");
    await wait(
      `document.querySelector('.app-shell')?.dataset.topGuide === 'hidden'`,
      "top guide hidden again",
    );
    summary.phases.topHidden = hiddenState;

    phase = "expand-drag";
    await cdp.call("Page.navigate", { url: baseUrl });
    await wait(ready, "expand drag viewer");
    await click("#expand-all");
    await wait(
      `document.querySelector('#expand-all')?.getAttribute('aria-busy') === 'false'`,
      "expand all",
    );
    await new Promise((resolveWait) => setTimeout(resolveWait, 800));
    const target = await evaluate(`(() => {
      const toolbar = document.querySelector('.toolbar')?.getBoundingClientRect();
      const canvas = document.querySelector('.canvas-panel')?.getBoundingClientRect();
      if (!toolbar || !canvas) return null;
      for (const node of document.querySelectorAll('.react-flow__node')) {
        const box = node.getBoundingClientRect();
        if (
          box.width > 20 && box.height > 20 &&
          box.left > canvas.left + 10 && box.right < canvas.right - 10 &&
          box.top > toolbar.bottom + 12 && box.bottom < canvas.bottom - 10
        ) {
          return {
            id: node.dataset.id,
            x: box.left + box.width / 2,
            y: box.top + box.height / 2,
            before: { x: box.x, y: box.y },
          };
        }
      }
      return null;
    })()`);
    assert.ok(target, "found a visible node to drag");
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: target.x,
      y: target.y,
      button: "left",
      clickCount: 1,
    });
    for (let step = 1; step <= 10; step++) {
      await cdp.call("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: target.x + step * 9,
        y: target.y + step * 6,
        button: "left",
        buttons: 1,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    await cdp.call("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: target.x + 90,
      y: target.y + 60,
      button: "left",
      clickCount: 1,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 800));
    const dragged = await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(`.react-flow__node[data-id="${target.id}"]`)});
      const box = node?.getBoundingClientRect();
      const offsets = JSON.parse(sessionStorage.getItem('system-model-viewer:node-offsets:v1') ?? '{}');
      const view = JSON.parse(sessionStorage.getItem('system-model-viewer:view') ?? '{}');
      return {
        box: box ? { x: box.x, y: box.y } : null,
        offset: offsets[${JSON.stringify(target.id)}] ?? null,
        expanded: Array.isArray(view.expandedModules) ? view.expandedModules.length : 0,
      };
    })()`);
    assert.ok(dragged.box, "dragged node is still mounted");
    assert.ok(dragged.offset, "drag offset is persisted");
    assert.ok(
      Math.abs(dragged.offset.x) > 10 || Math.abs(dragged.offset.y) > 10,
      `drag offset should move the node: ${JSON.stringify(dragged)}`,
    );
    assert.ok(dragged.expanded > 0, "expanded state is persisted");
    await screenshot("expanded-drag");

    phase = "reload";
    await cdp.call("Page.navigate", { url: baseUrl });
    await wait(ready, "reloaded viewer");
    await new Promise((resolveWait) => setTimeout(resolveWait, 900));
    const restored = await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(`.react-flow__node[data-id="${target.id}"]`)});
      const box = node?.getBoundingClientRect();
      const offsets = JSON.parse(sessionStorage.getItem('system-model-viewer:node-offsets:v1') ?? '{}');
      const view = JSON.parse(sessionStorage.getItem('system-model-viewer:view') ?? '{}');
      return {
        box: box ? { x: box.x, y: box.y } : null,
        offset: offsets[${JSON.stringify(target.id)}] ?? null,
        expanded: Array.isArray(view.expandedModules) ? view.expandedModules.length : 0,
      };
    })()`);
    assert.ok(restored.box);
    assert.ok(restored.offset);
    assert.ok(restored.expanded > 0);
    assert.ok(
      Math.abs(restored.box.x - dragged.box.x) <= 12 &&
        Math.abs(restored.box.y - dragged.box.y) <= 12,
      `reload should restore the dragged position: ${JSON.stringify({ dragged, restored })}`,
    );
    await screenshot("reload-persisted");
    summary.phases.drag = { target, dragged, restored };

    phase = "mobile";
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 375,
      height: 667,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.call("Page.navigate", { url: baseUrl });
    await wait(ready, "mobile viewer");
    await new Promise((resolveWait) => setTimeout(resolveWait, 900));
    const mobile = await evaluate(`(() => {
      const toolbar = document.querySelector('.toolbar')?.getBoundingClientRect();
      const nodes = [...document.querySelectorAll('.react-flow__node')]
        .map((node) => ({ id: node.dataset.id, box: node.getBoundingClientRect().toJSON() }))
        .filter((item) => item.box.width > 0 && item.box.height > 0);
      const overlaps = (a, b) =>
        a && b && !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      return {
        docW: document.scrollingElement.scrollWidth,
        innerW: innerWidth,
        docH: document.scrollingElement.scrollHeight,
        innerH: innerHeight,
        toolbar: toolbar?.toJSON(),
        covered: nodes.filter((item) => overlaps(item.box, toolbar)).map((item) => item.id),
        visible: nodes.length,
      };
    })()`);
    assert.ok(mobile.docW <= mobile.innerW + 1, `mobile horizontal overflow: ${mobile.docW}/${mobile.innerW}`);
    assert.ok(mobile.visible > 0, "mobile canvas renders nodes");
    assert.deepEqual(mobile.covered, [], "toolbar must not cover rendered nodes");
    await screenshot("mobile-375x667");
    summary.phases.mobile = mobile;

    phase = "file";
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.call("Page.navigate", { url: `file://${join(out, "index.html")}` });
    await wait(ready, "file protocol viewer");
    await screenshot("file-smoke");
    const fileSmoke = await evaluate(`(() => ({
      source: document.querySelector('#status')?.dataset.modelSource,
      nodes: document.querySelectorAll('.react-flow__node').length,
      modelId: document.querySelector('#status')?.dataset.modelId,
      href: location.href,
    }))()`);
    assert.equal(fileSmoke.source, "static");
    assert.equal(fileSmoke.modelId, "system-model-viewer");
    assert.ok(fileSmoke.nodes > 5);
    summary.phases.file = fileSmoke;

    const allRequests = [...browserRequests, ...staticServer.requests];
    const modelRequests = allRequests.filter((item) => item.path.endsWith("/model"));
    assert.deepEqual(modelRequests, [], "static viewer must not request /model");
    assert.equal(staticServer.requests.every((item) => item.status === 200), true);
    const assetPaths = new Set(
      staticServer.requests.map((item) => item.path.slice(prefix.length) || "index.html"),
    );
    assert.deepEqual(
      [...assetPaths].sort(),
      ["app.js", "index.html", "model-embedded.js", "style.css"],
    );
    assert.equal(
      browserRequests.filter((item) => item.path.startsWith(prefix)).every((item) =>
        item.path.startsWith(prefix)
      ),
      true,
    );
    assert.deepEqual(
      errors,
      [],
      `console/page errors:\n${errors.map((item) => `${item.phase}: ${item.text}`).join("\n")}`,
    );
    summary.requests = allRequests;
    summary.errors = errors;
    await writeFile(join(evidence, "requests.json"), JSON.stringify(allRequests, null, 2));
    await writeFile(join(evidence, "browser.json"), JSON.stringify(summary, null, 2));
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    await cdp?.close();
    await new Promise<void>((resolveClose) => staticServer.server.close(() => resolveClose()));
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
