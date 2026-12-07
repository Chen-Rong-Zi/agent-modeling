import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_MODEL_FILE_BYTES,
  formatModelIssues,
  readModelFile,
  type ModelFile,
} from "../src/upload.js";

const validModel = {
  id: "uploaded",
  root: {
    id: "root",
    name: "Uploaded",
    children: [
      { id: "source", name: "Source", ports: [{ id: "out", direction: "out", data: "payload" }] },
      { id: "sink", name: "Sink", ports: [{ id: "in", direction: "in", data: "payload" }] },
    ],
  },
  data: [{ id: "payload", name: "Payload" }],
  connections: [
    { data: "payload", from: ["source", "out"], to: [["sink", "in"]] },
  ],
};

function file(
  text: string,
  options: { size?: number; name?: string; read?: () => Promise<string> } = {},
): ModelFile {
  return {
    name: options.name ?? "model.json",
    size: options.size ?? new TextEncoder().encode(text).byteLength,
    text: options.read ?? (async () => text),
  };
}

test("reads and parses a valid uploaded model", async () => {
  const text = JSON.stringify(validModel);
  const result = await readModelFile(file(text));
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("expected uploaded model to parse");
  assert.equal(result.text, text);
  assert.equal(result.model.id, "uploaded");
  assert.deepEqual([...result.index.modules.keys()], ["root", "source", "sink"]);
});

test("rejects files over 5 MB before reading them", async () => {
  let read = false;
  const result = await readModelFile(
    file("{}", {
      size: MAX_MODEL_FILE_BYTES + 1,
      read: async () => {
        read = true;
        return "{}";
      },
    }),
  );
  assert.equal(read, false);
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("expected oversized file to fail");
  assert.equal(result.reason, "size");
  assert.match(result.message, /5 MB/);
});

test("reports malformed JSON with a readable root path", async () => {
  const result = await readModelFile(file("{"));
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("expected malformed JSON to fail");
  assert.equal(result.reason, "parse");
  assert.match(result.message, /^模型根: /);
});

test("reports schema paths without replacing the caller's model", async () => {
  const result = await readModelFile(
    file(JSON.stringify({ id: "bad", root: { id: "root" }, data: [], connections: [] })),
  );
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("expected schema error");
  assert.ok(result.issues?.some((issue) => issue.path.join(".") === "root.name"));
  assert.match(result.message, /root\.name: /);
});

test("reports semantic issue paths", async () => {
  const semantic = structuredClone(validModel);
  semantic.connections[0]!.data = "missing";
  const result = await readModelFile(file(JSON.stringify(semantic)));
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("expected semantic error");
  assert.ok(
    result.issues?.some(
      (issue) => issue.path.join(".") === "connections.0.data",
    ),
  );
  assert.match(result.message, /connections\.0\.data: Unknown data element missing/);
});

test("reports file read failures and bounds the displayed issue list", async () => {
  const unreadable = await readModelFile(
    file("", {
      read: async () => {
        throw new Error("permission denied");
      },
    }),
  );
  assert.equal(unreadable.ok, false);
  if (unreadable.ok) throw new Error("expected read failure");
  assert.equal(unreadable.reason, "read");
  assert.match(unreadable.message, /permission denied/);

  const formatted = formatModelIssues(
    Array.from({ length: 6 }, (_, index) => ({
      path: ["data", index],
      message: `problem ${index}`,
    })),
  );
  assert.match(formatted, /data\.0: problem 0/);
  assert.match(formatted, /另有 2 处问题/);
});
