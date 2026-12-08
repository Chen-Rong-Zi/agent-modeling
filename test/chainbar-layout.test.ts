import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AuthoredModel } from "../src/model.js";
import { createServer } from "../src/server.js";
import { launchCDP } from "./browser-cdp.js";

const root = resolve(new URL("../..", import.meta.url).pathname);
const chainCount = 78;

function chromeExecutable(): string | undefined {
  const candidates = [
    process.env.CHROME_BIN,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return candidates.find(
    (candidate): candidate is string =>
      Boolean(candidate) && existsSync(candidate!),
  );
}

function chainbarModel(): AuthoredModel {
  const chains = Array.from({ length: chainCount }, (_, index) => {
    const number = String(index + 1).padStart(2, "0");
    return {
      id: `chain-${number}`,
      name: `链路 ${number} · 出差申请请求与费用预付审批持久化`,
    };
  });
  return {
    id: "chainbar-78",
    root: {
      id: "system",
      name: "78 链路布局模型",
      children: [
        {
          id: "request",
          name: "出差申请入口",
          ports: [{ id: "order", direction: "out", data: "order" }],
        },
        {
          id: "approval",
          name: "费用预付审批",
          ports: [{ id: "order", direction: "in", data: "order" }],
        },
      ],
    },
    data: [{ id: "order", name: "申请单" }],
    connections: [
      {
        data: "order",
        from: ["request", "order"],
        to: [["approval", "order"]],
        flow: {
          id: "approval-handoff",
          chains: chains.map((chain) => ({ id: chain.id, step: 1 })),
          kind: "internal-transfer",
          direction: "internal",
          producer: "request",
          consumer: "approval",
          payload: "order",
          trigger: "提交出差申请",
        },
      },
    ],
    chains,
  };
}

type CDP = Awaited<ReturnType<typeof launchCDP>>;

const sleep = (ms: number) =>
  new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));

async function evaluate(cdp: CDP, expression: string): Promise<any> {
  return (
    await cdp.call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
  ).result?.result?.value;
}

async function waitFor(
  cdp: CDP,
  expression: string,
  label: string,
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await evaluate(cdp, expression)) return;
    await sleep(100);
  }
  throw new Error(`timeout: ${label}`);
}

async function layout(cdp: CDP) {
  return JSON.parse(
    String(
      await evaluate(
        cdp,
        `JSON.stringify((()=>{
          const rect=(selector)=>{
            const element=document.querySelector(selector);
            if(!element) return null;
            const box=element.getBoundingClientRect();
            return {left:box.left,top:box.top,right:box.right,bottom:box.bottom,width:box.width,height:box.height};
          };
          const guide=document.querySelector('.flow-guide');
          const nodes=[...document.querySelectorAll('.react-flow__node')];
          const visibleModules=nodes.filter((node)=>{
            const box=node.getBoundingClientRect();
            const width=Math.max(0,Math.min(box.right,innerWidth)-Math.max(box.left,0));
            const height=Math.max(0,Math.min(box.bottom,innerHeight)-Math.max(box.top,0));
            return width*height>0.35*Math.max(1,box.width*box.height);
          }).length;
          return {
            viewport:{width:innerWidth,height:innerHeight},
            guide:rect('.flow-guide'),
            guideScroll:guide?{scrollHeight:guide.scrollHeight,clientHeight:guide.clientHeight}:null,
            canvas:rect('.react-flow'),
            canvasPanel:rect('.canvas-panel'),
            chainButtons:document.querySelectorAll('.flow-chains [data-chain-id]').length,
            totalModules:nodes.length,
            visibleModules,
            horizontalOverflow:Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)-innerWidth,
            activeChain:guide?.dataset.activeChain??'',
            stepsOpen:guide?.dataset.stepsOpen??'',
          };
        })())`,
      ),
    ),
  );
}

async function scrollCanvasIntoView(cdp: CDP) {
  await evaluate(
    cdp,
    `document.querySelector('.react-flow-canvas')?.scrollIntoView({block:'center'})`,
  );
  await sleep(250);
  return evaluate(
    cdp,
    `JSON.stringify((()=>{
      const box=document.querySelector('.react-flow-canvas').getBoundingClientRect();
      return {top:box.top,bottom:box.bottom,width:box.width,height:box.height,viewportHeight:innerHeight};
    })())`,
  );
}

