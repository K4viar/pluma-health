import {
  useCallback,
  useContext,
  useId,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type ComponentRef,
} from "react";
import {
  Animated,
  FlatList,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useAnimatedValue,
  useWindowDimensions,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon, type IconName } from "./icons";
import { layout, radius, spacing } from "@pluma/design-tokens";
import {
  AnimatedDialogCard,
  AnimatedEntrance,
  ScalePressable,
  motionDurations,
  motionEasings,
  useReducedMotion,
} from "./motion";
import { useTheme } from "./theme";
import { ActivityIcon, type ActivityKind } from "./activity";
import { ClinicalVisibility } from "./clinical-visibility";
import { useDialogHost, type DialogConfirmation } from "./dialog-host";
export { ClinicalVisibility } from "./clinical-visibility";

export type BadgeTone =
  "slate" | "green" | "amber" | "red" | "blue" | "accent" | "primary" | "sage" | "periwinkle";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "soft";
export type ButtonSize = "sm" | "md" | "lg";

export function BrandMark({
  size = "sm",
  subtitle,
  compact = false,
}: {
  size?: "sm" | "lg";
  subtitle?: string;
  compact?: boolean;
}) {
  const { colors } = useTheme();
  const box = size === "lg" ? 44 : compact ? 28 : 32;
  const iconSize = size === "lg" ? 22 : compact ? 15 : 17;
  return (
    <View style={[styles.brandRow, compact && styles.brandRowCompact]}>
      <View
        style={[
          styles.brandTile,
          {
            width: box,
            height: box,
            borderRadius: size === "lg" ? 10 : 6,
            backgroundColor: colors.primary,
          },
        ]}
      >
        <Icon name="pluma" size={iconSize} color={colors.primaryForeground} />
      </View>
      <View style={styles.brandCopy}>
        <Text
          numberOfLines={1}
          style={[
            size === "lg" ? styles.brandTitleLg : styles.brandTitleSm,
            compact && styles.brandTitleCompact,
            { color: colors.text },
          ]}
        >
          {compact ? "Pluma" : "Pluma Health"}
        </Text>
        {subtitle ? (
          <Text numberOfLines={1} style={[styles.brandSubtitle, { color: colors.muted }]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const avatarHonorifics = new Set(["dr", "dra", "prof", "profa", "enf", "sr", "sra"]);

function avatarInitials(name: string): string {
  const rawParts = name.trim().split(/\s+/u).filter(Boolean);
  const firstToken = (rawParts[0] ?? "").replace(/\.$/u, "").toLowerCase();
  const parts =
    rawParts.length > 1 && avatarHonorifics.has(firstToken) ? rawParts.slice(1) : rawParts;
  const first = parts[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1] ?? "") : "";
  return (
    `${Array.from(first)[0] ?? ""}${Array.from(last)[0] ?? ""}`.toLocaleUpperCase("pt-BR") || "?"
  );
}

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const { colors } = useTheme();
  const initials = avatarInitials(name);
  const tone = { bg: colors.surfaceSubtle, fg: colors.muted };
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[
        styles.avatar,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: tone.bg,
        },
      ]}
    >
      <Text
        style={[
          styles.avatarText,
          {
            color: tone.fg,
            fontSize: Math.max(11, Math.round(size * 0.34)),
          },
        ]}
      >
        {initials || "?"}
      </Text>
    </View>
  );
}

export function Badge({
  children,
  tone = "slate",
  icon,
  dot,
  activity,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  icon?: IconName;
  dot?: boolean;
  activity?: ActivityKind | undefined;
}) {
  const { colors } = useTheme();
  const map: Record<BadgeTone, { bg: string; fg: string; border?: string; dot?: string }> = {
    slate: { bg: colors.surfaceSubtle, fg: colors.muted, dot: colors.muted },
    green: {
      bg: colors.successSurface,
      fg: colors.successInk,
      border: colors.successBorder,
      dot: colors.success,
    },
    amber: {
      bg: colors.warningSurface,
      fg: colors.warningInk,
      border: colors.warningBorder,
      dot: colors.warning,
    },
    red: {
      bg: colors.dangerSurface,
      fg: colors.dangerInk,
      border: colors.dangerBorder,
      dot: colors.danger,
    },
    blue: {
      bg: colors.infoSurface,
      fg: colors.infoInk,
      border: colors.infoBorder,
      dot: colors.info,
    },
    accent: { bg: colors.accentSurface, fg: colors.accentInk, dot: colors.accent },
    primary: {
      bg: colors.primaryTint,
      fg: colors.primary,
      border: colors.primaryBorder,
      dot: colors.primary,
    },
    sage: { bg: colors.sageSurface, fg: colors.sageInk, dot: colors.primary },
    periwinkle: { bg: colors.periwinkleSurface, fg: colors.periwinkleInk, dot: colors.accent },
  };
  const spec = map[tone];
  return (
    <View
      style={[
        styles.badge,
        {
          backgroundColor: spec.bg,
          borderColor: spec.border ?? "transparent",
          borderWidth: spec.border ? 1 : 0,
        },
      ]}
    >
      {activity ? (
        <ActivityIcon kind={activity} size={14} color={spec.fg} />
      ) : dot ? (
        <View style={[styles.badgeDot, { backgroundColor: spec.dot ?? spec.fg }]} />
      ) : null}
      {icon ? <Icon name={icon} size={12} color={spec.fg} /> : null}
      <Text style={[styles.badgeText, { color: spec.fg }]}>{children}</Text>
    </View>
  );
}

function PageHeader({
  title,
  subtitle,
  icon,
  action,
  hideTitle,
}: {
  title: string;
  subtitle?: string | undefined;
  icon?: IconName | undefined;
  action?: ReactNode;
  hideTitle?: boolean | undefined;
}) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const stacked = Boolean(action) && (width < 640 || fontScale > 1.2);
  if (hideTitle && !subtitle && !action) return null;
  return (
    <View style={[styles.pageHeader, stacked && styles.pageHeaderStacked]}>
      <View style={[styles.pageHeaderLead, stacked && { flex: 0 }]}>
        {icon && !hideTitle ? <Icon name={icon} size={22} color={colors.muted} /> : null}
        <View style={styles.pageHeaderCopy}>
          {!hideTitle ? (
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
              {title}
            </Text>
          ) : null}
          {subtitle ? (
            <Text style={[styles.pageSubtitle, { color: colors.muted }]}>{subtitle}</Text>
          ) : null}
        </View>
      </View>
      {action ? (
        <View style={[styles.pageHeaderAction, stacked && { alignSelf: "flex-start" }]}>
          {action}
        </View>
      ) : null}
    </View>
  );
}

