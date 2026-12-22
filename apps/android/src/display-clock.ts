import { useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { ClinicalVisibility } from "./clinical-visibility";

// Display clocks only. Never use these to drive capture, authorization or a server operation.
export function watchDisplayClock(visible: boolean, period: number, tick: (now: number) => void) {
  if (!visible) return () => {};
  const sync = () => tick(Date.now());
  sync();
  const timer = setInterval(sync, period);
  return () => clearInterval(timer);
}

export function useDisplayClock(period: number, enabled = true) {
  const visible = useContext(ClinicalVisibility);
  const [now, setNow] = useState(Date.now);
  useEffect(
    () => watchDisplayClock(visible && enabled, period, setNow),
    [visible, enabled, period],
  );
  return now;
}

// A restore preview has an absolute expiry; its button doesn't display a running countdown.
export function watchDisplayDeadline(deadline: number, notify: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  function arm() {
    const remaining = deadline - Date.now();
    if (remaining > 0) timer = setTimeout(arm, Math.min(remaining, 2_147_483_647));
    else notify();
  }
  if (!(deadline > Date.now())) return () => {};
  arm();
  return () => clearTimeout(timer);
}

export function useVisibleDeadline(iso: string | undefined) {
  const visible = useContext(ClinicalVisibility);
  const deadline = visible && iso ? Date.parse(iso) : NaN;
  const subscribe = useCallback(
    (notify: () => void) => watchDisplayDeadline(deadline, notify),
    [deadline],
  );
  const snapshot = useCallback(() => deadline > Date.now(), [deadline]);
  return useSyncExternalStore(subscribe, snapshot);
}
