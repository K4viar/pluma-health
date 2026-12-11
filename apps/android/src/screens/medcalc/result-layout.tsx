import { StyleSheet, Text, View, useWindowDimensions } from "react-native";
import type {
  ResultMetric,
  ResultSection,
} from "@pluma/medcalc-presentation/resultPresentation";
import { useTheme } from "../../theme";
import { keyedContent } from "../../list-content";
import { Message } from "../../ui";
import { displayValue } from "./form";

function MetricCard({
  metric,
  ink,
  surface,
}: {
  metric: ResultMetric;
  ink: string;
  surface: string;
}) {
  const { colors } = useTheme();
  const { fontScale } = useWindowDimensions();
  const value = metric.displayValue ?? displayValue(metric.value);
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: surface, borderColor: colors.border, flexBasis: 160 * fontScale },
      ]}
    >
      <Text selectable style={[styles.label, { color: colors.muted }]}>
        {metric.label}
      </Text>
      <Text
        selectable
        style={[
          typeof metric.value === "string" || value.length > 14 ? styles.textValue : styles.value,
          { color: ink },
        ]}
      >
        {value}
      </Text>
      {metric.unit ? (
        <Text style={[styles.unit, { color: colors.muted }]}>{metric.unit}</Text>
      ) : null}
      {metric.detail ? (
        <Text selectable style={[styles.detail, { color: colors.muted }]}>
          {metric.detail}
        </Text>
      ) : null}
    </View>
  );
}

export function ResultMetrics({
  metrics,
  ink,
  surface,
}: {
  metrics: readonly ResultMetric[];
  ink: string;
  surface: string;
}) {
  return (
    <View style={styles.metrics} accessibilityLiveRegion="polite">
      {metrics.map((metric) => (
        <MetricCard key={metric.id} metric={metric} ink={ink} surface={surface} />
      ))}
    </View>
  );
}

function MetricRow({ metric }: { metric: ResultMetric }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.row, { borderBottomColor: colors.border }]}>
      <View style={styles.rowHeading}>
        <Text selectable style={[styles.rowLabel, { color: colors.text }]}>
          {metric.label}
        </Text>
        <Text selectable style={[styles.rowValue, { color: colors.text }]}>
          {metric.displayValue ?? displayValue(metric.value)}
          {metric.unit ? " " + metric.unit : ""}
        </Text>
      </View>
      {metric.detail ? (
        <Text selectable style={[styles.detail, { color: colors.muted }]}>
          {metric.detail}
        </Text>
      ) : null}
    </View>
  );
}

export function ResultDetails({ sections }: { sections: readonly ResultSection[] }) {
  const { colors } = useTheme();
  return (
    <View style={styles.sections}>
      {sections
        .filter((section) => section.metrics.length || section.notes.length)
        .map((section) => (
          <View key={section.id} style={styles.section}>
            <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.text }]}>
              {section.title}
            </Text>
            {section.metrics.map((metric) => (
              <MetricRow key={metric.id} metric={metric} />
            ))}
            {keyedContent(section.notes).map(({ key, value }) => (
              <Message key={key}>{value}</Message>
            ))}
          </View>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  metrics: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  card: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 160,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    gap: 6,
  },
  label: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  value: { fontSize: 30, lineHeight: 38, fontWeight: "700", fontVariant: ["tabular-nums"] },
  textValue: { fontSize: 22, lineHeight: 29, fontWeight: "700" },
  unit: { fontSize: 13, lineHeight: 18 },
  detail: { fontSize: 13, lineHeight: 19 },
  sections: { gap: 22 },
  section: { gap: 6 },
  sectionTitle: { fontSize: 15, fontWeight: "700", lineHeight: 21, marginBottom: 2 },
  row: { gap: 4, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth },
  rowHeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 14,
    rowGap: 4,
    alignItems: "baseline",
  },
  rowLabel: { flexGrow: 1, flexBasis: 140, fontSize: 14, lineHeight: 20 },
  rowValue: {
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
});
