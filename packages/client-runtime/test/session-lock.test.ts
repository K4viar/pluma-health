import { describe, expect, test } from "bun:test";
import {
  inactivityLockPhase,
  inactivityWarningDelayMs,
  inactivityWarningMs,
} from "../src/session-lock";

const start = 1_000_000;

describe("inactivityLockPhase", () => {
  test("no timeout never warns or expires", () => {
    expect(inactivityLockPhase({ timeoutMinutes: null, lastActiveAt: start, now: start })).toEqual({
      phase: "none",
      remainingMs: null,
    });
    expect(
      inactivityLockPhase({ timeoutMinutes: null, lastActiveAt: start, now: start + 86_400_000 }),
    ).toEqual({ phase: "none", remainingMs: null });
  });

  test("warning starts exactly one minute before the lock", () => {
    const timeoutMinutes = 5;
    const deadline = start + timeoutMinutes * 60_000;
    expect(
      inactivityLockPhase({ timeoutMinutes, lastActiveAt: start, now: deadline - 60_001 }).phase,
    ).toBe("none");
    const warning = inactivityLockPhase({
      timeoutMinutes,
      lastActiveAt: start,
      now: deadline - inactivityWarningMs,
    });
    expect(warning).toEqual({ phase: "warning", remainingMs: inactivityWarningMs });
    expect(inactivityLockPhase({ timeoutMinutes, lastActiveAt: start, now: deadline - 1 })).toEqual(
      { phase: "warning", remainingMs: 1 },
    );
  });

  test("expired at and after the deadline, remaining clamped to zero", () => {
    const deadline = start + 15 * 60_000;
    expect(inactivityLockPhase({ timeoutMinutes: 15, lastActiveAt: start, now: deadline })).toEqual(
      { phase: "expired", remainingMs: 0 },
    );
    expect(
      inactivityLockPhase({ timeoutMinutes: 15, lastActiveAt: start, now: deadline + 5_000 }),
    ).toEqual({ phase: "expired", remainingMs: 0 });
  });

  test("activity moves the deadline: same instant, fresh lastActiveAt is calm", () => {
    const now = start + 5 * 60_000;
    expect(inactivityLockPhase({ timeoutMinutes: 5, lastActiveAt: start, now }).phase).toBe(
      "expired",
    );
    expect(inactivityLockPhase({ timeoutMinutes: 5, lastActiveAt: now, now })).toEqual({
      phase: "none",
      remainingMs: 5 * 60_000,
    });
  });
});

describe("inactivityWarningDelayMs", () => {
  test("configured timeouts warn one minute early", () => {
    expect(inactivityWarningDelayMs(5)).toBe(4 * 60_000);
    expect(inactivityWarningDelayMs(15)).toBe(14 * 60_000);
    expect(inactivityWarningDelayMs(30)).toBe(29 * 60_000);
  });

  test("no timeout or a timeout inside the warning window has no warning", () => {
    expect(inactivityWarningDelayMs(null)).toBeNull();
    expect(inactivityWarningDelayMs(1)).toBeNull();
    expect(inactivityWarningDelayMs(0)).toBeNull();
  });
});
