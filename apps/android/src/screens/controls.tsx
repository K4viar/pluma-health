import { useClinicalAlert } from "../clinical-alert";
import { useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { formatDateTime } from "@pluma/shared/patient-display";
import { Icon, type IconName } from "../icons";
import { ScalePressable } from "../motion";
import { useTheme } from "../theme";
import { ActivityIcon, type ActivityKind } from "../activity";
import {
  Action,
  Avatar,
  Banner,
  FilterChip,
  SegmentedControl,
  type ButtonSize,
  type ButtonVariant,
} from "../ui";

export function Load<T>({
  query,
  children,
}: {
  query: UseQueryResult<T>;
  children: (value: T) => ReactNode;
}) {
  const { colors } = useTheme();
  if (query.isPending)
    return (
      <View accessibilityLiveRegion="polite" style={styles.loadingBox}>
        <ActivityIcon kind="load" size={22} color={colors.primary} />
        <Text style={[styles.loadingText, { color: colors.muted }]}>Carregando…</Text>
      </View>
    );
  if (query.isError)
    return (
      <View style={styles.errorBox}>
        <Banner tone="danger">{formatUserError(query.error)}</Banner>
        <Action
          size="sm"
          variant="secondary"
          icon="rotate-ccw"
          label="Tentar novamente"
          onPress={() => void query.refetch()}
        />
      </View>
    );
  return children(query.data);
}

export function Save<T>({
  label,
  run,
  done,
  disabled,
  confirm,
  variant,
  size = "md",
  icon,
  activity = "upload",
}: {
  label: string;
  run: () => Promise<T>;
  done?: (result: T) => void;
  disabled?: boolean;
  confirm?: string | undefined;
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  icon?: IconName | undefined;
  activity?: ActivityKind | undefined;
}) {
  const showAlert = useClinicalAlert();
  const cache = useQueryClient();
  const mutation = useMutation({
    mutationFn: run,
    onSuccess: () => {
      void cache.invalidateQueries();
    },
  });
  const submit = () => mutation.mutate(undefined, done ? { onSuccess: done } : undefined);
  return (
    <View style={styles.saveWrap}>
      <Action
        label={mutation.isPending ? "Aguarde…" : label}
        variant={variant}
        size={size}
        icon={icon}
        loading={mutation.isPending}
        activity={activity}
        disabled={disabled || mutation.isPending}
        onPress={() => {
          if (confirm)
            showAlert(label, confirm, [
              { text: "Cancelar", style: "cancel" },
              { text: "Confirmar", onPress: submit },
            ]);
          else submit();
        }}
      />
      {mutation.error ? <Banner tone="danger">{formatUserError(mutation.error)}</Banner> : null}
    </View>
  );
}

export function Choices<T extends string>({
  values,
  value,
  change,
  label,
  variant = "chips",
  scroll,
}: {
  values: ReadonlyArray<readonly [T, string]>;
  value: T;
  change: (value: T) => void;
  label: string;
  variant?: "chips" | "segmented";
  scroll?: boolean;
}) {
  if (variant === "segmented" && values.length >= 2 && values.length <= 4) {
    return <SegmentedControl label={label} options={values} value={value} onChange={change} />;
  }
  const content = values.map(([id, title]) => (
    <FilterChip key={id} label={title} active={value === id} onPress={() => change(id)} />
  ));
  if (scroll) {
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={styles.scrollChoices}
        contentContainerStyle={styles.scrollWrap}
      >
        {content}
      </ScrollView>
    );
  }
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.wrap}>
      {content}
    </View>
  );
}

export function Row({
  title,
  detail,
  avatar,
  icon,
  badge,
  onPress,
  last,
}: {
  title: string;
  detail?: string | undefined;
  avatar?: string | undefined;
  icon?: IconName | undefined;
  badge?: ReactNode | undefined;
  onPress?: (() => void) | undefined;
  last?: boolean | undefined;
}) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const stackBadge = Boolean(badge) && width < 400;
  const body = (
    <View style={styles.rowInner}>
      {avatar ? (
        <Avatar name={avatar} size={38} />
      ) : icon ? (
        <View style={[styles.rowIcon, { backgroundColor: colors.surfaceSubtle }]}>
          <Icon name={icon} size={17} color={colors.primary} />
        </View>
      ) : null}
      <View style={styles.rowCopy}>
        <Text style={[styles.rowTitle, { color: colors.text }]}>{title}</Text>
        {detail ? <Text style={[styles.rowDetail, { color: colors.muted }]}>{detail}</Text> : null}
        {stackBadge ? <View style={styles.rowBadgeBelow}>{badge}</View> : null}
      </View>
      {badge && !stackBadge ? <View style={styles.rowTrailing}>{badge}</View> : null}
      {onPress ? <Icon name="chevron-right" size={17} color={colors.muted} /> : null}
    </View>
  );
  const borderStyle = last
    ? undefined
    : { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border };
  return onPress ? (
    <ScalePressable
      scaleTo={0.985}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        borderStyle,
        pressed && { backgroundColor: colors.surfaceSubtle },
      ]}
    >
      {body}
    </ScalePressable>
  ) : (
    <View style={[styles.row, borderStyle]}>{body}</View>
  );
}

export function useSubmittedSearch() {
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  return {
    text,
    setText: (next: string) => {
      setText(next);
      if (next === "") setSearch("");
    },
    search,
    submit: () => setSearch(text.trim()),
  };
}

export function localDay(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function dateTime(value: string) {
  return formatDateTime(value);
}

export function timeOfDay(value: string) {
  return new Date(value).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

const styles = StyleSheet.create({
  loadingBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 20,
  },
  loadingText: { fontSize: 13 },
  errorBox: { gap: 10 },
  saveWrap: { gap: 8 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  scrollChoices: { flexGrow: 0 },
  scrollWrap: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 },
  row: {
    paddingVertical: 11,
    paddingHorizontal: 4,
    minHeight: 48,
    justifyContent: "center",
    borderRadius: 8,
  },
  rowInner: { flexDirection: "row", alignItems: "center", gap: 12 },
  rowIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  rowCopy: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 15, fontWeight: "600" },
  rowDetail: { fontSize: 13, lineHeight: 18 },
  rowTrailing: { flexShrink: 0 },
  rowBadgeBelow: { alignSelf: "flex-start", marginTop: 4 },
});
