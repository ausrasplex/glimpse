import { test } from "node:test";
import assert from "node:assert/strict";
import { adminLogs, adminLogRetention, adminRetryLog } from "../src/server/actions/logs";
import type { Ctx } from "../src/server/actions/types";
import { diagnosis } from "../src/server/processingLog";
import { logCsv } from "../src/shared/logs";
import { DEFAULTS } from "../src/server/settings";

test("non-admins cannot view, export, retry or prune logs", async () => {
  const ctx = { user: { role: "USER" } } as Ctx;
  for (const action of [adminLogs, adminLogRetention, adminRetryLog]) {
    await assert.rejects(action(ctx, { export: true, days: 7 }), { status: 403 });
  }
});

test("retention defaults to 30 days and rejects unlisted values", async () => {
  assert.equal(DEFAULTS.logDays, 30);
  for (const days of [-1, 0, 1000, "7", null]) {
    await assert.rejects(adminLogRetention({ user: { role: "ADMIN" } } as Ctx, { days }), { status: 400 });
  }
});

test("diagnostics never include worker paths or URLs", () => {
  assert.match(diagnosis("ENOSPC /media/private"), /full/);
  assert.doesNotMatch(diagnosis("ffmpeg https://example.com/?secret"), /example|secret/);
});

test("CSV escapes quotes, neutralises formulas and preserves UTC", () => {
  const result = logCsv([{ startedAt: "2026-12-22T08:00:00+11:00", finishedAt: null,
    activity: "photo", status: "running", owner: "Alice, \"B\"", name: "\t=1+1\n", details: {} }]);
  assert.equal(result.split("\r\n").length, 2);
  assert.ok(result.includes("2026-12-21T21:00:00.000Z"));
  assert.ok(result.includes('"Alice, ""B"""'));
  assert.ok(result.includes("' =1+1 "));
});