test("78-chain bar keeps a usable canvas at desktop and narrow viewports", async () => {
  const temp = await mkdtemp(join(tmpdir(), "system-model-chainbar-"));
  const modelPath = join(temp, "system.json");
  await writeFile(modelPath, JSON.stringify(chainbarModel()));
  const server = createServer(modelPath);
  let cdp: CDP | undefined;
  try {
    await new Promise<void>((resolveListen) =>
      server.listen(0, "127.0.0.1", resolveListen),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/`;

    process.env.CHROME_BIN ??= chromeExecutable();
    cdp = await launchCDP({ width: 1440, height: 900 });
    const errors: string[] = [];
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }: any) =>
      errors.push(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      ),
    );
    cdp.on("Log.entryAdded", ({ entry }: any) => {
      if (entry.level === "error") errors.push(entry.text);
    });
    await cdp.call("Network.enable");
    await cdp.call("Runtime.enable");
    await cdp.call("Log.enable");
    await cdp.call("Page.enable");
    await cdp.call("Page.navigate", { url });
    await waitFor(
      cdp,
      `document.querySelector('#status')?.dataset.state === 'ready'`,
      "model ready",
    );
    await waitFor(
      cdp,
      `document.querySelectorAll('.flow-chains [data-chain-id]').length === ${chainCount}`,
      "78 chain buttons",
    );
    await sleep(500);

    const desktop = await layout(cdp);
    assert.equal(desktop.chainButtons, chainCount);
    assert.ok(
      desktop.canvas.height >= 400,
      `1440x900 canvas height ${desktop.canvas.height} >= 400`,
    );
    assert.ok(
      desktop.guide.height <= 200,
      `1440x900 chain bar height ${desktop.guide.height} <= 200`,
    );
    assert.ok(
      desktop.guideScroll.scrollHeight >
        desktop.guideScroll.clientHeight + 20,
      "1440x900 chain bar scrolls internally",
    );
    assert.equal(desktop.horizontalOverflow, 0, "no horizontal overflow");
    assert.equal(desktop.visibleModules, desktop.totalModules);

    const lastChainVisible = await evaluate(
      cdp,
      `(()=>{
        const guide=document.querySelector('.flow-guide');
        guide.scrollTop=guide.scrollHeight;
        const buttons=document.querySelectorAll('.flow-chains [data-chain-id]');
        const last=buttons[buttons.length-1].getBoundingClientRect();
        const bar=guide.getBoundingClientRect();
        return last.top>=bar.top-1&&last.bottom<=bar.bottom+1;
      })()`,
    );
    assert.equal(lastChainVisible, true, "last chain reachable by scrolling");

    await evaluate(
      cdp,
      `document.querySelectorAll('.flow-chains [data-chain-id]')[${chainCount - 1}].click()`,
    );
    await waitFor(
      cdp,
      `document.querySelector('.flow-guide')?.dataset.activeChain === 'chain-${chainCount}'`,
      "last chain active",
    );
    await sleep(400);
    const active = await layout(cdp);
    assert.equal(active.stepsOpen, "true");
    assert.ok(
      active.guide.height <= 200,
      "expanded chain stays inside the capped bar",
    );
    assert.ok(
      active.canvas.height >= 400,
      `selected chain keeps canvas height ${active.canvas.height} >= 400`,
    );
    await evaluate(cdp, `document.querySelector('#toggle-chain-steps').click()`);
    await sleep(250);
    assert.equal(
      await evaluate(
        cdp,
        `document.querySelector('.flow-guide')?.dataset.stepsOpen`,
      ),
      "false",
    );

    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width: 375,
      height: 667,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await evaluate(cdp, `window.scrollTo(0,0)`);
    await sleep(400);
    const narrow = await layout(cdp);
    assert.ok(
      narrow.canvas.height >= 240,
      `375x667 canvas height ${narrow.canvas.height} >= 240`,
    );
    assert.ok(narrow.canvas.width >= 300, "375x667 canvas width usable");
    assert.ok(
      narrow.guide.height <= 240,
      `375x667 chain bar height ${narrow.guide.height} <= 240`,
    );
    assert.equal(narrow.horizontalOverflow, 0, "375x667 no horizontal overflow");
    await evaluate(cdp, `document.querySelector('#toggle-top-guide').click()`);
    await sleep(400);
    const narrowHidden = await layout(cdp);
    assert.equal(
      await evaluate(
        cdp,
        `document.querySelector('.flow-guide').hidden`,
      ),
      true,
      "375x667 top guide hides",
    );
    assert.ok(
      narrowHidden.canvas.height >=
        narrow.canvas.height + narrow.guide.height - 4,
      `375x667 hidden canvas ${narrowHidden.canvas.height} reclaims ${narrow.guide.height}px guide`,
    );
    await cdp.call("Page.navigate", { url });
    await waitFor(
      cdp,
      `document.querySelector('#status')?.dataset.state === 'ready'`,
      "model ready after hidden reload",
    );
    await sleep(400);
    const narrowReloaded = await layout(cdp);
    assert.equal(
      await evaluate(
        cdp,
        `document.querySelector('.flow-guide').hidden`,
      ),
      true,
      "375x667 hidden state survives reload",
    );
    assert.ok(
      narrowReloaded.canvas.height >=
        narrow.canvas.height + narrow.guide.height - 4,
      `375x667 hidden reload canvas ${narrowReloaded.canvas.height} keeps reclaimed height`,
    );
    await evaluate(
      cdp,
      `sessionStorage.removeItem('system-model-viewer:top-guide:v1')`,
    );
    await cdp.call("Page.navigate", { url: `${url}?top=hidden` });
    await waitFor(
      cdp,
      `document.querySelector('#status')?.dataset.state === 'ready'`,
      "model ready for hidden URL",
    );
    await sleep(400);
    const narrowUrlHidden = await layout(cdp);
    assert.equal(
      await evaluate(
        cdp,
        `document.querySelector('.flow-guide').hidden`,
      ),
      true,
      "375x667 ?top=hidden starts hidden",
    );
    assert.ok(
      narrowUrlHidden.canvas.height >=
        narrow.canvas.height + narrow.guide.height - 4,
      `375x667 ?top=hidden canvas ${narrowUrlHidden.canvas.height} keeps reclaimed height`,
    );
    const scrolled = JSON.parse(String(await scrollCanvasIntoView(cdp)));
    assert.ok(scrolled.top >= 0, "narrow canvas starts inside the viewport");
    assert.ok(
      scrolled.bottom <= scrolled.viewportHeight,
      "narrow canvas is fully reachable after scrolling",
    );
    console.log(
      `CHAINBAR_METRICS=${JSON.stringify({
        desktop,
        active,
        lastChainVisible,
        narrow,
      })}`,
    );

    assert.deepEqual(errors, [], "no console errors or page errors");
  } finally {
    await cdp?.close();
    server.close();
    await rm(temp, { recursive: true, force: true });
  }
});
