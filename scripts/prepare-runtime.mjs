import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const files = [
  ["dist/public/app.js", "runtime/app.js"],
  ["public/index.html", "runtime/index.html"],
  ["dist/public/style.css", "runtime/style.css"],
  ["public/react.css", "runtime/react.css"],
  ["model/system.json", "runtime/model/system.json"],
  ["nginx.conf", "runtime/nginx.conf"],
];
for (const [from, to] of files) {
  await mkdir(dirname(to), { recursive: true });
  await copyFile(from, to);
}
await copyFile("dist/public/app.js", "public/app.js");
process.stdout.write(`Prepared ${files.length} runtime files.\n`);
