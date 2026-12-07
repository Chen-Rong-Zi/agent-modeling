import type { ChildProcess } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

async function liveGroupMembers(group: number): Promise<number[]> {
  const entries = await readdir("/proc");
  const members = await Promise.all(entries.filter(entry => /^\d+$/.test(entry)).map(async entry => {
    try {
      const stat = await readFile(`/proc/${entry}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return Number(fields[2]) === group && fields[0] !== "Z" ? Number(entry) : undefined;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }));
  return members.filter(member => member !== undefined);
}

export async function stopBrowser(browser: ChildProcess, detachedGroup = false) {
  const signal = (value: NodeJS.Signals) => {
    try {
      if (detachedGroup && browser.pid) process.kill(-browser.pid, value);
      else browser.kill(value);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
    }
  };
  if (browser.exitCode === null && browser.signalCode === null) {
    const exited = new Promise<void>(resolve => browser.once("exit", () => resolve()));
    signal("SIGTERM");
    const timeout = setTimeout(() => signal("SIGKILL"), 2000);
    try { await exited; } finally { clearTimeout(timeout); }
  }
  if (detachedGroup && browser.pid) {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (!(await liveGroupMembers(browser.pid)).length) return;
      signal(attempt < 20 ? "SIGTERM" : "SIGKILL");
      await delay(50);
    }
    throw new Error("Temporary browser process group did not stop");
  }
}
