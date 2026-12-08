import { useEffect, useState } from "react";
import { BackHandler, Pressable, StyleSheet, Text, View } from "react-native";
import { roleHasPermission, type Permission } from "@medsuite/contracts/permissions";
import type { ScreenProps } from "../navigation";
import { Action, Screen, Section } from "../ui";
import { Icon, type IconName } from "../icons";
import { useTheme, type ThemePreference } from "../theme";
import { Row } from "./controls";
import { Clinic, Profile, Team, VaultSecurity } from "./settings/account";
import { AI } from "./settings/ai";
import { Backups } from "./settings/backups";
import { Integrations } from "./settings/integrations";
import { Pairing, Preferences, Trash } from "./settings/preferences";
import { TelemetrySettings } from "./settings/telemetry";
import { ScheduleSettings, Services } from "./settings/schedule";
const pages = [
  ["profile", "Meu perfil", "settings:read", Profile, "users"],
  ["clinic", "Clínica", "settings:read", Clinic, "briefcase-medical"],
  ["schedule", "Horários de atendimento", "settings:read", ScheduleSettings, "calendar-clock"],
  ["services", "Serviços", "settings:read", Services, "briefcase-medical"],
  ["preferences", "Notificações", "settings:read", Preferences, "bell"],
  ["integrations", "Integrações e API", "settings:read", Integrations, "plug"],
  ["ai", "Provedores de IA", "clinical:write", AI, "sparkles"],
  ["trash", "Lixeira", "clinical:write", Trash, "trash-2"],
  ["team", "Usuários e sessões", "users:manage", Team, "users"],
  ["vault", "Segurança do cofre", "settings:manage", VaultSecurity, "shield"],
  ["telemetry", "Privacidade e diagnósticos", "settings:manage", TelemetrySettings, "shield"],
  ["backups", "Backup e restauração", "settings:manage", Backups, "database-backup"],
  ["pairing", "Pareamento", "settings:manage", Pairing, "link-2"],
] as const satisfies ReadonlyArray<
  readonly [string, string, Permission, (props: ScreenProps) => React.JSX.Element, IconName]
>;
type PageId = (typeof pages)[number][0];
const groups: ReadonlyArray<{ title: string; ids: readonly PageId[] }> = [
  { title: "Geral, segurança e IA", ids: ["profile", "clinic", "vault", "ai", "telemetry"] },
  { title: "Agenda e disponibilidade", ids: ["schedule", "services"] },
  {
    title: "Equipe, dispositivos e integrações",
    ids: ["preferences", "team", "pairing", "integrations"],
  },
  { title: "Backup e dados", ids: ["backups", "trash"] },
];
const themeChoices: ReadonlyArray<{ id: ThemePreference; label: string; icon: IconName }> = [
  { id: "light", label: "Claro", icon: "sun" },
  { id: "dark", label: "Escuro", icon: "moon" },
  { id: "system", label: "Sistema", icon: "monitor" },
];

function AppearanceSection() {
  const { colors, preference, setPreference } = useTheme();
  return (
    <Section title="Aparência">
      <View
        style={[
          styles.themeRow,
          { backgroundColor: colors.surfaceSubtle, borderColor: colors.border },
        ]}
      >
        {themeChoices.map((choice) => {
          const selected = preference === choice.id;
          return (
            <Pressable
              key={choice.id}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => setPreference(choice.id)}
              style={[styles.themePill, selected && { backgroundColor: colors.surfaceElevated }]}
            >
              <Icon name={choice.icon} size={14} color={selected ? colors.primary : colors.muted} />
              <Text
                style={[
                  styles.themePillText,
                  {
                    color: selected ? colors.text : colors.muted,
                    fontWeight: selected ? "600" : "500",
                  },
                ]}
              >
                {choice.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </Section>
  );
}

export function Settings(props: ScreenProps & { initialPage?: PageId }) {
  const [page, setPage] = useState<PageId | null>(props.initialPage ?? null);
  const allowed = pages.filter(([, , permission]) =>
    roleHasPermission(props.user.role, permission),
  );
  const selected = allowed.find(([id]) => id === page);
  useEffect(() => {
    if (!selected) return undefined;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      setPage(null);
      return true;
    });
    return () => listener.remove();
  }, [selected]);
  if (selected) {
    const [, title, , Current, icon] = selected;
    return (
      <Screen title={title} icon={icon}>
        <Action
          icon="arrow-left"
          variant="ghost"
          label="Todas as configurações"
          onPress={() => setPage(null)}
        />
        <Current {...props} />
      </Screen>
    );
  }
  return (
    <Screen
      title="Configurações"
      icon="settings"
      subtitle="Perfil, clínica, segurança e integrações."
    >
      <AppearanceSection />
      {groups.map((group) => {
        const items = group.ids.flatMap((id) => allowed.filter(([candidate]) => candidate === id));
        if (!items.length) return null;
        return (
          <Section key={group.title} title={group.title}>
            {items.map(([id, title, , , icon], index) => (
              <Row
                key={id}
                title={title}
                icon={icon}
                last={index === items.length - 1}
                onPress={() => setPage(id)}
              />
            ))}
          </Section>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  themeRow: {
    flexDirection: "row",
    borderRadius: 10,
    borderWidth: 1,
    padding: 3,
    gap: 2,
  },
  themePill: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    minHeight: 38,
    borderRadius: 7,
  },
  themePillText: { fontSize: 13 },
});
