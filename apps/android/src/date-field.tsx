import { useState } from "react";
import { NativeModules, Pressable, StyleSheet, Text, View } from "react-native";
import {
  composeDateValue,
  displayDateValue,
  pickerSeed,
  type DateFieldFormat,
} from "./date-field-value";
import { Icon } from "./icons";
import { useTheme } from "./theme";
import { Field } from "./ui";

/**
 * Native date/time selection (UI guides audit F-38/F-60): the platform
 * DatePickerDialog/TimePickerDialog via the existing PlumaHubPlatform
 * module — no new dependency, and TalkBack/keyboard behaviour stays the
 * platform's. Display is dd/mm/aaaa; the stored value keeps the exact
 * machine format each caller already validates. Cancelling either step
 * of a date+time pick changes nothing (never a partial silent edit).
 * When the native module is unavailable (tests), the validated text
 * field remains as fallback instead of a dead control.
 */
type PickerModule = {
  pickDate(year: number, month: number, day: number): Promise<string | null>;
  pickTime(hour: number, minute: number): Promise<string | null>;
};
const picker = NativeModules.PlumaHubPlatform as Partial<PickerModule> | undefined;
const nativeAvailable = typeof picker?.pickDate === "function";

async function runPicker(value: string, format: DateFieldFormat): Promise<string | null> {
  const now = new Date();
  const seed = pickerSeed(value, format) ?? {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    hour: now.getHours(),
    minute: now.getMinutes(),
  };
  const parts = { ...seed };
  if (format !== "time") {
    const picked = await picker!.pickDate!(seed.year, seed.month, seed.day);
    if (!picked) return null;
    const [year, month, day] = picked.split("-").map(Number);
    parts.year = year!;
    parts.month = month!;
    parts.day = day!;
  }
  if (format !== "date") {
    const picked = await picker!.pickTime!(seed.hour, seed.minute);
    if (!picked) return null;
    const [hour, minute] = picked.split(":").map(Number);
    parts.hour = hour!;
    parts.minute = minute!;
  }
  return composeDateValue(parts, format, new Date().getTimezoneOffset());
}

export function DateField({
  label,
  value,
  onChangeText,
  format = "date",
  helper,
  error,
  disabled = false,
  clearable = true,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  format?: DateFieldFormat | undefined;
  helper?: string | undefined;
  error?: string | undefined;
  disabled?: boolean | undefined;
  clearable?: boolean | undefined;
}) {
  const { colors } = useTheme();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  if (!nativeAvailable) {
    return (
      <Field
        label={label}
        value={value}
        editable={!disabled}
        helper={helper}
        error={error}
        onChangeText={onChangeText}
      />
    );
  }
  const display = displayDateValue(value, format);
  const placeholder =
    format === "time"
      ? "Selecionar horário"
      : format === "date"
        ? "Selecionar data"
        : "Selecionar data e hora";
  const pick = async () => {
    if (disabled || picking) return;
    setPicking(true);
    setPickError(null);
    const result = await runPicker(value, format).catch(() => undefined);
    if (result === undefined) {
      setPickError("Não foi possível abrir o seletor. Tente novamente.");
    } else if (result !== null) {
      onChangeText(result);
    }
    setPicking(false);
  };
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
      <View
        style={[
          styles.row,
          {
            borderColor: error ? colors.danger : colors.borderStrong,
            backgroundColor: disabled ? colors.surfaceSubtle : colors.surface,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${display || "não informado"}. Toque para selecionar.`}
          accessibilityState={{ disabled: disabled || picking, busy: picking }}
          disabled={disabled || picking}
          onPress={() => void pick()}
          style={styles.main}
        >
          <Icon
            name={format === "time" ? "clock-3" : "calendar-days"}
            size={17}
            color={colors.muted}
          />
          <Text
            style={[
              styles.value,
              { color: display ? colors.text : colors.muted },
              !display && styles.placeholder,
            ]}
          >
            {display || placeholder}
          </Text>
        </Pressable>
        {clearable && value && !disabled ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Limpar ${label.toLocaleLowerCase("pt-BR")}`}
            hitSlop={4}
            onPress={() => onChangeText("")}
            style={styles.clear}
          >
            <Icon name="x" size={16} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
      {helper && !error && !pickError ? (
        <Text style={[styles.helper, { color: colors.muted }]}>{helper}</Text>
      ) : null}
      {error || pickError ? (
        <Text accessibilityLiveRegion="polite" style={[styles.helper, { color: colors.dangerInk }]}>
          {error ?? pickError}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  label: { fontSize: 13, fontWeight: "600" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 48,
  },
  main: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingHorizontal: 12,
  },
  value: { fontSize: 15, fontVariant: ["tabular-nums"] },
  placeholder: { fontSize: 15 },
  clear: {
    width: 44,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  helper: { fontSize: 12.5, lineHeight: 17 },
});
