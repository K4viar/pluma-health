import { useEffect, useId, useRef, useState } from "react";
import { INTERACTION_TIMING, holdCompleted, holdProgress } from "./interaction-logic";

/**
 * Hold to delete (details guide #2): a routine destructive action requires
 * sustained intent instead of one click. Pressing fills the button over
 * `durationMs`; releasing, leaving, blurring or Esc cancels and the fill
 * recedes. Keyboard: hold Enter/Space for the same time. This is an extra
 * layer of friction — it never replaces the confirmation of an irreversible
 * clinical action, and it is never used where speed matters clinically.
 */
export function HoldToDeleteButton({
  label = "Segure para apagar",
  onConfirm,
  disabled = false,
  durationMs = INTERACTION_TIMING.holdMs,
  className = "",
}: {
  label?: string;
  onConfirm: () => void;
  disabled?: boolean;
  durationMs?: number;
  className?: string;
}) {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const startedAt = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const disabledRef = useRef(disabled);
  const instructionId = useId();

  useEffect(() => {
    disabledRef.current = disabled;
    if (disabled && frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
      startedAt.current = null;
    }
  }, [disabled]);

  const stopFrame = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const cancel = () => {
    stopFrame();
    startedAt.current = null;
    setHolding(false);
    setProgress(0);
  };

  const start = () => {
    if (disabled || startedAt.current !== null) return;
    startedAt.current = performance.now();
    setHolding(true);
    const tick = () => {
      const beganAt = startedAt.current;
      if (beganAt === null || disabledRef.current) {
        cancel();
        return;
      }
      const now = performance.now();
      setProgress(holdProgress(beganAt, now, durationMs));
      if (holdCompleted(beganAt, now, durationMs)) {
        cancel();
        onConfirm();
        return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-describedby={instructionId}
        aria-keyshortcuts="Enter Space"
        className={`relative inline-flex min-h-11 items-center justify-center overflow-hidden rounded-md border border-clinical-danger/50 bg-clinical-danger-surface px-3 text-sm font-medium text-clinical-danger-ink select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary disabled:opacity-50 lg:min-h-9 ${className}`}
        onPointerDown={(event) => {
          if (event.button === 0) start();
        }}
        onPointerUp={cancel}
        onPointerLeave={cancel}
        onPointerCancel={cancel}
        onBlur={cancel}
        onClick={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === "Escape" && holding) {
            event.preventDefault();
            event.stopPropagation();
            cancel();
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!event.repeat) start();
          }
        }}
        onKeyUp={(event) => {
          if (event.key === "Enter" || event.key === " ") cancel();
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <span
          aria-hidden="true"
          className="absolute inset-0 origin-left bg-clinical-danger/25 motion-reduce:transition-none"
          style={{
            transform: `scaleX(${progress})`,
            transition: holding ? "none" : "transform 150ms ease-out",
          }}
        />
        <span className="relative">{label}</span>
      </button>
      <span id={instructionId} className="sr-only">
        Pressione e segure por {Math.round(durationMs / 100) / 10} segundos para confirmar. Soltar
        antes cancela.
      </span>
      <span aria-live="polite" className="sr-only">
        {holding ? "Segurando. Solte para cancelar." : ""}
      </span>
    </>
  );
}