export function Screen({
  title,
  subtitle,
  icon,
  action,
  hideHeader,
  hideTitle,
  scrollRef,
  footer,
  children,
}: {
  title: string;
  subtitle?: string | undefined;
  icon?: IconName;
  action?: ReactNode;
  hideHeader?: boolean;
  hideTitle?: boolean;
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>;
  /** Fixo no rodapé, fora da rolagem (ex.: compositor do assistente, F-59). */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const scroll = (
    <ScrollView
      ref={scrollRef}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={styles.screen}
    >
      {!hideHeader ? (
        <PageHeader
          title={title}
          subtitle={subtitle}
          icon={icon}
          action={action}
          hideTitle={hideTitle}
        />
      ) : null}
      {children}
    </ScrollView>
  );
  if (!footer) return scroll;
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {scroll}
      <View
        style={[
          styles.screenFooter,
          {
            backgroundColor: colors.bg,
            borderTopColor: colors.border,
            paddingBottom: insets.bottom + spacing * 2,
          },
        ]}
      >
        {footer}
      </View>
    </View>
  );
}

/**
 * Virtualized screen backed by FlatList for long or paginated lists (MedCalc,
 * Pacientes, Auditoria) so low-RAM/low-CPU Android devices inflate only the
 * visible rows instead of the entire list tree.
 */
