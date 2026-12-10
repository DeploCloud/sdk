import { expect, test } from "bun:test";
import {
  ACTIONS,
  DEPLO_CAPABILITIES,
  DEPLO_INSTANCE_PERMISSIONS,
  INSTANCE_ACTIONS,
  NEVER_GRANTED,
} from "../src/v1/catalog.js";
import { ACTION_META, NOT_ON_A_BADGE, SENSITIVE_CAPABILITIES } from "../src/v1/meta.js";

// EXT-10: a new Deplo permission or action is classified for extensions, or this fails.
const carried = new Set(Object.values(ACTION_META).map((m) => m.capability));
const permissions = [...DEPLO_CAPABILITIES, ...DEPLO_INSTANCE_PERMISSIONS] as string[];

test("every Deplo permission is carried by an action or says why it never is", () => {
  const unclassified = permissions.filter((p) => !carried.has(p) && !(p in NOT_ON_A_BADGE));
  expect(unclassified).toEqual([]);
  expect(permissions.filter((p) => carried.has(p) && p in NOT_ON_A_BADGE)).toEqual([]);
  expect(Object.keys(NOT_ON_A_BADGE).filter((p) => !permissions.includes(p))).toEqual([]);
});

test("what is never granted is never on a badge", () => {
  for (const p of NEVER_GRANTED) expect(NOT_ON_A_BADGE[p]).toBeTruthy();
});

test("every action names a real permission, a reach and a sentence", () => {
  for (const a of [...ACTIONS, ...INSTANCE_ACTIONS]) {
    const m = ACTION_META[a];
    expect(m, a).toBeTruthy();
    expect(permissions, a).toContain(m.capability);
    expect(m.says.length, a).toBeGreaterThan(0);
    if (INSTANCE_ACTIONS.includes(a as never)) expect(m.reach, a).toBe("instance");
  }
  for (const c of SENSITIVE_CAPABILITIES) expect(permissions).toContain(c);
});
