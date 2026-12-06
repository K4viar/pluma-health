import { AlertTriangle } from "lucide-react";

const remoteWeights = [0.42, 0.65, 0.86, 1, 0.92, 0.78, 0.96, 0.82, 0.62, 0.45] as const;
const barIds = ["b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "b10", "b11"] as const;

export function VoiceLevelMeter({
  active,
  level,
  bars,
  silenceSeconds = 0,
  compact = false,
}: {
  active: boolean;
  level: number;
  bars?: readonly number[] | undefined;
  silenceSeconds?: number;
  compact?: boolean;
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  const displayBars =
    bars && bars.length > 0
      ? bars
      : remoteWeights.map((weight) => Math.min(1, Math.round(clamped * weight * 100) / 100));
  const percent = Math.round(clamped * 100);
  const silentAlert = active && silenceSeconds >= 8;
  const speaking = active && clamped >= 0.08;

  return (
    <div
      data-testid={compact ? "voice-level-meter-compact" : "voice-level-meter"}
      className={compact ? "inline-flex items-center gap-2" : "grid w-full max-w-xs gap-2"}
    >
      <div className="flex items-center justify-center gap-2">
        <div aria-hidden="true" className={`flex items-center gap-1 ${compact ? "h-4" : "h-6"}`}>
          {displayBars.map((bar, index) => {
            const scale = active ? Math.max(0.16, Math.min(1, bar)) : 0.16;
            return (
              <span
                key={barIds[index] ?? `bar-${barIds.length}`}
                style={{ transform: `scaleY(${scale})` }}
                className={`block origin-center rounded-sm transition-transform duration-100 motion-reduce:transition-none ${
                  compact ? "h-4 w-1" : "h-6 w-1.5"
                } ${
                  !active
                    ? "bg-clinical-border"
                    : silentAlert
                      ? "bg-clinical-warning"
                      : speaking
                        ? "bg-clinical-primary"
                        : "bg-clinical-muted/50"
                }`}
              />
            );
          })}
        </div>
        <meter
          aria-label="Nível de voz do microfone"
          min={0}
          max={100}
          value={active ? percent : 0}
          className="sr-only"
        >
          {active ? `${percent}%` : "0%"}
        </meter>
        {!compact ? (
          <span className="min-w-20 text-left text-xs font-medium text-clinical-muted tabular-nums">
            {!active
              ? "Inativo"
              : silentAlert
                ? "Sem voz"
                : speaking
                  ? `Captando · ${percent}%`
                  : "Ouvindo..."}
          </span>
        ) : null}
      </div>
      {silentAlert && !compact ? (
        <output
          data-testid="voice-silence-warning"
          className="flex items-center justify-center gap-1.5 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface px-2.5 py-1.5 text-xs text-clinical-warning-ink"
        >
          <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
          <span>
            Sem captação de voz há {silenceSeconds}s. Confira se o microfone não está silenciado.
          </span>
        </output>
      ) : null}
    </div>
  );
}