export function ListScreen<T>({
  title,
  subtitle,
  icon,
  action,
  hideHeader,
  hideTitle,
  header,
  listTitle,
  listDescription,
  listIcon,
  data,
  extraData,
  keyExtractor,
  renderItem,
  listBody,
  listFooter,
  footer,
  initialNumToRender = 12,
  maxToRenderPerBatch = 10,
}: {
  title: string;
  subtitle?: string | undefined;
  icon?: IconName;
  action?: ReactNode;
  hideHeader?: boolean;
  hideTitle?: boolean;
  header?: ReactNode;
  listTitle?: string | undefined;
  listDescription?: string | undefined;
  listIcon?: IconName | undefined;
  data: readonly T[];
  extraData?: unknown;
  keyExtractor: (item: T, index: number) => string;
  renderItem: (info: { item: T; index: number; last: boolean }) => ReactNode;
  listBody?: ReactNode;
  listFooter?: ReactNode;
  footer?: ReactNode;
  initialNumToRender?: number;
  maxToRenderPerBatch?: number;
}) {
  const { colors } = useTheme();
  const hasItems = data.length > 0;
  const renderListRow = useCallback(
    ({ item, index }: { item: T; index: number }) => (
      <View
        style={[
          styles.listCardRow,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        {renderItem({ item, index, last: index === data.length - 1 })}
      </View>
    ),
    [colors.border, colors.surface, data.length, renderItem],
  );
  const listHeader = (
    <View style={styles.listScreenHeader}>
      {!hideHeader ? (
        <PageHeader
          title={title}
          subtitle={subtitle}
          icon={icon}
          action={action}
          hideTitle={hideTitle}
        />
      ) : null}
      {header}
      {hasItems ? (
        <View
          style={[
            styles.listCardTop,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          {listTitle || listDescription ? (
            <SectionHeaderContent
              title={listTitle}
              description={listDescription}
              icon={listIcon}
              stacked={false}
            />
          ) : null}
        </View>
      ) : listBody !== undefined ? (
        <Section title={listTitle} description={listDescription} icon={listIcon}>
          {listBody}
        </Section>
      ) : null}
    </View>
  );
  const listBottom = (
    <View>
      {hasItems ? (
        <View
          style={[
            styles.listCardBottom,
            listFooter ? styles.listCardBottomWithFooter : undefined,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          {listFooter}
        </View>
      ) : null}
      {footer ? <View style={styles.listScreenOuterFooter}>{footer}</View> : null}
    </View>
  );
  return (
    <FlatList
      data={data}
      extraData={extraData}
      keyExtractor={keyExtractor}
      renderItem={renderListRow}
      ListHeaderComponent={listHeader}
      ListFooterComponent={listBottom}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      initialNumToRender={initialNumToRender}
      maxToRenderPerBatch={maxToRenderPerBatch}
      windowSize={5}
      removeClippedSubviews
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={styles.listScreen}
    />
  );
}

export function ConfirmationContent({
  confirmation,
  onFinish,
}: {
  confirmation: DialogConfirmation;
  onFinish: (button?: DialogConfirmation["buttons"][number]) => void;
}) {
  return (
    <>
      <Message>{confirmation.message}</Message>
      {confirmation.buttons.map((button) =>
        confirmation.options?.holdToConfirm && button.style !== "cancel" ? (
          <HoldAction
            key={`${button.style ?? "default"}:${button.text ?? "confirmar"}`}
            label={`Segure para ${(button.text ?? "confirmar").toLocaleLowerCase("pt-BR")}`}
            onConfirm={() => onFinish(button)}
          />
        ) : (
          <Action
            key={`${button.style ?? "default"}:${button.text ?? "Fechar"}`}
            label={button.text ?? "Fechar"}
            variant={
              button.style === "cancel"
                ? "secondary"
                : button.style === "destructive"
                  ? "danger"
                  : "primary"
            }
            onPress={() => onFinish(button)}
          />
        ),
      )}
    </>
  );
}

export function ModalConfirmationHost({
  backgroundColor,
  active = true,
}: {
  backgroundColor?: string;
  active?: boolean;
}) {
  const { colors } = useTheme();
  const hostId = useId();
  const { confirmation, finish } = useDialogHost(hostId, active);
  if (!confirmation || !finish) return null;
  return (
    <View
      accessibilityViewIsModal
      style={[
        styles.confirmationOverlay,
        { backgroundColor: backgroundColor ?? colors.surfaceElevated },
      ]}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.confirmationOverlayContent}
      >
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
          {confirmation.title}
        </Text>
        <ConfirmationContent confirmation={confirmation} onFinish={finish} />
      </ScrollView>
    </View>
  );
}

export function Dialog({
  title,
  subtitle,
  onClose,
  children,
  footer,
  confirmationHost = true,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  confirmationHost?: boolean;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const visible = useContext(ClinicalVisibility);
  const hostId = useId();
  const { confirmation, finish } = useDialogHost(hostId, confirmationHost);
  const close = () => {
    if (!visible) return;
    if (confirmation) finish?.();
    else if (Keyboard.isVisible()) Keyboard.dismiss();
    else onClose();
  };
  return (
    <Modal
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={close}
    >
      <View
        collapsable={false}
        pointerEvents={visible ? "auto" : "none"}
        importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
        style={[
          styles.dialogOverlay,
          {
            opacity: visible ? 1 : 0,
            backgroundColor: colors.backdrop,
            paddingTop: insets.top + 12,
            paddingBottom: insets.bottom + 12,
          },
        ]}
      >
        <AnimatedDialogCard
          style={[
            styles.dialogCard,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
          ]}
        >
          <View style={[styles.dialogHeader, { borderBottomColor: colors.border }]}>
            <View style={styles.dialogHeaderText}>
              <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
                {confirmation ? confirmation.title : title}
              </Text>
              {subtitle && !confirmation ? (
                <Text style={[styles.sectionDescription, { color: colors.muted }]}>{subtitle}</Text>
              ) : null}
            </View>
            <IconButton
              icon="x"
              label="Fechar"
              onPress={() => (confirmation ? finish?.() : onClose())}
            />
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={[styles.dialogScroll, { backgroundColor: colors.surfaceElevated }]}
            contentContainerStyle={styles.dialogContent}
          >
            {confirmation && finish ? (
              <ConfirmationContent confirmation={confirmation} onFinish={finish} />
            ) : null}
            <View
              accessibilityElementsHidden={Boolean(confirmation)}
              importantForAccessibility={confirmation ? "no-hide-descendants" : "auto"}
              style={[styles.dialogBody, confirmation ? styles.hidden : undefined]}
            >
              {children}
            </View>
          </ScrollView>
          {footer ? (
            <View
              accessibilityElementsHidden={Boolean(confirmation)}
              importantForAccessibility={confirmation ? "no-hide-descendants" : "auto"}
              style={[
                styles.dialogFooter,
                { borderTopColor: colors.border },
                confirmation ? styles.hidden : undefined,
              ]}
            >
              {footer}
            </View>
          ) : null}
        </AnimatedDialogCard>
      </View>
      {!visible && (
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            backgroundColor: colors.bg,
          }}
        >
          <Message>Conferindo o acesso à clínica…</Message>
        </View>
      )}
    </Modal>
  );
}

export function SelectField<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: ReadonlyArray<readonly [T, string]>;
  value: T;
  onChange: (next: T) => void;
  disabled?: boolean | undefined;
}) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const open = expanded && !disabled;
  const selected = options.find(([id]) => id === value)?.[1] ?? "Selecionar";
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
      <Pressable
        accessibilityRole="combobox"
        accessibilityLabel={label + ": " + selected}
        accessibilityState={{ expanded: open, disabled: Boolean(disabled) }}
        disabled={disabled}
        onPress={() => setExpanded((current) => !current)}
        style={({ pressed }) => [
          styles.selectInput,
          {
            backgroundColor: pressed ? colors.surfaceSubtle : colors.surface,
            borderColor: open ? colors.primary : colors.borderStrong,
            opacity: disabled ? 0.6 : 1,
          },
        ]}
      >
        <Text style={[styles.selectText, { color: colors.text }]}>{selected}</Text>
        <View style={open ? styles.selectChevronExpanded : styles.selectChevron}>
          <Icon name="chevron-right" size={16} color={colors.muted} />
        </View>
      </Pressable>
      {open ? (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={label}
          style={styles.selectOptions}
        >
          {options.map(([id, title]) => (
            <Pressable
              key={id}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityLabel={title}
              accessibilityState={{ checked: value === id, disabled: Boolean(disabled) }}
              onPress={() => {
                onChange(id);
                setExpanded(false);
              }}
              style={({ pressed }) => [
                styles.selectOption,
                {
                  backgroundColor:
                    value === id
                      ? colors.primaryTint
                      : pressed
                        ? colors.surfaceSubtle
                        : colors.surface,
                  borderColor: value === id ? colors.primaryBorder : colors.border,
                },
              ]}
            >
              <Text
                style={[styles.selectText, { color: value === id ? colors.primary : colors.text }]}
              >
                {title}
              </Text>
              {value === id && <Icon name="check" size={18} color={colors.primary} />}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function AuthFrame({
  icon,
  title,
  subtitle = "Pluma Health · Prontuário local criptografado",
  origin,
  footer,
  children,
}: {
  icon: IconName;
  title: string;
  subtitle?: string;
  origin?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      style={{ flex: 1, backgroundColor: colors.bg }}
      contentContainerStyle={styles.authScroll}
    >
      <View style={styles.authInner}>
        <AnimatedEntrance
          variant="card"
          style={[
            styles.authCard,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
              shadowColor: colors.shadowColor,
              elevation: 0,
            },
          ]}
        >
          <View style={styles.authHeader}>
            <View style={[styles.authIconTile, { backgroundColor: colors.primary }]}>
              <Icon name={icon} size={22} color={colors.primaryForeground} />
            </View>
            <View style={styles.authTitles}>
              <Text accessibilityRole="header" style={[styles.authTitle, { color: colors.text }]}>
                {title}
              </Text>
              <Text style={[styles.authSubtitle, { color: colors.muted }]}>{subtitle}</Text>
            </View>
            {origin ? (
              <View style={styles.originRow}>
                <Badge tone="slate" icon="link-2">
                  {origin}
                </Badge>
              </View>
            ) : null}
          </View>
          <View style={styles.authBody}>{children}</View>
        </AnimatedEntrance>
        {footer ? <View style={styles.authFooter}>{footer}</View> : null}
      </View>
    </ScrollView>
  );
}

function SectionHeaderContent({
  title,
  description,
  icon,
  action,
  stacked,
}: {
  title?: string | undefined;
  description?: string | undefined;
  icon?: IconName | undefined;
  action?: ReactNode;
  stacked: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.sectionHeader, stacked && styles.pageHeaderStacked]}>
      <View style={[styles.sectionHeaderLeft, stacked && { flex: 0 }]}>
        {icon ? <Icon name={icon} size={17} color={colors.muted} /> : null}
        <View style={styles.sectionHeaderCopy}>
          {title ? (
            <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>
              {title}
            </Text>
          ) : null}
          {description ? (
            <Text style={[styles.sectionDescription, { color: colors.muted }]}>{description}</Text>
          ) : null}
        </View>
      </View>
      {action ? <View style={styles.sectionHeaderAction}>{action}</View> : null}
    </View>
  );
}

function SectionHeaderWithAction(props: {
  title?: string | undefined;
  description?: string | undefined;
  icon?: IconName | undefined;
  action: ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  return <SectionHeaderContent {...props} stacked={width < 640 || fontScale > 1.2} />;
}

export function Section({
  title,
  description,
  icon,
  action,
  subtle,
  style,
  onPress,
  accessibilityLabel,
  children,
}: {
  title?: string | undefined;
  description?: string | undefined;
  icon?: IconName | undefined;
  action?: ReactNode;
  subtle?: boolean;
  style?: StyleProp<ViewStyle>;
  onPress?: (() => void) | undefined;
  accessibilityLabel?: string | undefined;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const cardStyle = [
    subtle ? styles.cardSubtle : styles.card,
    {
      backgroundColor: subtle ? colors.surfaceSubtle : colors.surface,
      borderColor: colors.border,
      shadowColor: colors.shadowColor,
      elevation: 0,
    },
    style,
  ];
  const header =
    title || description || action ? (
      action ? (
        <SectionHeaderWithAction
          title={title}
          description={description}
          icon={icon}
          action={action}
        />
      ) : (
        <SectionHeaderContent title={title} description={description} icon={icon} stacked={false} />
      )
    ) : null;
  // Keep a stable View root with children as a sibling of the pressable header
  // so toggling `onPress` never unmounts nested editors or local drafts.
  return (
    <View style={cardStyle}>
      {header ? (
        onPress ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel ?? title}
            onPress={onPress}
            style={({ pressed }) => [
              { borderRadius: 8 },
              pressed && { backgroundColor: colors.surfaceSubtle },
            ]}
          >
            {header}
          </Pressable>
        ) : (
          header
        )
      ) : null}
      {!header && onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          onPress={onPress}
          style={({ pressed }) => [pressed && { backgroundColor: colors.surfaceSubtle }]}
        >
          {children}
        </Pressable>
      ) : (
        children
      )}
    </View>
  );
}

export function Action({
  label,
  onPress,
  disabled,
  secondary,
  variant,
  size = "md",
  icon,
  loading,
  activity = "process",
  fullWidth,
  style,
  checked,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean | undefined;
  secondary?: boolean | undefined;
  variant?: ButtonVariant | undefined;
  size?: ButtonSize | undefined;
  icon?: IconName | undefined;
  loading?: boolean | undefined;
  activity?: ActivityKind | undefined;
  fullWidth?: boolean | undefined;
  style?: StyleProp<ViewStyle> | undefined;
  checked?: boolean | undefined;
}) {
  const { colors, dark } = useTheme();
  const resolved: ButtonVariant = variant ?? (secondary ? "secondary" : "primary");
  const paletteMap: Record<
    ButtonVariant,
    { bg: string; bgPressed: string; border: string; fg: string; borderWidth: number }
  > = {
    primary: {
      bg: colors.primary,
      bgPressed: colors.primaryHover,
      border: colors.primary,
      fg: colors.primaryForeground,
      borderWidth: 1,
    },
    secondary: {
      bg: colors.surface,
      bgPressed: colors.surfaceSubtle,
      border: colors.borderStrong,
      fg: colors.text,
      borderWidth: 1,
    },
    soft: {
      bg: colors.primaryTint,
      bgPressed: colors.primaryBorder,
      border: colors.primaryBorder,
      fg: colors.primary,
      borderWidth: 1,
    },
    ghost: {
      bg: "transparent",
      bgPressed: colors.surfaceSubtle,
      border: "transparent",
      fg: colors.text,
      borderWidth: 0,
    },
    danger: {
      bg: colors.dangerSurface,
      bgPressed: colors.dangerBorder,
      border: colors.dangerBorder,
      fg: colors.dangerInk,
      borderWidth: 1,
    },
  };
  const spec = paletteMap[resolved];
  const sizeSpec = {
    sm: { minHeight: 44, paddingHorizontal: 10, paddingVertical: 8, fontSize: 12, icon: 15 },
    md: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14, icon: 16 },
    lg: { minHeight: 48, paddingHorizontal: 18, paddingVertical: 12, fontSize: 15, icon: 17 },
  }[size];
  const isDisabled = Boolean(disabled || loading);
  const darkDisabledPrimary = isDisabled && dark && resolved === "primary";
  const fg = darkDisabledPrimary ? colors.muted : spec.fg;

  return (
    <ScalePressable
      scaleTo={0.975}
      containerStyle={[styles.actionContainer, fullWidth && styles.fullWidth]}
      accessibilityRole={checked === undefined ? "button" : "checkbox"}
      accessibilityLabel={label}
      accessibilityState={{
        disabled: isDisabled,
        busy: Boolean(loading),
        ...(checked === undefined ? {} : { checked }),
      }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          minHeight: sizeSpec.minHeight,
          paddingHorizontal: sizeSpec.paddingHorizontal,
          paddingVertical: sizeSpec.paddingVertical,
          backgroundColor: darkDisabledPrimary
            ? colors.surfaceSubtle
            : pressed
              ? spec.bgPressed
              : spec.bg,
          borderColor: darkDisabledPrimary ? colors.borderStrong : spec.border,
          borderWidth: spec.borderWidth,
          opacity: isDisabled && !darkDisabledPrimary ? (resolved === "soft" ? 0.85 : 0.58) : 1,
        },
        fullWidth && styles.fullWidth,
        style,
      ]}
    >
      {loading ? (
        <ActivityIcon kind={activity} size={sizeSpec.icon + 2} color={fg} />
      ) : checked ? (
        <Icon name="check" size={sizeSpec.icon} color={fg} />
      ) : icon ? (
        <Icon name={icon} size={sizeSpec.icon} color={fg} />
      ) : null}
      <Text style={[styles.buttonText, { color: fg, fontSize: sizeSpec.fontSize }]}>{label}</Text>
    </ScalePressable>
  );
}

