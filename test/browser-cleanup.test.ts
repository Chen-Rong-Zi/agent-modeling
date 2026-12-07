import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { stopBrowser } from "./browser-cleanup.js";

test("browser cleanup returns when Chrome has already exited", { timeout: 1000 }, async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  assert.equal(child.exitCode, 0);
  await stopBrowser(child);
});

test("stops descendants in the temporary browser's isolated process group", async () => {
  const child = spawn(process.execPath, ["-e", "require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});setInterval(()=>{},1000)"], { stdio: "ignore", detached: true });
  await new Promise(resolve => setTimeout(resolve, 100));
  await stopBrowser(child, true);
  assert.notEqual(child.signalCode, null);
});
