import { afterEach, expect, jest, test } from "bun:test";
import { watchDisplayClock, watchDisplayDeadline } from "../src/display-clock";

afterEach(() => jest.useRealTimers());

test("a hidden display does not tick, and resuming samples wall time without replaying missed ticks", () => {
  jest.useFakeTimers();
  const samples: number[] = [];
  const start = Date.now();
  watchDisplayClock(false, 1000, (now) => samples.push(now));
  jest.advanceTimersByTime(10_000);
  expect(samples).toEqual([]);
  const stop = watchDisplayClock(true, 1000, (now) => samples.push(now));
  jest.advanceTimersByTime(1500);
  stop?.();
  jest.advanceTimersByTime(50_000);
  expect(samples).toEqual([start + 10_000, start + 11_000]);
  watchDisplayClock(true, 1000, (now) => samples.push(now))?.();
  expect(samples.at(-1)).toBe(start + 61_500);
});

test("backup preview schedules one expiry notification, none when hidden/expired or after cleanup", () => {
  jest.useFakeTimers();
  const now = Date.now();
  let calls = 0;
  const notify = () => {
    calls++;
  };
  watchDisplayDeadline(NaN, notify);
  watchDisplayDeadline(now - 1, notify);
  watchDisplayDeadline(now + 100, notify)();
  watchDisplayDeadline(now + 5000, notify);
  jest.advanceTimersByTime(4999);
  expect(calls).toBe(0);
  jest.advanceTimersByTime(1);
  expect(calls).toBe(1);
  jest.advanceTimersByTime(60_000);
  expect(calls).toBe(1);
});