/**
 * Hold to delete (details #2), Android equivalent: press and hold fills the
 * button over one second; releasing early cancels and the fill recedes.
 * Extra friction inside an existing confirmation, never a replacement for
 * confirming an irreversible clinical action.
 */
function HoldAction({
  label,
  onConfirm,
  disabled,
}: {
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const progress = useAnimatedValue(0);
  const animation = useRef<Animated.CompositeAnimation | null>(null);
  useEffect(() => () => animation.current?.stop(), []);
  const start = () => {
    if (disabled) return;
    animation.current?.stop();
    const timing = Animated.timing(progress, {
      toValue: 1,
      duration: 1000,
      easing: motionEasings.standard,
      useNativeDriver: false,
    });
    animation.current = timing;
    timing.start(({ finished }) => {
      if (finished) {
        progress.setValue(0);
        onConfirm();
      }
    });
  };
  const cancel = () => {
    animation.current?.stop();
    if (reduced) progress.setValue(0);
    else
      Animated.timing(progress, {
        toValue: 0,
        duration: 150,
        easing: motionEasings.exit,
        useNativeDriver: false,
      }).start();
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Pressione e segure por um segundo para confirmar. Soltar antes cancela."
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPressIn={start}
      onPressOut={cancel}
      style={[
        styles.holdButton,
        { backgroundColor: colors.dangerSurface, borderColor: colors.dangerBorder },
      ]}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          styles.holdFill,
          {
            backgroundColor: colors.dangerBorder,
            width: progress.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] }),
          },
        ]}
      />
      <Text style={[styles.buttonText, { color: colors.dangerInk }]}>{label}</Text>
    </Pressable>
  );
}

