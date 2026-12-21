import test from "node:test";
import assert from "node:assert/strict";
import { fxWindow } from "../src/fx-series.ts";
test("汇率按自然月回看，闰年跨月保留月底记录", () => {
  const rows = [
    "2023-03-30",
    "2023-03-31",
    "2024-02-28",
    "2024-02-29",
    "2024-03-31",
  ].map((date) => ({ date, rate: 7 }));
  assert.deepEqual(fxWindow(rows, 1), rows.slice(-2));
  assert.deepEqual(fxWindow(rows, 12), rows.slice(1));
  assert.deepEqual(fxWindow(rows, 0), rows);
  assert.deepEqual(fxWindow([], 3), []);
});
