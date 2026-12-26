import { expect, test } from "bun:test";
import {
  holdCompleted,
  rollingDelta,
  shouldPulse,
  staggerDelayMs,
  holdProgress,
  pointInTriangle,
  runOptimistic,
  shouldKeepSubmenuOpen,
  toastDismissesOnInteraction,
  toastLifetimeMs,
  toastStackTransform,
  tooltipDelayMs,
} from "../src/primitives/interaction-logic";

test("safe triangle keeps the submenu open on the diagonal, not when parked", () => {
  const apex = { x: 100, y: 100 };
  const nearTop = { x: 200, y: 80 };
  const nearBottom = { x: 200, y: 220 };
  expect(pointInTriangle({ x: 150, y: 130 }, apex, nearTop, nearBottom)).toBe(true);
  expect(pointInTriangle({ x: 150, y: 40 }, apex, nearTop, nearBottom)).toBe(false);
  const base = { apex, nearTop, nearBottom, maxMs: 400 };
  // Diagonal travel inside the triangle defers the switch...
  expect(shouldKeepSubmenuOpen({ ...base, cursor: { x: 160, y: 150 }, elapsedMs: 120 })).toBe(true);
  // ...crossing outside it switches at once...
  expect(shouldKeepSubmenuOpen({ ...base, cursor: { x: 120, y: 260 }, elapsedMs: 120 })).toBe(
    false,
  );
  // ...and parking inside it past the tolerance still switches.
  expect(shouldKeepSubmenuOpen({ ...base, cursor: { x: 160, y: 150 }, elapsedMs: 400 })).toBe(
    false,
  );
});

test("tooltip waits first, then neighbours are instant inside the grace window", () => {
  const timing = { delayMs: 500, skipDelayMs: 300 };
  expect(tooltipDelayMs({ ...timing, now: 1000, lastClosedAt: null })).toBe(500);
  expect(tooltipDelayMs({ ...timing, now: 1200, lastClosedAt: 1000 })).toBe(0);
  expect(tooltipDelayMs({ ...timing, now: 1300, lastClosedAt: 1000 })).toBe(0);
  expect(tooltipDelayMs({ ...timing, now: 1301, lastClosedAt: 1000 })).toBe(500);
});

test("hold only completes after the full sustained press; releasing cancels", () => {
  expect(holdProgress(0, 0, 1000)).toBe(0);
  expect(holdProgress(0, 500, 1000)).toBe(0.5);
  expect(holdProgress(0, 1500, 1000)).toBe(1);
  expect(holdCompleted(0, 999, 1000)).toBe(false);
  expect(holdCompleted(0, 1000, 1000)).toBe(true);
});

test("toast stack keeps only the front legible until expanded", () => {
  expect(toastStackTransform(0, false)).toEqual({ translateY: 0, scale: 1, opacity: 1 });
  expect(toastStackTransform(1, false)).toEqual({ translateY: -10, scale: 0.95, opacity: 1 });
  expect(toastStackTransform(2, false).translateY).toBe(-20);
  expect(toastStackTransform(3, false).opacity).toBe(0);
  expect(toastStackTransform(2, true)).toEqual({ translateY: 0, scale: 1, opacity: 1 });
  expect(toastLifetimeMs(false, { plain: 6000, action: 12000 })).toBe(6000);
  expect(toastLifetimeMs(true, { plain: 6000, action: 12000 })).toBe(12000);
});

test("plain confirmation toasts dismiss on the next interaction; actions and errors stay", () => {
  expect(toastDismissesOnInteraction({ tone: "success", hasAction: false })).toBe(true);
  expect(toastDismissesOnInteraction({ hasAction: false })).toBe(true);
  expect(toastDismissesOnInteraction({ tone: "success", hasAction: true })).toBe(false);
  expect(toastDismissesOnInteraction({ tone: "danger", hasAction: false })).toBe(false);
  expect(toastDismissesOnInteraction({ tone: "warning", hasAction: false })).toBe(false);
  expect(toastDismissesOnInteraction({ tone: "success", hasAction: false, persistent: true })).toBe(
    false,
  );
});

test("optimistic change rolls back visibly when persistence fails", async () => {
  let value = "antes";
  const errors: unknown[] = [];
  const failed = await runOptimistic({
    apply: () => {
      const snapshot = value;
      value = "otimista";
      return snapshot;
    },
    rollback: (snapshot) => {
      value = snapshot;
    },
    persist: () => Promise.reject(new Error("sem conexão")),
    onError: (error) => errors.push(error),
  });
  expect(failed).toBe(false);
  expect(value).toBe("antes");
  expect(errors).toHaveLength(1);

  const confirmed = await runOptimistic({
    apply: () => {
      value = "confirmado";
      return value;
    },
    rollback: () => {
      value = "revertido";
    },
    persist: () => Promise.resolve(),
    onError: () => errors.push(new Error("não deveria")),
  });
  expect(confirmed).toBe(true);
  expect(value).toBe("confirmado");
});

test("confirmation feedback: pulse once per change, rolling delta, capped stagger", () => {
  expect(shouldPulse(null, 3)).toBe(false);
  expect(shouldPulse(3, 3)).toBe(false);
  expect(shouldPulse(3, 4)).toBe(true);
  expect(rollingDelta(3, 5)).toEqual({ delta: 2, direction: "up" });
  expect(rollingDelta(5, 4)).toEqual({ delta: -1, direction: "down" });
  expect(rollingDelta(4, 4)).toEqual({ delta: 0, direction: null });
  expect(staggerDelayMs(0)).toBe(0);
  expect(staggerDelayMs(3)).toBe(150);
  expect(staggerDelayMs(20)).toBe(250);
});