export function IconButton({
  icon,
  label,
  onPress,
  disabled,
  variant = "ghost",
  size = 44,
  iconSize = 19,
  badgeDot,
  active,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: "ghost" | "secondary" | "primary" | "soft";
  size?: number;
  iconSize?: number;
  badgeDot?: boolean;
  active?: boolean;
}) {
  const { colors } = useTheme();
  const bg =
    variant === "primary"
      ? colors.primary
      : variant === "soft" || active
        ? colors.primaryTint
        : variant === "secondary"
          ? colors.surface
          : "transparent";
  const fg =
    variant === "primary"
      ? colors.primaryForeground
      : variant === "soft" || active
        ? colors.primary
        : colors.text;
  const borderColor = variant === "secondary" ? colors.borderStrong : "transparent";
  const pad = size < 44 ? Math.ceil((44 - size) / 2) : 0;
  return (
    <ScalePressable
      scaleTo={0.92}
      hitSlop={pad}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled), selected: Boolean(active) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.iconButton,
        {
          width: size,
          height: size,
          backgroundColor: pressed
            ? variant === "primary"
              ? colors.primaryHover
              : colors.surfaceSubtle
            : bg,
          borderColor,
          borderWidth: variant === "secondary" ? 1 : 0,
          opacity: disabled ? 0.55 : 1,
        },
      ]}
    >
      <Icon name={icon} size={iconSize} color={fg} />
      {badgeDot ? (
        <View
          style={[
            styles.iconBadgeDot,
            { backgroundColor: colors.danger, borderColor: colors.surface },
          ]}
        />
      ) : null}
    </ScalePressable>
  );
}

export function ActionRow({
  children,
  spread,
  style,
}: {
  children: ReactNode;
  spread?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.actionRow, spread && styles.actionRowSpread, style]}>{children}</View>
  );
}

