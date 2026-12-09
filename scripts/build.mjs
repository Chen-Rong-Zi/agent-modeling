import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";

await mkdir("dist", { recursive: true });
await mkdir("dist/public", { recursive: true });
await build({
  entryPoints: ["src/cli/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: "dist/cli.js",
  sourcemap: false,
  minify: false,
});
await build({
  entryPoints: ["src/react/main.tsx"],
  bundle: true,
  platform: "browser",
  format: "esm",
  outfile: "dist/public/app.js",
  sourcemap: false,
  jsx: "automatic",
  minify: false,
  define: {
    "process.env.NODE_ENV": '"production"',
    __SMV_STATIC__: "false",
  },
});
await build({
  entryPoints: ["src/react/main.tsx"],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2020",
  outfile: "dist/public/app.static.js",
  sourcemap: false,
  jsx: "automatic",
  minify: true,
  define: {
    "process.env.NODE_ENV": '"production"',
    __SMV_STATIC__: "true",
  },
});

const [base, flow, app] = await Promise.all([
  readFile("public/style.css", "utf8"),
  readFile("node_modules/@xyflow/react/dist/style.css", "utf8"),
  readFile("public/react.css", "utf8"),
]);
await writeFile("dist/public/style.css", `${base}\n${flow}\n${app}\n`);
