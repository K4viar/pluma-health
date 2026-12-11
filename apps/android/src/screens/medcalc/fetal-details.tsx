import { Option, Schema } from "effect";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { fetalBiometryResultSchema } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/schema";
import {
  fetalMeasurementDisplays,
  formatPercentile,
  CATEGORY_NAMES,
} from "@pluma/medcalc-presentation/instruments/fetal-biometry";
import { Message, Section, SelectField } from "../../ui";
import { useTheme } from "../../theme";

export function FetalBiometryDetails({ value, schema }: { value: unknown; schema: unknown }) {
  const { colors } = useTheme();
  const [active, setActive] = useState("");
  const parsed = Schema.decodeUnknownOption(fetalBiometryResultSchema)(value);
  const displays = fetalMeasurementDisplays(schema);
  if (!Option.isSome(parsed) || !parsed.value.results.length) return null;
  const selected =
    parsed.value.results.find((item) => item.id === active) ?? parsed.value.results[0];
  if (!selected) return null;
  const metadata = displays?.find((item) => item.id === selected.id);
  const percentile = formatPercentile(selected.percentile);
  return (
    <Section title="Posição da medida na curva">
      <SelectField
        label="Medida em foco"
        value={selected.id}
        options={parsed.value.results.map((item) => [item.id, item.label])}
        onChange={setActive}
      />
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${selected.label}: percentil ${percentile}.`}
        style={styles.ruler}
      >
        <View
          style={[
            styles.track,
            { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
          ]}
        >
          <View
            style={[
              styles.marker,
              {
                left: `${Math.min(98, Math.max(2, selected.percentile))}%`,
                backgroundColor: colors.text,
                borderColor: colors.surface,
              },
            ]}
          />
        </View>
        <View style={styles.ticks}>
          {["P1", "P50", "P99"].map((label) => (
            <Text key={label} style={{ color: colors.muted }}>
              {label}
            </Text>
          ))}
        </View>
      </View>
      <Message>Percentil {percentile}</Message>
      {metadata && (
        <Message>
          {CATEGORY_NAMES[metadata.category]} · Faixa de referência: {metadata.minGa}–
          {metadata.maxGa} semanas{selected.isExtrapolated ? " · Fora da faixa de referência" : ""}
        </Message>
      )}
    </Section>
  );
}

const styles = StyleSheet.create({
  ruler: { gap: 8, paddingVertical: 10 },
  track: { height: 16, borderRadius: 8, borderWidth: 1, position: "relative" },
  marker: {
    position: "absolute",
    width: 18,
    height: 18,
    borderRadius: 9,
    top: -2,
    marginLeft: -9,
    borderWidth: 2,
  },
  ticks: { flexDirection: "row", justifyContent: "space-between" },
});
