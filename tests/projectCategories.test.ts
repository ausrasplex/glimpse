import { test } from "node:test";
import assert from "node:assert/strict";
import { projectCategories } from "../src/server/projectCategories";

const diary = { id: "a", userId: "owner", name: "Diary", daily: true, color: "gold" };
const mine = { ...diary, id: "b", userId: "viewer" };
const free = { ...mine, id: "c", name: "Freestyle", daily: false };
const owner = { projectId: "p", userId: "owner", status: "ACTIVE", role: "OWNER", categoryId: "a" };
const viewer = { ...owner, userId: "viewer", role: "CONTRIBUTOR", categoryId: "c" };

test("a stale Freestyle membership follows Diary on first load without a project save", () => {
  const result = projectCategories("viewer", [viewer, owner], [mine, free, diary]);
  assert.equal(result.ids.get("p"), mine.id);
  assert.deepEqual(result.categories, [mine, free]);
  assert.equal(viewer.categoryId, "c");
});

test("owner edits override same-name personal categories without changing private projects", () => {
  for (const change of [{ daily: false }, { color: "blue" }, { name: "Travel" }]) {
    const custom = { ...diary, ...change };
    const personal = { ...viewer, projectId: "private", role: "OWNER", categoryId: "b" };
    const result = projectCategories("viewer", [owner, viewer, personal], [mine, free, custom]);
    assert.equal(result.ids.get("p"), custom.id);
    assert.equal(result.ids.get("private"), mine.id);
    assert.deepEqual(result.categories, [mine, free, custom]);
  }
});

test("pending invites never expose the owner's categories", () => {
  const result = projectCategories("viewer", [owner, { ...viewer, status: "INVITED" }], [free, diary]);
  assert.equal(result.ids.size, 0);
  assert.deepEqual(result.categories, [free]);
});