export function Field({
  label,
  helper,
  error,
  icon,
  ...props
}: TextInputProps & {
  label: string;
  helper?: string | undefined;
  error?: string | undefined;
  icon?: IconName | undefined;
}) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  const borderColor = error ? colors.danger : focused ? colors.primary : colors.borderStrong;
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
      <View
        style={[
          styles.inputWrap,
          props.multiline && styles.inputWrapMultiline,
          {
            borderColor,
            borderWidth: focused || Boolean(error) ? 1.5 : 1,
            backgroundColor: props.editable === false ? colors.surfaceSubtle : colors.surface,
          },
        ]}
      >
        {icon ? (
          <View style={styles.inputIcon}>
            <Icon name={icon} size={17} color={focused ? colors.primary : colors.muted} />
          </View>
        ) : null}
        <TextInput
          accessibilityLabel={label}
          importantForAutofill="no"
          autoCorrect={false}
          placeholderTextColor={colors.muted}
          {...props}
          onFocus={(event) => {
            setFocused(true);
            props.onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            props.onBlur?.(event);
          }}
          style={[
            styles.input,
            props.multiline && styles.inputMultiline,
            { color: colors.text },
            props.style,
          ]}
        />
      </View>
      {helper && !error ? (
        <Text style={[styles.helperText, { color: colors.muted }]}>{helper}</Text>
      ) : null}
      {error ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.helperText, { color: colors.dangerInk }]}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export function SearchField({
  label,
  value,
  onChangeText,
  placeholder,
  onSubmitEditing,
  maxLength,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  onSubmitEditing?: () => void;
  maxLength?: number;
}) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View
      style={[
        styles.searchWrap,
        {
          backgroundColor: colors.surface,
          borderColor: focused ? colors.primary : colors.borderStrong,
          borderWidth: focused ? 1.5 : 1,
        },
      ]}
    >
      <Icon name="search" size={17} color={focused ? colors.primary : colors.muted} />
      <TextInput
        accessibilityLabel={label}
        importantForAutofill="no"
        autoCorrect={false}
        returnKeyType="search"
        placeholder={placeholder ?? `${label}…`}
        placeholderTextColor={colors.muted}
        value={value}
        maxLength={maxLength}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmitEditing}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[styles.searchInput, { color: colors.text }]}
      />
      {value.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Limpar busca"
          onPress={() => onChangeText("")}
          hitSlop={10}
          style={styles.searchClear}
        >
          <Icon name="x" size={15} color={colors.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function Banner({
  tone = "info",
  title,
  icon,
  children,
}: {
  tone?: "info" | "success" | "warning" | "danger";
  title?: string;
  icon?: IconName;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const map = {
    info: {
      bg: colors.infoSurface,
      border: colors.infoBorder,
      fg: colors.infoInk,
      defaultIcon: "shield" as IconName,
    },
    success: {
      bg: colors.successSurface,
      border: colors.successBorder,
      fg: colors.successInk,
      defaultIcon: "circle-check" as IconName,
    },
    warning: {
      bg: colors.warningSurface,
      border: colors.warningBorder,
      fg: colors.warningInk,
      defaultIcon: "triangle-alert" as IconName,
    },
    danger: {
      bg: colors.dangerSurface,
      border: colors.dangerBorder,
      fg: colors.dangerInk,
      defaultIcon: "triangle-alert" as IconName,
    },
  }[tone];
  return (
    <AnimatedEntrance variant="surface" style={styles.bannerWrap}>
      <View
        accessibilityLiveRegion={tone === "danger" || tone === "warning" ? "polite" : "none"}
        style={[styles.banner, { backgroundColor: map.bg, borderColor: map.border }]}
      >
        <View style={styles.bannerIcon}>
          <Icon name={icon ?? map.defaultIcon} size={16} color={map.fg} />
        </View>
        <View style={styles.bannerCopy}>
          {title ? <Text style={[styles.bannerTitle, { color: map.fg }]}>{title}</Text> : null}
          {typeof children === "string" || typeof children === "number" ? (
            <Text selectable style={[styles.bannerText, { color: map.fg }]}>
              {children}
            </Text>
          ) : (
            children
          )}
        </View>
      </View>
    </AnimatedEntrance>
  );
}

export function Message({
  children,
  error,
  muted,
  mono,
  strong,
  activity,
  lines,
}: {
  children: ReactNode;
  error?: boolean | undefined;
  muted?: boolean | undefined;
  mono?: boolean | undefined;
  strong?: boolean | undefined;
  activity?: ActivityKind | undefined;
  lines?: number | undefined;
}) {
  const { colors } = useTheme();
  if (error) return <Banner tone="danger">{children}</Banner>;
  const text = (
    <Text
      selectable
      numberOfLines={lines}
      style={[
        styles.message,
        {
          color: muted ? colors.muted : colors.text,
          fontWeight: strong ? "600" : "400",
          fontFamily: mono ? "monospace" : undefined,
        },
      ]}
    >
      {children}
    </Text>
  );
  return activity ? (
    <View
      accessibilityLiveRegion="polite"
      style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
    >
      <ActivityIcon kind={activity} color={muted ? colors.muted : colors.primary} />
      <View style={{ flex: 1, minWidth: 0 }}>{text}</View>
    </View>
  ) : (
    text
  );
}

export function EmptyState({
  title,
  children,
  action,
}: {
  /** Aceito por compatibilidade; estado vazio é frase + ação, sem tile (F-44). */
  icon?: IconName;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.emptyState,
        {
          backgroundColor: colors.surfaceSubtle,
          borderColor: colors.border,
        },
      ]}
    >
      {title ? <Text style={[styles.emptyTitle, { color: colors.text }]}>{title}</Text> : null}
      {typeof children === "string" ? (
        <Text style={[styles.emptyText, { color: colors.muted }]}>{children}</Text>
      ) : (
        children
      )}
      {action ? <View style={styles.emptyAction}>{action}</View> : null}
    </View>
  );
}

export function SwitchRow({
  label,
  description,
  value,
  onValueChange,
  disabled,
}: {
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const thumbX = useAnimatedValue(value ? 18 : 2);
  const initialized = useRef(false);

  useEffect(() => {
    const target = value ? 18 : 2;
    if (!initialized.current || reduced) {
      initialized.current = true;
      thumbX.setValue(target);
      return undefined;
    }
    const animation = Animated.spring(thumbX, {
      toValue: target,
      speed: 24,
      bounciness: 4,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [value, reduced, thumbX]);

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      style={({ pressed }) => [
        styles.switchRow,
        {
          borderColor: colors.border,
          backgroundColor: pressed ? colors.surfaceSubtle : "transparent",
          opacity: disabled ? 0.6 : 1,
        },
      ]}
    >
      <View style={styles.switchCopy}>
        <Text style={[styles.switchLabel, { color: colors.text }]}>{label}</Text>
        {description ? (
          <Text style={[styles.switchDescription, { color: colors.muted }]}>{description}</Text>
        ) : null}
      </View>
      <View
        style={[
          styles.switchTrack,
          { backgroundColor: value ? colors.primary : colors.borderStrong },
        ]}
      >
        <Animated.View
          style={[
            styles.switchThumb,
            {
              backgroundColor: colors.primaryForeground,
              transform: [{ translateX: thumbX }],
            },
          ]}
        />
      </View>
    </Pressable>
  );
}

export function TabBar<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: ReadonlyArray<{ id: T; label: string; icon?: IconName; count?: number }>;
  value: T;
  onChange: (next: T) => void;
  label: string;
}) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  // Sliding underline (details #21): measured per tab, animated transform.
  const [layouts, setLayouts] = useState<Record<string, { x: number; width: number }>>({});
  const indicatorX = useAnimatedValue(0);
  const indicatorWidth = useAnimatedValue(0);
  const initialized = useRef(false);
  const activeLayout = layouts[value];
  useEffect(() => {
    if (!activeLayout) return undefined;
    if (!initialized.current || reduced) {
      initialized.current = true;
      indicatorX.setValue(activeLayout.x);
      indicatorWidth.setValue(activeLayout.width);
      return undefined;
    }
    const animations = [
      Animated.timing(indicatorX, {
        toValue: activeLayout.x,
        duration: motionDurations.tabs,
        easing: motionEasings.enter,
        useNativeDriver: false,
      }),
      Animated.timing(indicatorWidth, {
        toValue: activeLayout.width,
        duration: motionDurations.tabs,
        easing: motionEasings.enter,
        useNativeDriver: false,
      }),
    ];
    animations.forEach((animation) => animation.start());
    return () => animations.forEach((animation) => animation.stop());
  }, [activeLayout, reduced, indicatorX, indicatorWidth]);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={[styles.tabBarScroll, { borderBottomColor: colors.border }]}
      contentContainerStyle={styles.tabBarContent}
    >
      {activeLayout ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.tabIndicator,
            {
              backgroundColor: colors.primary,
              width: indicatorWidth,
              transform: [{ translateX: indicatorX }],
            },
          ]}
        />
      ) : null}
      {tabs.map((tab) => {
        const selected = tab.id === value;
        return (
          <Pressable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(tab.id)}
            onLayout={(event) => {
              const { x, width } = event.nativeEvent.layout;
              setLayouts((current) =>
                current[tab.id]?.x === x && current[tab.id]?.width === width
                  ? current
                  : { ...current, [tab.id]: { x, width } },
              );
            }}
            style={styles.tabItem}
          >
            {tab.icon ? (
              <Icon name={tab.icon} size={15} color={selected ? colors.primary : colors.muted} />
            ) : null}
            <Text
              style={[
                styles.tabLabel,
                {
                  color: selected ? colors.primary : colors.muted,
                  fontWeight: selected ? "600" : "500",
                },
              ]}
            >
              {tab.label}
            </Text>
            {tab.count !== undefined ? (
              <View
                style={[
                  styles.tabCount,
                  { backgroundColor: selected ? colors.primaryTint : colors.surfaceSubtle },
                ]}
              >
                <Text
                  style={[styles.tabCountText, { color: selected ? colors.primary : colors.muted }]}
                >
                  {tab.count}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  disabled = false,
}: {
  options: ReadonlyArray<readonly [T, string]>;
  value: T;
  onChange: (next: T) => void;
  label: string;
  disabled?: boolean;
}) {
  const { colors, dark } = useTheme();
  const reduced = useReducedMotion();
  const [trackWidth, setTrackWidth] = useState(0);
  const indicatorX = useAnimatedValue(0);
  const initialized = useRef(false);
  const activeIndex = Math.max(
    0,
    options.findIndex(([id]) => id === value),
  );
  const segmentWidth = options.length > 0 ? trackWidth / options.length : 0;

  useEffect(() => {
    if (segmentWidth <= 0) return undefined;
    const target = activeIndex * segmentWidth;
    if (!initialized.current || reduced) {
      initialized.current = true;
      indicatorX.setValue(target);
      return undefined;
    }
    const animation = Animated.timing(indicatorX, {
      toValue: target,
      duration: motionDurations.tabs,
      easing: motionEasings.enter,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [activeIndex, segmentWidth, reduced, indicatorX]);

  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[
        styles.segmentedWrap,
        { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
      ]}
    >
      <View
        style={styles.segmentedTrack}
        onLayout={(event) => setTrackWidth(event.nativeEvent.layout.width)}
      >
        {segmentWidth > 0 ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.segmentedIndicator,
              {
                width: segmentWidth,
                backgroundColor: colors.surfaceElevated,
                shadowColor: colors.shadowColor,
                elevation: dark ? 0 : 1,
                transform: [{ translateX: indicatorX }],
              },
            ]}
          />
        ) : null}
        {options.map(([id, title]) => {
          const active = id === value;
          return (
            <Pressable
              key={id}
              accessibilityRole="radio"
              accessibilityState={{ checked: active, disabled }}
              disabled={disabled}
              onPress={() => onChange(id)}
              style={[
                styles.segmentedItem,
                segmentWidth === 0 &&
                  active && {
                    backgroundColor: colors.surfaceElevated,
                    shadowColor: colors.shadowColor,
                    elevation: dark ? 0 : 1,
                  },
              ]}
            >
              <Text
                style={[
                  styles.segmentedLabel,
                  {
                    color: active ? colors.text : colors.muted,
                    fontWeight: active ? "600" : "500",
                  },
                ]}
              >
                {title}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function FilterChip({
  label,
  active,
  count,
  icon,
  tone,
  onPress,
  disabled = false,
}: {
  label: string;
  active: boolean;
  count?: number;
  icon?: IconName;
  tone?: "sage" | "blue" | "rose" | "amber";
  onPress: () => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const toneSurface =
    tone === "blue"
      ? colors.infoSurface
      : tone === "rose"
        ? colors.dangerSurface
        : tone === "amber"
          ? colors.warningSurface
          : tone === "sage"
            ? colors.successSurface
            : colors.surfaceSubtle;
  const bg = active ? colors.primaryTint : toneSurface;
  const borderColor = active ? colors.primaryBorder : colors.border;
  const fg = active ? colors.primary : tone ? colors.text : colors.muted;
  return (
    <ScalePressable
      scaleTo={0.96}
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: pressed ? colors.primaryTint : bg,
          borderColor,
        },
      ]}
    >
      {icon ? <Icon name={icon} size={14} color={fg} /> : null}
      <Text style={[styles.chipText, { color: fg, fontWeight: active ? "600" : "500" }]}>
        {label}
      </Text>
      {count !== undefined ? <Text style={[styles.chipCount, { color: fg }]}>{count}</Text> : null}
    </ScalePressable>
  );
}

export function Divider() {
  const { colors } = useTheme();
  return <View style={[styles.divider, { backgroundColor: colors.border }]} />;
}

const styles = StyleSheet.create({
  screen: {
    paddingHorizontal: layout.pageGutter,
    paddingTop: spacing * 3,
    paddingBottom: spacing * 7,
    gap: spacing * 3,
    flexGrow: 1,
    width: "100%",
    maxWidth: 1080,
    alignSelf: "center",
  },
  listScreen: {
    paddingHorizontal: layout.pageGutter,
    paddingTop: spacing * 3,
    paddingBottom: spacing * 7,
    flexGrow: 1,
    width: "100%",
    maxWidth: 1080,
    alignSelf: "center",
  },
  listScreenHeader: { gap: spacing * 3 },
  listCardTop: {
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 6,
  },
  listCardRow: {
    borderLeftWidth: 1,
    borderRightWidth: 1,
    paddingHorizontal: 12,
  },
  listCardBottom: {
    borderBottomLeftRadius: radius.card,
    borderBottomRightRadius: radius.card,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    paddingHorizontal: 12,
    paddingBottom: 12,
  },
  listCardBottomWithFooter: { paddingTop: 8, gap: 8 },
  listScreenOuterFooter: { marginTop: spacing * 3, gap: spacing * 3 },
  screenFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: layout.pageGutter,
    paddingTop: spacing * 2,
    width: "100%",
    maxWidth: 1080,
    alignSelf: "center",
  },
  pageHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  pageHeaderStacked: { flexDirection: "column", alignItems: "stretch" },
  pageHeaderLead: { flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 0 },
  pageHeaderCopy: { flex: 1, minWidth: 0, gap: 2 },
  pageHeaderAction: { flexShrink: 0 },
  title: { fontSize: 24, fontWeight: "600", letterSpacing: -0.5 },
  pageSubtitle: { fontSize: 14, lineHeight: 20 },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 10, minWidth: 0, flexShrink: 1 },
  brandRowCompact: { gap: 6 },
  brandTile: { alignItems: "center", justifyContent: "center", flexShrink: 0 },
  brandCopy: { minWidth: 0, flexShrink: 1 },
  brandTitleSm: { fontSize: 15, fontWeight: "700", letterSpacing: -0.3 },
  brandTitleCompact: { fontSize: 14 },
  brandTitleLg: { fontSize: 19, fontWeight: "700", letterSpacing: -0.4 },
  brandSubtitle: { fontSize: 12 },
  avatar: { alignItems: "center", justifyContent: "center", flexShrink: 0 },
  avatarText: { fontWeight: "700", letterSpacing: 0.2 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: radius.md,
    paddingHorizontal: 7,
    paddingVertical: 2,
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  badgeDot: { width: 6, height: 6, borderRadius: 3 },
  badgeText: { fontSize: 11, fontWeight: "500", flexShrink: 1, fontVariant: ["tabular-nums"] },
  selectInput: {
    minHeight: 44,
    borderRadius: radius.lg,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  selectText: { fontSize: 14, flex: 1, minWidth: 0 },
  selectOption: {
    minHeight: 44,
    padding: 10,
    borderRadius: radius.lg,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dialogOverlay: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  dialogCard: {
    width: "100%",
    maxWidth: 600,
    maxHeight: "100%",
    borderWidth: 1,
    borderRadius: radius["card-lg"],
    overflow: "hidden",
  },
  dialogHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderBottomWidth: 1,
  },
  dialogHeaderText: { flex: 1, minWidth: 0, gap: 2 },
  dialogScroll: { flexGrow: 0, flexShrink: 1 },
  dialogContent: { padding: 12, gap: 12 },
  dialogFooter: { padding: 12, borderTopWidth: 1, gap: 6 },
  dialogBody: { gap: 12 },
  hidden: { display: "none" },
  selectOptions: { gap: 6 },
  selectChevron: { transform: [{ rotate: "90deg" }] },
  selectChevronExpanded: { transform: [{ rotate: "-90deg" }] },
  confirmationOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  confirmationOverlayContent: {
    flexGrow: 1,
    padding: 16,
    gap: 12,
    justifyContent: "center",
  },
  authScroll: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 14,
    paddingVertical: 20,
  },
  authInner: { width: "100%", maxWidth: 420, alignSelf: "center", gap: 12 },
  authCard: {
    borderRadius: radius.card,
    borderWidth: 1,
    padding: 14,
    gap: 12,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.02,
    shadowRadius: 2,
  },
  authHeader: { gap: 8 },
  authIconTile: {
    width: 40,
    height: 40,
    borderRadius: radius.xl,
    alignItems: "center",
    justifyContent: "center",
  },
  authTitles: { gap: 2 },
  authTitle: { fontSize: 20, fontWeight: "700", letterSpacing: -0.4 },
  authSubtitle: { fontSize: 12, lineHeight: 17 },
  originRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  authBody: { gap: 10 },
  authFooter: { gap: 8, alignItems: "center" },
  card: {
    borderRadius: radius.card,
    borderWidth: 1,
    padding: 12,
    gap: 8,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.02,
    shadowRadius: 2,
  },
  cardSubtle: {
    // Concentric: 10dp padding around the radius.md (6) stat icon.
    borderRadius: radius["3xl"],
    borderWidth: 1,
    padding: 10,
    gap: 8,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  sectionHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  sectionHeaderCopy: { flex: 1, minWidth: 0, gap: 1 },
  sectionHeaderAction: { flexShrink: 0 },
  heading: { fontSize: 14, fontWeight: "600", letterSpacing: -0.1 },
  sectionDescription: { fontSize: 12, lineHeight: 17 },
  actionContainer: { maxWidth: "100%", flexShrink: 1 },
  button: {
    flexDirection: "row",
    borderRadius: radius.lg,
    gap: 8,
    justifyContent: "center",
    alignItems: "center",
    maxWidth: "100%",
  },
  fullWidth: { width: "100%" },
  buttonText: { fontWeight: "500", letterSpacing: -0.1, textAlign: "center", flexShrink: 1 },
  iconButton: {
    borderRadius: radius.lg,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  iconBadgeDot: {
    position: "absolute",
    top: 7,
    right: 7,
    width: 9,
    height: 9,
    borderRadius: 5,
    borderWidth: 1.5,
  },
  actionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  actionRowSpread: { justifyContent: "space-between" },
  field: { gap: 6 },
  label: { fontSize: 14, fontWeight: "500" },
  inputWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radius.lg,
    minHeight: 44,
    paddingHorizontal: 12,
    gap: 8,
  },
  inputWrapMultiline: { alignItems: "flex-start", paddingVertical: 10, minHeight: 96 },
  inputIcon: { paddingTop: 1 },
  input: { flex: 1, minWidth: 0, fontSize: 16, paddingVertical: 8 },
  inputMultiline: { minHeight: 76, textAlignVertical: "top", paddingVertical: 0 },
  helperText: { fontSize: 12, lineHeight: 17 },
  searchWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radius.lg,
    minHeight: 44,
    paddingHorizontal: 12,
    gap: 8,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: 16, paddingVertical: 8 },
  searchClear: {
    padding: 4,
    minWidth: 24,
    minHeight: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  bannerWrap: { alignSelf: "stretch", width: "100%" },
  banner: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: radius.xl,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  bannerIcon: { paddingTop: 1 },
  bannerCopy: { flex: 1, minWidth: 0, gap: 2 },
  bannerTitle: { fontSize: 12, fontWeight: "700" },
  bannerText: { fontSize: 12, lineHeight: 17 },
  message: { fontSize: 13, lineHeight: 19 },
  emptyState: {
    borderRadius: radius.xl,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 16,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: { fontSize: 14, fontWeight: "600", textAlign: "center" },
  emptyText: { fontSize: 12, lineHeight: 17, textAlign: "center" },
  emptyAction: { marginTop: 4 },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: radius.xl,
    borderWidth: 1,
    minHeight: 44,
  },
  switchCopy: { flex: 1, minWidth: 0, gap: 1 },
  switchLabel: { fontSize: 13, fontWeight: "500" },
  switchDescription: { fontSize: 11, lineHeight: 15 },
  switchTrack: {
    width: 40,
    height: 22,
    borderRadius: 11,
    justifyContent: "center",
  },
  switchThumb: {
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  tabBarScroll: { borderBottomWidth: 1, marginHorizontal: -12, flexGrow: 0 },
  tabBarContent: { paddingHorizontal: 10, gap: 2, position: "relative" },
  tabIndicator: { position: "absolute", left: 0, bottom: 0, height: 2 },
  tabItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    minHeight: 44,
    paddingVertical: 8,
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  tabLabel: { fontSize: 12 },
  tabCount: { borderRadius: radius.md, paddingHorizontal: 5, paddingVertical: 1 },
  tabCountText: { fontSize: 10, fontWeight: "600", fontVariant: ["tabular-nums"] },
  segmentedWrap: {
    borderRadius: radius.xl,
    borderWidth: 1,
    padding: 2,
  },
  segmentedTrack: {
    flexDirection: "row",
    position: "relative",
  },
  segmentedIndicator: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    // Concentric with the track: wrap radius.xl (12) minus its 2dp padding.
    borderRadius: radius.lg,
  },
  segmentedItem: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  segmentedLabel: { fontSize: 12, textAlign: "center" },
  chip: {
    flexDirection: "row",
    alignSelf: "flex-start",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 9,
    paddingVertical: 5,
    minHeight: 44,
  },
  chipText: { fontSize: 12, flexShrink: 1 },
  chipCount: { fontSize: 12, fontWeight: "700", fontVariant: ["tabular-nums"] },
  holdButton: {
    minHeight: 44,
    borderRadius: radius.lg,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    paddingHorizontal: 12,
  },
  holdFill: { position: "absolute", left: 0, top: 0, bottom: 0, opacity: 0.45 },
  divider: { height: StyleSheet.hairlineWidth, width: "100%" },
});
