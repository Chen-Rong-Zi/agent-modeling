import { chromium, type Browser, type Page } from "playwright-core";

export type CDP = {
  call(method: string, params?: Record<string, unknown>): Promise<any>;
  on(method: string, listener: (params: any) => void): void;
  close(): Promise<void>;
};

export async function launchCDP(options: {
  width: number;
  height: number;
}): Promise<CDP> {
  const executablePath = process.env.CHROME_BIN;
  const browser: Browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page: Page = await browser.newPage({
    viewport: { width: options.width, height: options.height },
    deviceScaleFactor: 1,
  });
  const session = await page.context().newCDPSession(page);
  const listeners = new Map<string, ((params: any) => void)[]>();
  const emit = (method: string, params: any) => {
    for (const listener of listeners.get(method) ?? []) listener(params);
  };
  session.on("Tracing.dataCollected", (params) =>
    emit("Tracing.dataCollected", params),
  );
  session.on("Tracing.tracingComplete", (params) =>
    emit("Tracing.tracingComplete", params),
  );
  page.on("request", (request) =>
    emit("Network.requestWillBeSent", {
      request: { method: request.method(), url: request.url() },
    }),
  );
  page.on("pageerror", (error) =>
    emit("Runtime.exceptionThrown", {
      exceptionDetails: {
        text: error.message,
        exception: { description: error.stack ?? error.message },
      },
    }),
  );
  page.on("console", (message) => {
    if (message.type() === "error") {
      emit("Log.entryAdded", {
        entry: { level: "error", text: message.text() },
      });
    }
  });

  return {
    async call(method, params = {}) {
      switch (method) {
        case "Network.enable":
        case "Runtime.enable":
        case "Log.enable":
        case "Page.enable":
          return { result: {} };
        case "Browser.getVersion":
          return { result: { product: `Chromium ${browser.version()}` } };
        case "Emulation.setDeviceMetricsOverride":
          await page.setViewportSize({
            width: Number(params.width),
            height: Number(params.height),
          });
          return { result: {} };
        case "Page.navigate":
          await page.goto(String(params.url), {
            waitUntil: "load",
            timeout: 20000,
          });
          return { result: {} };
        case "Runtime.evaluate":
          return {
            result: {
              result: {
                value: await page.evaluate(String(params.expression)),
              },
            },
          };
        case "Page.captureScreenshot": {
          const png = await page.screenshot({
            animations: "disabled",
            caret: "hide",
          });
          return { result: { data: png.toString("base64") } };
        }
        case "Tracing.start": {
          await session.send("Tracing.start", params);
          return { result: {} };
        }
        case "Tracing.end": {
          await session.send("Tracing.end");
          return { result: {} };
        }
        case "Input.dispatchMouseEvent": {
          const x = Number(params.x);
          const y = Number(params.y);
          if (params.type === "mousePressed") {
            await page.mouse.move(x, y);
            await page.mouse.down();
          } else if (params.type === "mouseMoved") {
            await page.mouse.move(x, y);
          } else if (params.type === "mouseReleased") {
            await page.mouse.up();
          } else if (params.type === "mouseWheel") {
            await page.mouse.move(x, y);
            const modifiers = Number(params.modifiers ?? 0);
            const keys = [
              modifiers & 1 ? "Alt" : undefined,
              modifiers & 2 ? "Control" : undefined,
              modifiers & 4 ? "Meta" : undefined,
              modifiers & 8 ? "Shift" : undefined,
            ].filter((key): key is string => key !== undefined);
            for (const key of keys) await page.keyboard.down(key);
            try {
              await page.mouse.wheel(
                Number(params.deltaX ?? 0),
                Number(params.deltaY ?? 0),
              );
            } finally {
              for (const key of [...keys].reverse()) {
                await page.keyboard.up(key);
              }
            }
          }
          return { result: {} };
        }
        default:
          throw new Error(`Unsupported browser command: ${method}`);
      }
    },
    on(method, listener) {
      listeners.set(method, [...(listeners.get(method) ?? []), listener]);
    },
    async close() {
      await browser.close();
    },
  };
}
