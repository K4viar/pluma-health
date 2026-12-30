/**
 * Inactivity auto-lock timing shared by the web shell and the Android
 * client. The warning phase is the last minute before the lock: long
 * enough to notice and extend the session, never a modal. A timeout at
 * or below the warning window has no warning phase — the lock itself is
 * the first signal, exactly as before this warning existed.
 */
export const inactivityWarningMs = 60_000;

export type InactivityLockPhase = "none" | "warning" | "expired";

export function inactivityLockPhase({
  timeoutMinutes,
  lastActiveAt,
  now,
}: {
  timeoutMinutes: number | null;
  lastActiveAt: number;
  now: number;
}): { phase: InactivityLockPhase; remainingMs: number | null } {
  if (timeoutMinutes === null || timeoutMinutes <= 0) {
    return { phase: "none", remainingMs: null };
  }
  const remainingMs = lastActiveAt + timeoutMinutes * 60_000 - now;
  if (remainingMs <= 0) return { phase: "expired", remainingMs: 0 };
  if (remainingMs <= inactivityWarningMs) return { phase: "warning", remainingMs };
  return { phase: "none", remainingMs };
}

/**
 * Delay from the last activity until the warning should appear, or null
 * when the timeout leaves no room for a warning before the lock.
 */
export function inactivityWarningDelayMs(timeoutMinutes: number | null): number | null {
  if (timeoutMinutes === null || timeoutMinutes <= 0) return null;
  const delayMs = timeoutMinutes * 60_000 - inactivityWarningMs;
  return delayMs > 0 ? delayMs : null;
}
