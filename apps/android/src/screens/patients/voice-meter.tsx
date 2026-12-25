import { StyleSheet, Text, View } from "react-native";
import { useTheme } from "../../theme";
import { Banner } from "../../ui";

const remoteWeights = [0.42, 0.68, 0.88, 1, 0.9, 0.76, 0.95, 0.8, 0.6, 0.44] as const;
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
  const { colors } = useTheme();
  const clamped = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  const displayBars =
    bars && bars.length > 0
      ? bars
      : remoteWeights.map((weight) => Math.min(1, Math.round(clamped * weight * 100) / 100));
  const percent = Math.round(clamped * 100);
  const silentAlert = active && silenceSeconds >= 8;
  const speaking = active && clamped >= 0.08;
  const barColor = !active
    ? colors.border
    : silentAlert
      ? colors.warning
      : speaking
        ? colors.primary
        : colors.muted;
  const maxBarHeight = compact ? 18 : 30;

  return (
    <View style={compact ? styles.compactRoot : styles.root}>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Nível de voz do microfone"
        accessibilityValue={{ min: 0, max: 100, now: active ? percent : 0 }}
        style={styles.row}
      >
        <View style={[styles.bars, { height: maxBarHeight }]}>
          {displayBars.map((bar, index) => {
            const scale = active ? Math.max(0.16, Math.min(1, bar)) : 0.16;
            return (
              <View
                key={barIds[index] ?? `bar-${barIds.length}`}
                style={[
                  styles.bar,
                  {
                    width: compact ? 3 : 5,
                    height: Math.max(4, Math.round(maxBarHeight * scale)),
                    backgroundColor: barColor,
                  },
                ]}
              />
            );
          })}
        </View>
        {!compact ? (
          <Text style={[styles.label, { color: colors.muted }]}>
            {!active
              ? "Inativo"
              : silentAlert
                ? "Sem voz"
                : speaking
                  ? `Captando · ${percent}%`
                  : "Ouvindo…"}
          </Text>
        ) : null}
      </View>
      {!compact ? (
        <View style={[styles.silenceSlot, active && styles.silenceSlotReserved]}>
          {silentAlert ? (
            <Banner tone="warning">
              {`Sem captação de voz há ${silenceSeconds}s. Confira se o microfone não está obstruído ou mudo.`}
            </Banner>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { width: "100%", alignItems: "center", gap: 8 },
  compactRoot: { alignItems: "flex-start" },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  bars: { flexDirection: "row", alignItems: "center", gap: 3 },
  bar: { borderRadius: 999 },
  label: {
    fontSize: 12,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    minWidth: 96,
  },
  silenceSlot: { width: "100%" },
  silenceSlotReserved: { minHeight: 54 },
});
