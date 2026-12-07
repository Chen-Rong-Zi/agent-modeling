import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { validateBusinessModel } from "../src/project/business-model.js";
import { serializeAuthoredModel } from "../src/project/convert.js";
import { createReadOnlyServer } from "../src/cli/serve.js";
import { stopBrowser } from "./browser-cleanup.js";

const root = resolve(new URL("../..", import.meta.url).pathname);

type CDP = {
  call(method: string, params?: Record<string, unknown>): Promise<any>;
  on(method: string, listener: (params: any) => void): void;
  close(): void;
};

function connectCDP(url: string): Promise<CDP> {
  return new Promise((resolveConnection, reject) => {
    const ws = new WebSocket(url);
    const pending = new Map<number, (value: any) => void>();
    const listeners = new Map<string, ((params: any) => void)[]>();
    let id = 0;
    ws.addEventListener("open", () =>
      resolveConnection({
        call(method, params = {}) {
          const callId = ++id;
          return new Promise((done) => {
            pending.set(callId, done);
            ws.send(JSON.stringify({ id: callId, method, params }));
          });
        },
        on(method, listener) {
          listeners.set(method, [...(listeners.get(method) ?? []), listener]);
        },
        close: () => ws.close(),
      }),
    );
    ws.addEventListener("error", () =>
      reject(new Error("Chrome DevTools connection failed")),
    );
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) pending.get(message.id)?.(message);
      if (message.id) pending.delete(message.id);
      for (const listener of listeners.get(message.method) ?? []) {
        listener(message.params);
      }
    });
  });
}

