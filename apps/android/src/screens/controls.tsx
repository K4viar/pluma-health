import { localCalendarDay } from "@pluma/shared/agenda-calendar";
import { useClinicalAlert } from "../clinical-alert";
import { useEffect, useState, type ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { formatDateTime } from "@pluma/shared/patient-display";
import { Icon, type IconName } from "../icons";
import { ScalePressable } from "../motion";
import { useTheme } from "../theme";
import { type ActivityKind } from "../activity";
import { FeedbackSlot, useSuccessNotice } from "../feedback";
import { Skeleton, type SkeletonFormat } from "../skeleton";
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
  skeleton = "list",
  skeletonRows,
  children,
}: {
  query: UseQueryResult<T>;
  /** Formato do conteúdo que vai chegar; "none" só quando não há formato conhecido. */
  skeleton?: SkeletonFormat | "none";
  skeletonRows?: number;
  children: (value: T) => ReactNode;
}) {
  if (query.isPending)
    return skeleton === "none" ? (
      <View accessibilityLiveRegion="polite" style={styles.loadingBox} />
    ) : (
      <Skeleton format={skeleton} rows={skeletonRows} />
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
  holdToConfirm,
  variant,
  size = "md",
  icon,
  activity = "upload",
  successLabel,
}: {
  label: string;
  run: () => Promise<T>;
  done?: (result: T) => void;
  disabled?: boolean;
  confirm?: string | undefined;
  /** Hold layer inside the confirmation, for routine non-clinical deletion. */
  holdToConfirm?: boolean | undefined;
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  icon?: IconName | undefined;
  activity?: ActivityKind | undefined;
  /** Confirmação curta com hora abaixo do botão (ex.: "Alterações salvas"). */
  successLabel?: string | undefined;
}) {
  const showAlert = useClinicalAlert();
  const cache = useQueryClient();
  const success = useSuccessNotice();
  const mutation = useMutation({
    mutationFn: run,
    onSuccess: () => {
      void cache.invalidateQueries();
    },
  });
  const submit = () =>
    mutation.mutate(undefined, {
      onSuccess: (result) => {
        if (successLabel) success.show(successLabel);
        done?.(result);
      },
    });
  return (
    <View style={styles.saveWrap}>
      <Action
        label={label}
        variant={variant}
        size={size}
        icon={icon}
        loading={mutation.isPending}
        activity={activity}
        disabled={disabled || mutation.isPending}
        onPress={() => {
          if (confirm)
            showAlert(
              label,
              confirm,
              [
                { text: "Cancelar", style: "cancel" },
                { text: label, style: holdToConfirm ? "destructive" : "default", onPress: submit },
              ],
              holdToConfirm ? { holdToConfirm: true } : undefined,
            );
          else submit();
        }}
      />
      {successLabel ? (
        <FeedbackSlot
          success={success.notice}
          error={mutation.error ? formatUserError(mutation.error) : null}
        />
      ) : mutation.error ? (
        <Banner tone="danger">{formatUserError(mutation.error)}</Banner>
      ) : null}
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
  disabled = false,
}: {
  values: ReadonlyArray<readonly [T, string]>;
  value: T;
  change: (value: T) => void;
  label: string;
  variant?: "chips" | "segmented";
  scroll?: boolean;
  disabled?: boolean;
}) {
  if (variant === "segmented" && values.length >= 2 && values.length <= 4) {
    return (
      <SegmentedControl
        label={label}
        options={values}
        value={value}
        onChange={change}
        disabled={disabled}
      />
    );
  }
  const content = values.map(([id, title]) => (
    <FilterChip
      key={id}
      label={title}
      active={value === id}
      disabled={disabled}
      onPress={() => change(id)}
    />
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

type RowProps = {
  title: string;
  detail?: string | undefined;
  avatar?: string | undefined;
  icon?: IconName | undefined;
  badge?: ReactNode | undefined;
  onPress?: (() => void) | undefined;
  accessibilityLabel?: string | undefined;
  last?: boolean | undefined;
};

function RowLayout({
  title,
  detail,
  avatar,
  icon,
  badge,
  stackBadge,
  onPress,
  accessibilityLabel,
  last,
}: RowProps & { stackBadge: boolean }) {
  const { colors } = useTheme();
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
      accessibilityLabel={accessibilityLabel}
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

function RowWithBadge(props: RowProps) {
  const { width } = useWindowDimensions();
  return <RowLayout {...props} stackBadge={width < 400} />;
}

export function Row(props: RowProps) {
  if (props.badge !== undefined && props.badge !== null) {
    return <RowWithBadge {...props} />;
  }
  return <RowLayout {...props} stackBadge={false} />;
}

/** Live search with a short debounce, shared by MedCalc, library and assistant. */
export function useLiveSearch() {
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(text.trim()), 250);
    return () => clearTimeout(timer);
  }, [text]);
  return { text, setText, search };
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
  return localCalendarDay(date);
}

export function dateTime(value: string) {
  return formatDateTime(value);
}

const styles = StyleSheet.create({
  loadingBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 20,
  },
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
