import test from "node:test";
import assert from "node:assert/strict";
import { overlaps, segments } from "./route-geometry.js";

test("route audit detects the approved order's old false broadcast and duplicate trunk", () => {
  const paths = [
    { id: "order", kind: "branch", d: "M 684 56 H 696 V 168 H 708" },
    { id: "order", kind: "branch", d: "M 684 56 H 696 V 298 H 708" },
    { id: "result", kind: "branch", d: "M 684 92 H 696 V 204 H 708" },
  ];
  const errors = overlaps(segments(paths));
  assert.ok(errors.some(({a,b}) => a.id !== b.id));
  assert.ok(errors.some(({a,b}) => a.id === b.id));
});

test("a junction at one point and a perpendicular crossing are not shared segments", () => {
  const paths = [
    { id: "order", kind: "trunk", d: "M 696 56 V 298" },
    { id: "order", kind: "arm", d: "M 696 168 H 750" },
    { id: "result", kind: "trunk", d: "M 728 92 V 204" },
  ];
  assert.deepEqual(overlaps(segments(paths)), []);
});