async function main() {
  const temp = await mkdtemp(join(tmpdir(), "system-model-query-browser-"));
  const evidence =
    process.env.QUERY_EVIDENCE_DIR ??
    (await mkdtemp(join(tmpdir(), "query-browser-evidence-")));
  let browser: ReturnType<typeof spawn> | undefined;
  let server: ReturnType<typeof createReadOnlyServer> | undefined;
  let cdp: CDP | undefined;
  try {
    const business = JSON.parse(
      await readFile(join(root, "examples/business-model.json"), "utf8"),
    );
    const validation = await validateBusinessModel(business, {
      checkEvidence: false,
    });
    assert.ok(validation.authored, JSON.stringify(validation.errors));
    const modelBytes = Buffer.from(
      serializeAuthoredModel(validation.authored),
      "utf8",
    );
    const rawSystem = await readFile(join(root, "examples/system.json"), "utf8");

    server = createReadOnlyServer(modelBytes, root);
    await new Promise<void>((resolveListen) =>
      server!.listen(0, "127.0.0.1", resolveListen),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const profile = join(temp, "chrome");
    browser = spawn(
      "google-chrome",
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--no-first-run",
        "--no-default-browser-check",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      { stdio: "ignore", detached: true },
    );
    let debuggingPort = "";
    for (let i = 0; i < 100; i++) {
      try {
        debuggingPort = (
          await readFile(join(profile, "DevToolsActivePort"), "utf8")
        ).split("\n")[0]!;
        break;
      } catch {
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
    }
    assert.ok(debuggingPort, "Chrome did not open its DevTools port");
    const targetResponse = await fetch(
      `http://127.0.0.1:${debuggingPort}/json/new?about:blank`,
      { method: "PUT" },
    );
    assert.equal(targetResponse.status, 200);
    const target = (await targetResponse.json()) as {
      webSocketDebuggerUrl: string;
    };
    cdp = await connectCDP(target.webSocketDebuggerUrl);

    const errors: string[] = [];
    const methods = new Map<string, number>();
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }: any) =>
      errors.push(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      ),
    );
    cdp.on("Log.entryAdded", ({ entry }: any) => {
      if (entry.level === "error") errors.push(entry.text);
    });
    cdp.on(
      "Network.requestWillBeSent",
      ({ request }: { request: { method: string; url: string } }) => {
        methods.set(request.method, (methods.get(request.method) ?? 0) + 1);
      },
    );
    await cdp.call("Network.enable");
    await cdp.call("Runtime.enable");
    await cdp.call("Log.enable");
    await cdp.call("Page.enable");
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await mkdir(evidence, { recursive: true });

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
    const wait = async (expression: string) => {
      for (let i = 0; i < 150; i++) {
        if (await evaluate(expression)) return true;
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
      }
      throw new Error(`Timed out waiting for ${expression}`);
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
      const point = await evaluate(
        `(() => {const n=document.querySelector(${JSON.stringify(selector)}); if(!n) throw new Error('Missing click target: ${selector}'); n.scrollIntoView({block:'nearest'}); const r=n.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()`,
      );
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mousePressed",
        button: "left",
        clickCount: 1,
        x: point.x,
        y: point.y,
      });
      await cdp!.call("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        button: "left",
        clickCount: 1,
        x: point.x,
        y: point.y,
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    };
    const setInput = async (selector: string, value: string) => {
      await evaluate(`(() => {
        const input=document.querySelector(${JSON.stringify(selector)});
        if(!input) throw new Error('Missing input: ${selector}');
        const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
        setter.call(input,${JSON.stringify(value)});
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.dispatchEvent(new Event('change',{bubbles:true}));
        return true;
      })()`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 120));
    };
    const chooseModelFile = async (name: string, text: string) => {
      await evaluate(`(() => {
        const input=document.querySelector('#model-file');
        if(!input) throw new Error('Missing model file input');
        const transfer=new DataTransfer();
        transfer.items.add(new File([${JSON.stringify(text)}],${JSON.stringify(name)},{type:'application/json'}));
        input.files=transfer.files;
        input.dispatchEvent(new Event('change',{bubbles:true}));
        return true;
      })()`);
    };
    const highlighted = () =>
      evaluate(`(()=>{
        const edges=[...document.querySelectorAll('.react-flow__edge.flow-edge-highlighted')];
        const modules=[...document.querySelectorAll('.module-node.query-highlighted')];
        return {edges:edges.length,modules:modules.length,moduleIds:modules.map(n=>n.dataset.id)};
      })()`);
    const panelLayout = () =>
      evaluate(`(()=>{
        const panel=document.querySelector('#query-panel')?.getBoundingClientRect();
        const canvas=document.querySelector('.canvas-panel')?.getBoundingClientRect();
        const caption=document.querySelector('.canvas-panel figcaption')?.getBoundingClientRect();
        const scroll=document.scrollingElement;
        const overlaps=(a,b)=>a&&b&&!(a.right<=b.left||a.left>=b.right||a.bottom<=b.top||a.top>=b.bottom);
        return {
          panel:panel?.toJSON(),canvas:canvas?.toJSON(),caption:caption?.toJSON(),
          panelCanvasOverlap:overlaps(panel,canvas),
          panelCaptionOverlap:overlaps(panel,caption),
          docW:scroll.scrollWidth,innerW:innerWidth,docH:scroll.scrollHeight,innerH:innerHeight,
        };
      })()`);

    await cdp.call("Page.navigate", { url: baseUrl });
    await wait(`document.querySelector('#status')?.dataset.state === 'ready'`);
    await click("#query-toggle");
    await wait(`!!document.querySelector('#query-panel')`);
    await setInput("#query-model-input", "ordercommand");
    await wait(`document.querySelectorAll('.query-flow-result').length > 0`);
    const modelFlowCount = await evaluate(
      `document.querySelectorAll('.query-flow-result').length`,
    );
    assert.ok(modelFlowCount >= 1, "business model data name finds a flow");
    await click(".query-flow-result");
    await wait(
      `document.querySelectorAll('.react-flow__edge.flow-edge-highlighted').length > 0`,
    );
    const desktopFlowHighlight = await highlighted();
    assert.ok(desktopFlowHighlight.edges > 0, "flow query highlights its edge");
    assert.ok(desktopFlowHighlight.modules > 0, "flow query highlights endpoint modules");
    await screenshot("query-desktop-model-to-flow");

    await click("#query-mode-flow");
    await setInput("#query-flow-input", "F-C-DF-ORDER-CREATE");
    await wait(`document.querySelectorAll('#query-module-list .query-module-result').length >= 2`);
    const moduleSteps = await evaluate(
      `[...document.querySelectorAll('#query-module-list .query-module-result')].map(n=>({id:n.dataset.moduleId,text:n.textContent}))`,
    );
    assert.deepEqual(
      moduleSteps.map((step: { id: string }) => step.id),
      [
        "system:ordercontroller-7b33a699",
        "system:orderservice-pay-43318f39",
      ],
    );
    await click(
      '#query-module-list li:last-child .query-module-result',
    );
    await wait(
      `!!document.querySelector('.module-node.query-highlighted[data-id="system:orderservice-pay-43318f39"]')`,
    );
    const desktopModuleHighlight = await highlighted();
    assert.ok(desktopModuleHighlight.edges > 0, "module query highlights related links");
    await screenshot("query-desktop-flow-to-module");

    await click("#query-mode-model");
    await setInput("#query-model-input", "customers");
    await wait(`!!document.querySelector('#query-empty')`);
    const crossMessage = String(
      await evaluate(`document.querySelector('#query-empty').textContent`),
    );
    assert.match(crossMessage, /crossApplication/);
    assert.equal(
      await evaluate(`document.querySelectorAll('.query-flow-result').length`),
      0,
      "crossApplication without dataFlow does not invent a flow",
    );
    await screenshot("query-desktop-unconnected-cross");

    await chooseModelFile("system.json", rawSystem);
    await wait(
      `document.querySelector('#status')?.dataset.modelSource === 'local' && document.querySelector('#status')?.dataset.modelId === 'order-payment-example' && document.querySelector('#status')?.dataset.state === 'ready'`,
    );
    await setInput("#query-model-input", "command");
    await wait(`document.querySelectorAll('.query-flow-result').length > 0`);
    await click(".query-flow-result");
    await wait(
      `document.querySelectorAll('.react-flow__edge.flow-edge-highlighted').length > 0`,
    );
    const rawHighlight = await highlighted();
    assert.ok(rawHighlight.edges > 0 && rawHighlight.modules > 0);
    await click("#query-mode-flow");
    await setInput("#query-flow-input", "F-command");
    await wait(`document.querySelectorAll('#query-module-list .query-module-result').length === 2`);
    const rawSteps = await evaluate(
      `[...document.querySelectorAll('#query-module-list .query-step-name')].map(n=>n.textContent)`,
    );
    assert.deepEqual(rawSteps, ["OrderController", "OrderService"]);
    await screenshot("query-desktop-raw-system");

    const desktopLayout = await panelLayout();
    assert.equal(desktopLayout.panelCanvasOverlap, false);
    assert.equal(desktopLayout.panelCaptionOverlap, false);

    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 375,
      height: 667,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    await setInput("#query-flow-input", "record");
    await wait(`document.querySelectorAll('#query-module-list .query-module-result').length === 2`);
    await click("#query-module-list li:last-child .query-module-result");
    await wait(`document.querySelectorAll('.module-node.query-highlighted').length === 1`);
    const narrowHighlight = await highlighted();
    assert.ok(narrowHighlight.edges > 0 && narrowHighlight.modules === 1);
    const narrowLayout = await panelLayout();
    assert.ok(narrowLayout.docW <= narrowLayout.innerW + 1, "narrow query has no horizontal overflow");
    assert.equal(narrowLayout.panelCanvasOverlap, false, "narrow results do not cover the canvas");
    assert.equal(narrowLayout.panelCaptionOverlap, false, "narrow results do not cover the chain bar");
    assert.ok(narrowLayout.panel.left >= 0 && narrowLayout.panel.right <= 375);
    await screenshot("query-narrow-375x667");

    assert.deepEqual(
      [...methods.entries()].filter(([method]) => method !== "GET"),
      [],
      "query verification issues no write requests",
    );
    assert.deepEqual(errors, [], "no console errors or page exceptions");

    const summary = {
      viewport: "1440x900 + 375x667",
      businessProjection: {
        modelFlows: modelFlowCount,
        steps: moduleSteps,
        flowHighlight: desktopFlowHighlight,
        moduleHighlight: desktopModuleHighlight,
        unconnectedCrossMessage: crossMessage,
      },
      rawSystem: { flowHighlight: rawHighlight, steps: rawSteps },
      narrow: { highlight: narrowHighlight, layout: narrowLayout },
      desktopLayout,
      requests: Object.fromEntries(methods),
      errors,
    };
    await writeFile(
      join(evidence, "query-browser-summary.json"),
      JSON.stringify(summary, null, 2),
    );
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    if (cdp) cdp.close();
    if (browser) await stopBrowser(browser, true);
    if (server) await new Promise<void>((done) => server!.close(() => done()));
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
