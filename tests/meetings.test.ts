import assert from "node:assert/strict";
import test from "node:test";
import { fresh } from "../src/ai/presets";
import { initial, uid, backupVersion } from "../src/model";
import { parseBackup } from "../src/validate";
import { cleanTrash, expiredTrash } from "../src/logic";
import {
  buildRequest,
  convertActions,
  faithfulNumbers,
  meetingProvider,
  parseMinutes,
  transcript,
} from "../src/meetingAI";
import type { Meeting } from "../src/meetingTypes";

function fixture(): Meeting {
  return {
    id: uid(),
    title: "",
    mode: "online",
    duration: 7200000,
    created: 1,
    updated: 2,
    speakers: { s1: "Mei" },
    lines: [
      {
        id: uid(),
        speaker: "s1",
        at: 3602000,
        text: "No rollout.",
        translation: "不要上线。",
        target: "zh",
        star: true,
      },
    ],
    notes: [{ id: uid(), at: 1000, text: "Follow up" }],
    summary: "",
    actions: [],
  };
}
test("DeepSeek translation alone disables thinking and never changes the other model or adds a default token cap", () => {
  const d = initial();
  const p = {
    ...fresh("deepseek"),
    model: "deepseek-v4-pro",
    effort: "high",
    search: true,
  };
  d.settings.ai = { ...d.settings.ai, on: true, providers: [p] };
  d.settings.meeting = {
    retention: 7,
    translate: true,
    target: "zh",
    translationModel: {
      provider: p.id,
      model: "deepseek-flash",
      effort: "none",
    },
  };
  const t = meetingProvider(d.settings, "translation");
  const { body } = buildRequest(t, "interpret", {
    current: "P95 must not exceed 800 ms.",
  });
  assert.equal(t.model, "deepseek-flash");
  assert.equal(body.max_tokens, undefined);
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.equal(body.reasoning_effort, undefined);
  assert.equal(body.tools, undefined);
  for (const job of ["chat", "minutes"] as const) {
    const normal = meetingProvider(d.settings, job);
    assert.equal(normal.model, p.model);
    assert.equal(normal.effort, "high");
  }
  d.settings.ai.providers = [];
  assert.throws(() => meetingProvider(d.settings, "translation"));
});
test("quantities, duplicate values and decimal places survive translation", () => {
  assert.ok(faithfulNumbers("CAD 12,500", "12，500 加元"));
  assert.ok(!faithfulNumbers("2.4% to 1.8%", "从 2.4% 降至 18%"));
  assert.ok(!faithfulNumbers("0.6 points, not 0.6%", "0.6 个百分点"));
  assert.ok(!faithfulNumbers("14:30 UTC", "14:35 UTC"));
});
test("source times, action approval, duplicate prevention and preservation on regeneration", () => {
  const d = initial();
  const m = fixture();
  d.meetings.push(m);
  assert.deepEqual(transcript(m).lines[0], [
    "01:00:02",
    "Mei",
    "No rollout.",
    "important",
  ]);
  const raw = JSON.stringify({
    title: "Release",
    summary: "Hold [01:00:02]",
    actions: [{ title: "Check", owner: null, due: null, time: "01:00:02" }],
  });
  Object.assign(m, parseMinutes(raw, m));
  const a = m.actions[0];
  assert.equal(a.at, 3602000);
  assert.equal(a.owner, undefined);
  assert.equal(a.due, undefined);
  assert.equal(d.tasks.length, 0);
  const action = {
    id: a.id,
    title: "Ask QA",
    priority: 1 as const,
    area: "work" as const,
    due: "2027-01-01",
  };
  convertActions(d, m.id, [action, action]);
  assert.equal(d.tasks.length, 1);
  assert.equal(d.tasks[0].dateOnly, true);
  assert.equal(parseMinutes(raw, m).actions[0].taskId, d.tasks[0].id);
  assert.throws(() => parseMinutes("incomplete", m));
});
test("v3 backup validates text-only meeting rows, keeps legacy v2 and v1 imports and honors trash", () => {
  const d = initial();
  const m = fixture();
  d.meetings.push(m);
  const restore = () =>
    parseBackup(JSON.stringify({ version: backupVersion, data: d, files: {} }));
  assert.deepEqual(restore().data.meetings, [m]);
  for (const version of [1, 2]) {
    const data = { ...d, meetings: undefined };
    assert.deepEqual(
      parseBackup(JSON.stringify({ version, data, files: {} })).data.meetings,
      [],
    );
  }
  Object.assign(m.lines[0], { audio: "unexpected" });
  assert.throws(restore);
  m.deleted = 1;
  cleanTrash(d, expiredTrash(d, 1, 86400001));
  assert.equal(d.meetings.length, 0);
});
