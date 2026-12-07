import assert from "node:assert/strict";
import test from "node:test";
import { parseIssues, runCli } from "./helpers.js";

const officialModel = process.env.SMV_OFFICIAL_MODEL;
const officialRoot = process.env.SMV_OFFICIAL_ROOT;

test(
  "official model remains a real negative case with only the stale evidence missing",
  { skip: officialModel === undefined || officialRoot === undefined, timeout: 120_000 },
  async () => {
    const result = await runCli(["validate", officialModel!, "--root", officialRoot!, "--json"]);
    assert.equal(result.code, 1, result.stderr + result.stdout);
    const issues = parseIssues(result.stdout);
    const errors = issues.filter((item) => item.severity === "error");
    const stale = errors.find(
      (item) => item.code === "EVIDENCE_FILE_MISSING"
        && String(item.file).includes("PlatformDeploymentProfiles.java"),
    );
    assert.ok(stale, JSON.stringify(errors, null, 2));
    assert.equal(errors.length, 1, JSON.stringify(errors, null, 2));
    assert.match(String(stale.path), /^evidence\[\d+\]\.file$/);
  },
);
