import { ClinicalAlerts, useClinicalAlert } from "./clinical-alert";
import { useCallback, useEffect, useState } from "react";
import {
  Animated,
  BackHandler,
  Keyboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useAnimatedValue,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { roleHasPermission, type Permission, type Role } from "@medsuite/contracts/permissions";
import type { AiServiceConnectionState } from "@medsuite/contracts/ai/provider-config";
import { MedCalcCatalog } from "@medsuite/contracts/medcalc/http";
import type { PepServerEvent } from "@medsuite/contracts/server-event";
import type { Route, ScreenProps } from "./navigation";
import { Icon, type IconName } from "./icons";
import {
  AnimatedDrawerModal,
  AnimatedEntrance,
  AnimatedSheetModal,
  ScalePressable,
  motionDurations,
  motionEasings,
  useReducedMotion,
  type EntranceVariant,
} from "./motion";
import { useTheme } from "./theme";
import { ActivityIcon } from "./activity";
import {
  Action,
  Avatar,
  Badge,
  BrandMark,
  Divider,
  IconButton,
  Screen,
  SearchField,
  Section,
} from "./ui";
import { Load, Row } from "./screens/controls";
import { Dashboard, Agenda, Encounters } from "./screens/daybook";
import { Pending, Alerts, Audit } from "./screens/operations";
import { Assistant } from "./screens/assistant";
import {
  PatientDirectory,
  PatientChart,
  CaptureScreen,
  MicrophoneScreen,
  PrintScreen,
} from "./screens/patients";
import { CalculatorHub, CalculatorDetail } from "./screens/medcalc";
import { Library } from "./screens/library";
import { Settings } from "./screens/settings";

type NavDestination = {
  route: Route;
  title: string;
  icon: IconName;
  permission: Permission;
};

const navigationGroups: ReadonlyArray<{ label: string; items: readonly NavDestination[] }> = [
  {
    label: "Principal",
    items: [
      { route: { name: "home" }, title: "Painel", icon: "house", permission: "records:read" },
      {
        route: { name: "agenda" },
        title: "Agenda",
        icon: "calendar-days",
        permission: "records:read",
      },
      {
        route: { name: "encounters" },
        title: "Atendimentos",
        icon: "clipboard-list",
        permission: "records:read",
      },
      {
        route: { name: "patients" },
        title: "Pacientes",
        icon: "users",
        permission: "records:read",
      },
    ],
  },
  {
    label: "Clínica & IA",
    items: [
      {
        route: { name: "assistant" },
        title: "Assistente Clínico",
        icon: "message-square",
        permission: "clinical:write",
      },
      {
        route: { name: "microphone" },
        title: "Microfone",
        icon: "mic",
        permission: "clinical:write",
      },
      {
        route: { name: "library" },
        title: "Biblioteca",
        icon: "book-open",
        permission: "records:read",
      },
      {
        route: { name: "calculators" },
        title: "Calculadoras",
        icon: "calculator",
        permission: "records:read",
      },
    ],
  },
  {
    label: "Gestão",
    items: [
      {
        route: { name: "pending" },
        title: "Pendências",
        icon: "list-todo",
        permission: "records:read",
      },
      {
        route: { name: "alerts" },
        title: "Notificações",
        icon: "bell",
        permission: "records:read",
      },
      {
        route: { name: "audit" },
        title: "Auditoria",
        icon: "file-clock",
        permission: "audit:read",
      },
      {
        route: { name: "settings" },
        title: "Configurações",
        icon: "settings",
        permission: "settings:read",
      },
    ],
  },
];

const allDestinations = navigationGroups.flatMap((group) => group.items);

const bottomTabs: ReadonlyArray<{
  name: "home" | "agenda" | "patients" | "encounters" | "calculators";
  label: string;
  icon: IconName;
}> = [
  { name: "home", label: "Painel", icon: "house" },
  { name: "agenda", label: "Agenda", icon: "calendar-days" },
  { name: "patients", label: "Pacientes", icon: "users" },
  { name: "encounters", label: "Consultas", icon: "clipboard-list" },
  { name: "calculators", label: "MedCalc", icon: "calculator" },
];

const detailRoutes = new Set<Route["name"]>([
  "chart",
  "capture",
  "microphone",
  "print",
  "calculator",
  "alerts",
]);

const routeTitles: Record<Route["name"], string> = {
  home: "Painel",
  agenda: "Agenda",
  encounters: "Atendimentos",
  patients: "Pacientes",
  chart: "Prontuário",
  capture: "Captura móvel",
  microphone: "Função Microfone",
  print: "Impressão",
  calculators: "MedCalc Hub",
  calculator: "Calculadora",
  assistant: "Assistente Clínico",
  pending: "Pendências",
  library: "Biblioteca",
  alerts: "Notificações",
  audit: "Auditoria",
  settings: "Configurações",
};

function roleLabel(role: Role): string {
  return {
    admin: "Administrador",
    clinician: "Médico/Clínico",
    viewer: "Somente leitura",
  }[role];
}

function MenuMatches({
  hub,
  open,
  filter,
}: Pick<ScreenProps, "hub" | "open"> & { filter: string }) {
  const patient = useQuery({
    queryKey: ["menu-patients", filter],
    queryFn: () => hub.patients.listPatients(filter, { limit: 6 }),
  });
  const calc = useQuery({
    queryKey: ["menu-calculators"],
    staleTime: 60000,
    queryFn: ({ signal }) => hub.request("/api/medcalc/calculators", MedCalcCatalog, { signal }),
  });
  return (
    <>
      <Section title="Pacientes" icon="users">
        <Load query={patient}>
          {(r) =>
            r.patients.length ? (
              r.patients.map((p, index) => (
                <Row
                  key={p.id}
                  avatar={p.fullName}
                  title={p.fullName}
                  detail={p.dateOfBirth}
                  last={index === r.patients.length - 1}
                  onPress={() => open({ name: "chart", patientId: p.id })}
                />
              ))
            ) : (
              <Row title="Nenhum paciente encontrado" last />
            )
          }
        </Load>
      </Section>
      <Section title="Calculadoras MedCalc" icon="calculator">
        <Load query={calc}>
          {(r) => {
            const matched = r.calculators
              .filter((c) =>
                `${c.name} ${c.id}`
                  .toLocaleLowerCase("pt-BR")
                  .includes(filter.toLocaleLowerCase("pt-BR")),
              )
              .slice(0, 6);
            return matched.length ? (
              matched.map((c, index) => (
                <Row
                  key={c.id}
                  icon="calculator"
                  title={c.name}
                  last={index === matched.length - 1}
                  onPress={() => open({ name: "calculator", calculatorId: c.id })}
                />
              ))
            ) : (
              <Row title="Nenhuma calculadora encontrada" last />
            );
          }}
        </Load>
      </Section>
    </>
  );
}

const changedQueries: Partial<
  Record<Extract<PepServerEvent, { type: "record.changed" }>["entityType"], readonly string[]>
> = {
  patient: ["dashboard", "patients", "match", "menu-patients", "waiting-patient"],
  patientExtended: ["patients"],
  patientGroup: ["patient-groups", "patients"],
  appointment: ["agenda", "dashboard", "schedule-slots"],
  consultation: ["encounters", "dashboard", "agenda", "active-encounter"],
  waitlistEntry: ["waitlist"],
  clinicService: ["services", "schedule-slots"],
  clinicLocation: ["locations", "schedule-slots"],
  scheduleBlock: ["schedule-blocks", "schedule-slots"],
  holidayPreference: ["holidays", "upcoming-holidays", "schedule-slots"],
  scheduleAvailability: ["availability", "schedule-slots"],
  letterhead: ["library"],
  documentTemplate: ["library"],
  savedPrompt: ["library", "prompts"],
  assistantMemory: ["library"],
  knowledgeDocument: ["library", "knowledge-search"],
  assistantThread: ["threads", "thread"],
  pendingItem: ["pending"],
  notificationAlert: ["notifications"],
  notificationPreferences: ["notification-preferences"],
  apiKey: ["api-keys"],
  mcpServer: ["mcp-servers"],
  googleCalendarBinding: ["google-calendar"],
};

function Page({ route, ...props }: ScreenProps & { route: Route }) {
  switch (route.name) {
    case "home":
      return <Dashboard {...props} />;
    case "agenda":
      return <Agenda {...props} {...(route.startNew ? { startNew: true } : {})} />;
    case "encounters":
      return <Encounters {...props} />;
    case "patients":
      return <PatientDirectory {...props} {...(route.startNew ? { startNew: true } : {})} />;
    case "chart":
      return <PatientChart {...props} {...route} />;
    case "capture":
      return <CaptureScreen {...props} {...route} />;
    case "microphone":
      return <MicrophoneScreen {...props} />;
    case "print":
      return <PrintScreen {...props} {...route} />;
    case "calculators":
      return <CalculatorHub {...props} />;
    case "calculator":
      return <CalculatorDetail {...props} {...route} />;
    case "assistant":
      return <Assistant {...props} {...route} />;
    case "pending":
      return <Pending {...props} />;
    case "library":
      return <Library {...props} />;
    case "alerts":
      return (
        <Screen
          title="Notificações"
          subtitle="Avisos clínicos e operacionais da clínica."
          icon="bell"
        >
          <Alerts {...props} />
        </Screen>
      );
    case "audit":
      return <Audit {...props} />;
    case "settings":
      return <Settings {...props} {...(route.section ? { initialPage: route.section } : {})} />;
  }
}

function MicrophoneHeaderButton({
  hub,
  active,
  onPress,
}: {
  hub: ScreenProps["hub"];
  active: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const activeQuery = useQuery({
    queryKey: ["active-encounter"],
    queryFn: () => hub.clinical.getActiveEncounter(),
    staleTime: 5_000,
  });
  const mic = activeQuery.data?.microphone ?? null;
  const state = mic?.recording
    ? "recording"
    : mic?.recordingPhase === "starting" || mic?.recordingPhase === "stopping"
      ? "transitioning"
      : (mic?.connectedMicrophones ?? 0) > 0
        ? "connected"
        : active
          ? "mode"
          : "idle";

  const visual = {
    recording: {
      bg: colors.dangerSurface,
      border: colors.dangerBorder,
      iconColor: colors.danger,
      dotColor: colors.danger,
      label: `Função Microfone · Gravando${mic ? ` (${mic.patientName})` : ""}`,
    },
    transitioning: {
      bg: colors.warningSurface,
      border: colors.warningBorder,
      iconColor: colors.warning,
      dotColor: colors.warning,
      label: "Função Microfone · Preparando ou salvando gravação",
    },
    connected: {
      bg: colors.successSurface,
      border: colors.successBorder,
      iconColor: colors.success,
      dotColor: colors.success,
      label: `Função Microfone · Celular conectado${mic ? ` (${mic.patientName})` : ""}`,
    },
    mode: {
      bg: colors.primaryTint,
      border: colors.primaryBorder,
      iconColor: colors.primary,
      dotColor: colors.primary,
      label: "Função Microfone · Modo ativo",
    },
    idle: {
      bg: colors.surfaceSubtle,
      border: colors.border,
      iconColor: colors.muted,
      dotColor: null,
      label: "Função Microfone · Nenhum microfone conectado",
    },
  }[state];

  return (
    <ScalePressable
      scaleTo={0.93}
      accessibilityRole="button"
      accessibilityLabel={visual.label}
      accessibilityState={{ selected: active || state === "recording" }}
      onPress={onPress}
      style={[styles.micStatusButton, { backgroundColor: visual.bg, borderColor: visual.border }]}
    >
      <Icon name="mic" size={16} color={visual.iconColor} />
      {state === "recording" || state === "transitioning" ? (
        <ActivityIcon
          kind={
            state === "recording"
              ? "wave"
              : mic?.recordingPhase === "stopping"
                ? "wave-upload"
                : "wave-ping"
          }
          color={visual.iconColor}
          size={14}
          style={styles.micActivity}
        />
      ) : visual.dotColor ? (
        <View style={[styles.micStatusDot, { backgroundColor: visual.dotColor }]} />
      ) : null}
    </ScalePressable>
  );
}

function aiServiceStateLabel(state: AiServiceConnectionState): string {
  return {
    connected: "Conectado",
    configured: "Cloud ZDR",
    disconnected: "Offline",
    unconfigured: "Sem provedor",
  }[state];
}

function AiServicesHeaderButton({
  hub,
  active,
  onPress,
}: {
  hub: ScreenProps["hub"];
  active: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const statusQuery = useQuery({
    queryKey: ["ai-services-status"],
    queryFn: () => hub.clinical.getAiServicesStatus(),
    staleTime: 30_000,
    retry: false,
  });
  const services = statusQuery.data?.services ?? [];
  const activeCount = services.filter(
    (item) => item.state === "connected" || item.state === "configured",
  ).length;
  const disconnectedCount = services.filter((item) => item.state === "disconnected").length;
  const dotColor =
    disconnectedCount > 0 && activeCount === 0
      ? colors.danger
      : disconnectedCount > 0
        ? colors.warning
        : activeCount > 0
          ? colors.success
          : colors.muted;
  return (
    <ScalePressable
      accessibilityRole="button"
      accessibilityLabel="Serviços de IA"
      onPress={onPress}
      style={[
        styles.micStatusButton,
        {
          backgroundColor: active ? colors.surfaceSubtle : colors.surface,
          borderColor: active ? colors.primary : colors.border,
        },
      ]}
    >
      <Icon name="sparkles" size={16} color={active ? colors.primary : colors.text} />
      {statusQuery.isFetching ? (
        <ActivityIcon kind="ping" color={dotColor} size={12} style={styles.micActivity} />
      ) : (
        <View style={[styles.micStatusDot, { backgroundColor: dotColor }]} />
      )}
    </ScalePressable>
  );
}

function BottomTabButton({
  label,
  icon,
  active,
  onPress,
}: {
  label: string;
  icon: IconName;
  active: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const activeAnim = useAnimatedValue(active ? 1 : 0);

  useEffect(() => {
    const target = active ? 1 : 0;
    if (reduced) {
      activeAnim.setValue(target);
      return undefined;
    }
    const animation = Animated.timing(activeAnim, {
      toValue: target,
      duration: motionDurations.fast,
      easing: motionEasings.enter,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [active, reduced, activeAnim]);

  return (
    <ScalePressable
      scaleTo={0.93}
      containerStyle={styles.bottomTabOuter}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={styles.bottomTab}
    >
      <View style={styles.bottomTabPill}>
        <Animated.View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.bottomTabPillFill,
            {
              backgroundColor: colors.primaryTint,
              opacity: activeAnim,
              transform: [
                {
                  scaleX: activeAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.65, 1],
                  }),
                },
              ],
            },
          ]}
        />
        <Icon name={icon} size={19} color={active ? colors.primary : colors.muted} />
      </View>
      <Text
        numberOfLines={1}
        style={[
          styles.bottomTabLabel,
          {
            color: active ? colors.primary : colors.muted,
            fontWeight: active ? "700" : "500",
          },
        ]}
      >
        {label}
      </Text>
    </ScalePressable>
  );
}

function ShellBody({
  hub,
  user,
  connected,
  onLock,
  onLockVault,
  onDisconnect,
  onOpenCapture,
  visible,
}: Pick<ScreenProps, "hub" | "user"> & {
  connected: boolean;
  onLock: () => void;
  onLockVault?: () => void;
  onDisconnect: () => void;
  onOpenCapture?: () => void;
  visible: boolean;
}) {
  const showAlert = useClinicalAlert();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [history, setHistory] = useState<Route[]>([{ name: "home" }]);
  const [transition, setTransition] = useState<EntranceVariant>("route");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [aiStatusOpen, setAiStatusOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const closeModals = useCallback(() => {
    setDrawerOpen(false);
    setSearchOpen(false);
    setQuickCreateOpen(false);
    setAiStatusOpen(false);
    setFilter("");
  }, []);
  const back = useCallback(
    () =>
      void hub.afterCapture(() => {
        setTransition("pop");
        setHistory((previous) => (previous.length > 1 ? previous.slice(0, -1) : previous));
      }),
    [hub],
  );
  const open = useCallback(
    (route: Route) => {
      closeModals();
      void hub.afterCapture(() => {
        setTransition("push");
        setHistory((previous) =>
          JSON.stringify(previous[previous.length - 1]) === JSON.stringify(route)
            ? previous
            : [...previous, route],
        );
      });
    },
    [closeModals, hub],
  );
  const openTopTab = useCallback(
    (name: (typeof bottomTabs)[number]["name"]) => {
      closeModals();
      void hub.afterCapture(() => {
        setTransition("route");
        setHistory([{ name }]);
      });
    },
    [closeModals, hub],
  );

  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (drawerOpen || searchOpen || quickCreateOpen || aiStatusOpen) {
        closeModals();
        return true;
      }
      if (history.length === 1) return false;
      back();
      return true;
    });
    return () => listener.remove();
  }, [history.length, back, drawerOpen, searchOpen, quickCreateOpen, aiStatusOpen, closeModals]);

  const route = history[history.length - 1] ?? { name: "home" };
  const isDetail = detailRoutes.has(route.name) || history.length > 1;
  const canWriteClinical = roleHasPermission(user.role, "clinical:write");
  const canWritePatients = roleHasPermission(user.role, "patients:write");
  const canQuickCreate = canWriteClinical || canWritePatients;
  const canLockVault = Boolean(onLockVault && roleHasPermission(user.role, "settings:manage"));

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <View
        style={[
          styles.header,
          { backgroundColor: colors.surface, borderBottomColor: colors.border },
        ]}
      >
        <View style={styles.headerLeft}>
          {isDetail ? (
            <IconButton icon="arrow-left" label="Voltar" onPress={back} />
          ) : (
            <IconButton icon="menu" label="Abrir navegação" onPress={() => setDrawerOpen(true)} />
          )}
          {route.name === "home" && !isDetail ? (
            <BrandMark size="sm" />
          ) : (
            <Text numberOfLines={1} style={[styles.headerTitle, { color: colors.text }]}>
              {routeTitles[route.name]}
            </Text>
          )}
          <View
            accessibilityLabel={connected ? "Conectado ao hub" : "Reconectando ao hub"}
            style={[
              styles.connectionDot,
              { backgroundColor: connected ? colors.success : colors.warning },
            ]}
          />
        </View>
        <View style={styles.headerRight}>
          {canWriteClinical ? (
            <MicrophoneHeaderButton
              hub={hub}
              active={route.name === "microphone"}
              onPress={() => open({ name: "microphone" })}
            />
          ) : null}
          {canWriteClinical ? (
            <AiServicesHeaderButton
              hub={hub}
              active={aiStatusOpen}
              onPress={() => setAiStatusOpen(true)}
            />
          ) : null}
          <IconButton icon="search" label="Busca global" onPress={() => setSearchOpen(true)} />
          {canQuickCreate ? (
            <IconButton
              icon="plus"
              label="Criar novo"
              variant="primary"
              size={34}
              iconSize={17}
              onPress={() => setQuickCreateOpen(true)}
            />
          ) : null}
          <IconButton icon="lock-keyhole" label="Bloquear sessão" onPress={onLock} />
        </View>
      </View>

      <AnimatedEntrance key={JSON.stringify(route)} variant={transition} style={styles.pageSlot}>
        <Page {...{ route, hub, user, open, back }} />
      </AnimatedEntrance>

      {!detailRoutes.has(route.name) ? (
        <View
          accessibilityRole="tablist"
          accessibilityLabel="Navegação principal"
          style={[
            styles.bottomNav,
            { backgroundColor: colors.surface, borderTopColor: colors.border },
          ]}
        >
          {bottomTabs
            .filter((tab) =>
              allDestinations.some(
                (destination) =>
                  destination.route.name === tab.name &&
                  roleHasPermission(user.role, destination.permission),
              ),
            )
            .map((tab) => (
              <BottomTabButton
                key={tab.name}
                label={tab.label}
                icon={tab.icon}
                active={route.name === tab.name}
                onPress={() => openTopTab(tab.name)}
              />
            ))}
        </View>
      ) : null}

      <AnimatedDrawerModal
        open={drawerOpen}
        privacyVisible={visible}
        backdropColor={colors.backdrop}
        panelStyle={[
          styles.drawerPanel,
          {
            backgroundColor: colors.surface,
            borderRightColor: colors.border,
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
          },
        ]}
        onClose={closeModals}
      >
        <View style={[styles.drawerHeader, { borderBottomColor: colors.border }]}>
          <BrandMark size="sm" subtitle="Prontuário local" />
          <View style={styles.drawerHeaderRight}>
            <Badge tone={connected ? "green" : "amber"} dot>
              {connected ? "Online" : "Sinc."}
            </Badge>
            <IconButton icon="x" label="Fechar menu" onPress={closeModals} />
          </View>
        </View>

        <View style={styles.drawerTopActions}>
          {canQuickCreate ? (
            <Action
              fullWidth
              icon="plus"
              label="Novo registro"
              onPress={() => {
                setDrawerOpen(false);
                setQuickCreateOpen(true);
              }}
            />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Buscar páginas, pacientes e calculadoras"
            onPress={() => {
              setDrawerOpen(false);
              setSearchOpen(true);
            }}
            style={[
              styles.drawerSearchButton,
              { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
            ]}
          >
            <Icon name="search" size={16} color={colors.muted} />
            <Text style={[styles.drawerSearchText, { color: colors.muted }]}>
              Buscar páginas, pacientes…
            </Text>
          </Pressable>
        </View>

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.drawerNav}>
          {navigationGroups.map((group) => {
            const items = group.items.filter((item) =>
              roleHasPermission(user.role, item.permission),
            );
            if (!items.length) return null;
            return (
              <View key={group.label} style={styles.drawerGroup}>
                <Text style={[styles.drawerGroupLabel, { color: colors.muted }]}>
                  {group.label}
                </Text>
                {items.map((item) => {
                  const active = route.name === item.route.name;
                  return (
                    <Pressable
                      key={item.route.name}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        if (
                          item.route.name === "home" ||
                          item.route.name === "agenda" ||
                          item.route.name === "patients" ||
                          item.route.name === "encounters" ||
                          item.route.name === "calculators"
                        ) {
                          openTopTab(item.route.name);
                        } else {
                          open(item.route);
                        }
                      }}
                      style={({ pressed }) => [
                        styles.drawerItem,
                        active
                          ? { backgroundColor: colors.primaryTint }
                          : pressed
                            ? { backgroundColor: colors.surfaceSubtle }
                            : undefined,
                      ]}
                    >
                      <Icon
                        name={item.icon}
                        size={18}
                        color={active ? colors.primary : colors.muted}
                      />
                      <Text
                        style={[
                          styles.drawerItemText,
                          {
                            color: active ? colors.primary : colors.text,
                            fontWeight: active ? "600" : "500",
                          },
                        ]}
                      >
                        {item.title}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            );
          })}
        </ScrollView>

        <View style={[styles.drawerFooter, { borderTopColor: colors.border }]}>
          <View style={styles.userRow}>
            <Avatar name={user.name} size={38} />
            <View style={styles.userCopy}>
              <Text numberOfLines={1} style={[styles.userName, { color: colors.text }]}>
                {user.name}
              </Text>
              <Text numberOfLines={1} style={[styles.userRole, { color: colors.muted }]}>
                {roleLabel(user.role)}
              </Text>
            </View>
          </View>
          <View style={styles.footerActions}>
            {onOpenCapture ? (
              <Action
                size="sm"
                variant="secondary"
                icon="mic"
                label="Captura QR"
                onPress={() => {
                  closeModals();
                  void hub.afterCapture(onOpenCapture);
                }}
              />
            ) : null}
            <Action
              size="sm"
              variant="secondary"
              icon="lock-keyhole"
              label="Bloquear"
              onPress={() => {
                closeModals();
                onLock();
              }}
            />
            {canLockVault && onLockVault ? (
              <Action
                size="sm"
                variant="danger"
                icon="key-round"
                label="Trancar cofre"
                onPress={() =>
                  showAlert(
                    "Trancar cofre da clínica?",
                    "Todos os dispositivos perderão o acesso até o desbloqueio.",
                    [
                      { text: "Cancelar", style: "cancel" },
                      {
                        text: "Trancar",
                        style: "destructive",
                        onPress: () => {
                          closeModals();
                          onLockVault();
                        },
                      },
                    ],
                  )
                }
              />
            ) : null}
            <Action
              size="sm"
              variant="ghost"
              icon="log-out"
              label="Trocar hub"
              onPress={() => {
                closeModals();
                void hub.afterCapture(onDisconnect);
              }}
            />
          </View>
        </View>
      </AnimatedDrawerModal>

      <Modal
        visible={searchOpen && visible}
        animationType="slide"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => {
          if (Keyboard.isVisible()) Keyboard.dismiss();
          else closeModals();
        }}
      >
        <View
          style={[
            styles.modalFull,
            { backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: insets.bottom },
          ]}
        >
          <View
            style={[
              styles.modalTopBar,
              { backgroundColor: colors.surface, borderBottomColor: colors.border },
            ]}
          >
            <View style={styles.modalSearchFlex}>
              <SearchField
                label="Buscar telas, pacientes ou calculadoras"
                placeholder="Buscar páginas, pacientes, MedCalc…"
                value={filter}
                onChangeText={setFilter}
              />
            </View>
            <IconButton icon="x" label="Fechar busca" onPress={closeModals} />
          </View>
          <Screen title="Busca global" hideHeader>
            <Section title="Páginas" icon="house">
              {allDestinations
                .filter(
                  (d) =>
                    roleHasPermission(user.role, d.permission) &&
                    d.title
                      .toLocaleLowerCase("pt-BR")
                      .includes(filter.trim().toLocaleLowerCase("pt-BR")),
                )
                .map((d, index, arr) => (
                  <Row
                    key={d.route.name}
                    icon={d.icon}
                    title={d.title}
                    last={index === arr.length - 1}
                    onPress={() => open(d.route)}
                  />
                ))}
            </Section>
            {searchOpen && visible && filter.trim().length >= 2 ? (
              <MenuMatches hub={hub} open={open} filter={filter.trim()} />
            ) : null}
          </Screen>
        </View>
      </Modal>

      <AnimatedSheetModal
        open={quickCreateOpen}
        privacyVisible={visible}
        backdropColor={colors.backdrop}
        cardStyle={[
          styles.sheetCard,
          {
            backgroundColor: colors.surfaceElevated,
            borderColor: colors.border,
            paddingBottom: 12 + insets.bottom,
          },
        ]}
        onClose={closeModals}
      >
        <View style={[styles.sheetHandle, { backgroundColor: colors.borderStrong }]} />
        <View style={styles.sheetHeader}>
          <Text style={[styles.sheetTitle, { color: colors.text }]}>Novo registro</Text>
          <IconButton icon="x" label="Fechar" onPress={closeModals} />
        </View>
        <Divider />
        <View style={styles.sheetList}>
          {canWritePatients ? (
            <Row
              icon="user-plus"
              title="Novo paciente"
              detail="Cadastrar prontuário no diretório"
              onPress={() => open({ name: "patients", startNew: true })}
            />
          ) : null}
          {canWriteClinical ? (
            <>
              <Row
                icon="calendar-plus"
                title="Novo agendamento"
                detail="Marcar horário na agenda da clínica"
                onPress={() => open({ name: "agenda", startNew: true })}
              />
              <Row
                icon="clipboard-list"
                title="Novo atendimento"
                detail="Escolher paciente para iniciar consulta"
                onPress={() => open({ name: "patients" })}
              />
              <Row
                icon="mic"
                title="Função Microfone"
                detail="Usar este celular como microfone da consulta aberta"
                onPress={() => open({ name: "microphone" })}
              />
              <Row
                icon="message-square"
                title="Conversa no Assistente"
                detail="Apoio clínico com citações locais"
                onPress={() => open({ name: "assistant" })}
              />
              <Row
                icon="book-open"
                title="Biblioteca clínica"
                detail="Modelos, timbrados, prompts e protocolos"
                last={!onOpenCapture}
                onPress={() => open({ name: "library" })}
              />
            </>
          ) : null}
          {onOpenCapture ? (
            <Row
              icon="mic"
              title="Abrir link de captura (QR)"
              detail="Vincular gravação móvel a um atendimento"
              last
              onPress={() => {
                closeModals();
                void hub.afterCapture(onOpenCapture);
              }}
            />
          ) : null}
        </View>
      </AnimatedSheetModal>
      {canWriteClinical ? (
        <AiServicesSheet
          hub={hub}
          open={aiStatusOpen}
          visible={visible}
          bottomInset={insets.bottom}
          onClose={closeModals}
          onOpenAssistant={() => open({ name: "assistant" })}
          onOpenAiSettings={() => open({ name: "settings", section: "ai" })}
        />
      ) : null}
    </View>
  );
}

function AiServicesSheet({
  hub,
  open,
  visible,
  bottomInset,
  onClose,
  onOpenAssistant,
  onOpenAiSettings,
}: {
  hub: ScreenProps["hub"];
  open: boolean;
  visible: boolean;
  bottomInset: number;
  onClose: () => void;
  onOpenAssistant: () => void;
  onOpenAiSettings: () => void;
}) {
  const { colors } = useTheme();
  const statusQuery = useQuery({
    queryKey: ["ai-services-status"],
    queryFn: () => hub.clinical.getAiServicesStatus(),
    enabled: open && visible,
    staleTime: 15_000,
    retry: false,
  });
  const services = statusQuery.data?.services ?? [];
  const stateColor = (state: AiServiceConnectionState) =>
    state === "connected"
      ? colors.success
      : state === "configured"
        ? colors.info
        : state === "disconnected"
          ? colors.danger
          : colors.muted;

  return (
    <AnimatedSheetModal
      open={open}
      privacyVisible={visible}
      backdropColor={colors.backdrop}
      cardStyle={[
        styles.sheetCard,
        {
          backgroundColor: colors.surfaceElevated,
          borderColor: colors.border,
          paddingBottom: 12 + bottomInset,
        },
      ]}
      onClose={onClose}
    >
      <View style={[styles.sheetHandle, { backgroundColor: colors.borderStrong }]} />
      <View style={styles.sheetHeader}>
        <Text style={[styles.sheetTitle, { color: colors.text }]}>Serviços de IA</Text>
        <View style={styles.drawerHeaderRight}>
          <IconButton
            icon="rotate-ccw"
            label="Atualizar provedores de IA"
            onPress={() => void statusQuery.refetch()}
          />
          <IconButton icon="x" label="Fechar" onPress={onClose} />
        </View>
      </View>
      <Divider />
      <ScrollView style={styles.aiSheetScroll} contentContainerStyle={styles.sheetList}>
        {statusQuery.isPending && !services.length ? (
          <Text style={[styles.aiServiceSub, { color: colors.muted }]}>
            Verificando provedores configurados...
          </Text>
        ) : (
          services.map((item, index) => (
            <View
              key={item.id}
              style={[
                styles.aiServiceRow,
                index < services.length - 1 && {
                  borderBottomWidth: 1,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <View style={styles.aiServiceCopy}>
                <Text numberOfLines={1} style={[styles.aiServiceLabel, { color: colors.text }]}>
                  {item.label}
                </Text>
                <Text numberOfLines={1} style={[styles.aiServiceSub, { color: colors.muted }]}>
                  {item.providerLabel}
                  {item.detail ? ` · ${item.detail}` : ""}
                </Text>
              </View>
              <View style={styles.aiServiceState}>
                <View style={[styles.aiServiceDot, { backgroundColor: stateColor(item.state) }]} />
                <Text style={[styles.aiServiceStateText, { color: stateColor(item.state) }]}>
                  {aiServiceStateLabel(item.state)}
                </Text>
              </View>
            </View>
          ))
        )}
      </ScrollView>
      <Divider />
      <View style={styles.footerActions}>
        <Action
          size="sm"
          variant="secondary"
          icon="sparkles"
          label="Assistente Clínico"
          onPress={onOpenAssistant}
        />
        <Action
          size="sm"
          variant="ghost"
          icon="settings"
          label="Configurar IA"
          onPress={onOpenAiSettings}
        />
      </View>
    </AnimatedSheetModal>
  );
}

export function Workspace({
  hub,
  user,
  connected = true,
  onLock,
  onLockVault,
  onDisconnect,
  onOpenCapture,
  visible = true,
}: Pick<ScreenProps, "hub" | "user"> & {
  connected?: boolean;
  onLock: () => void;
  onLockVault?: () => void;
  onDisconnect: () => void;
  onOpenCapture?: () => void;
  visible?: boolean;
}) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: 0, refetchOnMount: "always" },
          mutations: { retry: false, gcTime: 0 },
        },
      }),
  );

  useEffect(() => hub.registerPrivateState(() => client.clear()), [client, hub]);
  useEffect(
    () =>
      hub.observeEncounterFocus(() => {
        void client.invalidateQueries({ queryKey: ["active-encounter"] });
      }),
    [hub, client],
  );
  useEffect(
    () =>
      hub.observeRecords((event) => {
        const prefixes = changedQueries[event.entityType] ?? [];
        void client.invalidateQueries({
          predicate: (q) => {
            const [group, id] = q.queryKey;
            return (
              typeof group === "string" &&
              (prefixes.includes(group) ||
                (group === "chart" && id === event.patientId) ||
                (group === "print" && q.queryKey[2] === event.entityId) ||
                group === "audit")
            );
          },
        });
      }),
    [hub, client],
  );

  return (
    <QueryClientProvider client={client}>
      <ClinicalAlerts>
        <ShellBody
          hub={hub}
          user={user}
          connected={connected}
          onLock={onLock}
          {...(onLockVault ? { onLockVault } : {})}
          onDisconnect={onDisconnect}
          {...(onOpenCapture ? { onOpenCapture } : {})}
          visible={visible}
        />
      </ClinicalAlerts>
    </QueryClientProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    height: 50,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 },
  headerTitle: { fontSize: 17, fontWeight: "700", letterSpacing: -0.3, flexShrink: 1 },
  connectionDot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  headerRight: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  pageSlot: { flex: 1 },
  bottomNav: {
    flexDirection: "row",
    borderTopWidth: 1,
    paddingHorizontal: 6,
    paddingTop: 6,
    paddingBottom: 6,
  },
  bottomTabOuter: { flex: 1 },
  bottomTab: {
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    paddingVertical: 2,
  },
  bottomTabPill: {
    width: 44,
    height: 28,
    borderRadius: 14,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  bottomTabPillFill: { borderRadius: 14 },
  bottomTabLabel: { fontSize: 11 },
  drawerPanel: {
    width: "84%",
    maxWidth: 320,
    height: "100%",
    borderRightWidth: 1,
  },
  drawerHeader: {
    height: 58,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    gap: 8,
  },
  drawerHeaderRight: { flexDirection: "row", alignItems: "center", gap: 6 },
  drawerTopActions: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 6, gap: 8 },
  drawerSearchButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 6,
    minHeight: 38,
    paddingHorizontal: 10,
  },
  drawerSearchText: { fontSize: 13 },
  drawerNav: { paddingHorizontal: 10, paddingVertical: 6, gap: 12 },
  drawerGroup: { gap: 2 },
  drawerGroupLabel: {
    fontSize: 11,
    fontWeight: "700",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    paddingHorizontal: 10,
    paddingBottom: 4,
  },
  drawerItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 40,
    paddingHorizontal: 10,
    borderRadius: 6,
  },
  drawerItemText: { fontSize: 13 },
  drawerFooter: { borderTopWidth: 1, padding: 14, gap: 10 },
  userRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  userCopy: { flex: 1, minWidth: 0, gap: 1 },
  userName: { fontSize: 14, fontWeight: "700" },
  userRole: { fontSize: 12 },
  micStatusButton: {
    width: 34,
    height: 34,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  micActivity: { position: "absolute", right: 1, top: 1 },
  micStatusDot: {
    position: "absolute",
    top: 5,
    right: 5,
    width: 7,
    height: 7,
    borderRadius: 99,
  },
  footerActions: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  modalFull: { flex: 1 },
  modalTopBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  modalSearchFlex: { flex: 1 },
  sheetCard: {
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 20,
    gap: 8,
  },
  sheetHandle: { width: 36, height: 3, borderRadius: 2, alignSelf: "center" },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sheetTitle: { fontSize: 16, fontWeight: "700" },
  sheetList: { gap: 2 },
  aiSheetScroll: { maxHeight: 420 },
  aiServiceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingVertical: 7,
  },
  aiServiceCopy: { flex: 1, minWidth: 0, gap: 1 },
  aiServiceLabel: { fontSize: 13, fontWeight: "600" },
  aiServiceSub: { fontSize: 11 },
  aiServiceState: { flexDirection: "row", alignItems: "center", gap: 5 },
  aiServiceDot: { width: 7, height: 7, borderRadius: 99 },
  aiServiceStateText: { fontSize: 11, fontWeight: "600" },
});
