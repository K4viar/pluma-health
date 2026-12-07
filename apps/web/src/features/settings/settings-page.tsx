import { roleHasPermission } from "@medsuite/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  Bell,
  BriefcaseMedical,
  CalendarClock,
  DatabaseBackup,
  Plug,
  Package,
  Settings,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import {
  getAppSettings,
  getEnvironment,
  getSession,
  getSettingsStatus,
  queryKeys,
} from "../../lib/api";
import { useWebSocketStatus } from "../websocket";
import { GeneralSettingsSection, BackupSettings } from "./general-settings-section";
import { AiSettingsSection } from "./ai-settings-section";
import { LocalResourcesSection } from "./local-resources-section";
import { IntegrationsSection } from "./integrations-section";
import { NotificationsSettingsSection } from "./notifications-settings-section";
import { PairingPanel } from "./pairing-panel";
import { ScheduleSettingsSection } from "./schedule-settings-section";
import { ServicesSettingsSection } from "./services-settings-section";
import { TrashDataSection } from "./trash-data-section";
import { TelemetrySettingsSection } from "./telemetry-settings-section";
import { UsersPanel } from "./users-panel";
import { nativeVault } from "../../lib/api/native-vault";
import { useAccessScope } from "../../lib/access-scope";
import { vaultStatusKey } from "../../lib/native-private-state";
import { VaultDeltaPanel } from "./vault-delta-panel";

type SettingsSectionId =
  | "general"
  | "ai"
  | "telemetry"
  | "resources"
  | "schedule"
  | "services"
  | "notifications"
  | "team"
  | "data"
  | "trash"
  | "integrations";

const settingsSections = [
  { id: "general", label: "Geral e segurança", icon: Settings },
  { id: "ai", label: "Preparar IA", icon: Sparkles },
  { id: "telemetry", label: "Privacidade e diagnósticos", icon: Activity },
  { id: "resources", label: "Recursos locais", icon: Package },
  { id: "schedule", label: "Agenda e disponibilidade", icon: CalendarClock },
  { id: "services", label: "Serviços", icon: BriefcaseMedical },
  { id: "notifications", label: "Notificações", icon: Bell },
  { id: "team", label: "Equipe e sessões", icon: Users },
  { id: "data", label: "Backup e dados", icon: DatabaseBackup },
  { id: "trash", label: "Lixeira", icon: Trash2 },
  { id: "integrations", label: "Integrações e API", icon: Plug },
] as const satisfies readonly { id: SettingsSectionId; label: string; icon: typeof Settings }[];

function resolveSettingsSection(raw: string | null): SettingsSectionId {
  switch (raw) {
    case "schedule":
    case "ai":
    case "telemetry":
    case "resources":
    case "services":
    case "notifications":
    case "team":
    case "data":
    case "trash":
    case "integrations":
      return raw;
    default:
      return "general";
  }
}

export function SettingsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const activeSection =
    location.pathname === "/settings/trash"
      ? "trash"
      : resolveSettingsSection(new URLSearchParams(location.searchStr).get("section"));
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const authenticated = Boolean(session.data?.authenticated);
  const access = useAccessScope();
  const vault = useQuery({
    queryKey: vaultStatusKey(access),
    queryFn: ({ signal }) => nativeVault.status(signal),
    enabled: authenticated && activeSection === "data",
  });
  const status = useQuery({
    queryKey: queryKeys.settingsStatus,
    queryFn: getSettingsStatus,
    enabled: authenticated && activeSection === "general",
  });
  const environment = useQuery({
    queryKey: queryKeys.environment,
    queryFn: ({ signal }) => getEnvironment(signal),
    enabled: authenticated && activeSection === "general",
    staleTime: 60_000,
  });
  const settings = useQuery({
    queryKey: queryKeys.appSettings,
    queryFn: getAppSettings,
    enabled: authenticated && activeSection === "general",
    refetchOnWindowFocus: false,
  });
  const socket = useWebSocketStatus();
  const user = session.data?.user;
  const manage = Boolean(user && roleHasPermission(user.role, "settings:manage"));
  const canManageUsers = Boolean(user && roleHasPermission(user.role, "users:manage"));
  const canConfigureAi = Boolean(user && roleHasPermission(user.role, "clinical:write"));

  function selectSection(section: SettingsSectionId) {
    void navigate({
      to: "/settings",
      search: section === "general" ? {} : { section },
    });
  }

  return (
    <div className="grid gap-3 md:gap-4">
      <header>
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
          Configurações
        </h1>
        <p className="hidden text-xs text-clinical-muted sm:block">
          Segurança, perfil local, cofre criptografado, agenda, notificações, integrações e rotinas
          administrativas.
        </p>
      </header>
      <div className="grid gap-3 md:gap-4 lg:grid-cols-[210px_minmax(0,1fr)] lg:items-start">
        <nav
          aria-label="Seções de configurações"
          className="flex gap-1 overflow-x-auto pb-0.5 lg:sticky lg:top-16 lg:flex-col lg:overflow-visible lg:pb-0"
        >
          {settingsSections
            .filter(({ id }) =>
              id === "resources" || id === "telemetry" ? manage : id !== "ai" || canConfigureAi,
            )
            .map(({ id, label, icon: Icon }) => {
              const active = activeSection === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => selectSection(id)}
                  className={`flex min-h-8 shrink-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary md:text-[13px] lg:min-h-8 lg:w-full ${
                    active
                      ? "bg-clinical-primary/10 text-clinical-primary"
                      : "text-clinical-muted hover:bg-clinical-surface-subtle hover:text-clinical-text"
                  }`}
                >
                  <Icon size={15} aria-hidden="true" className="shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
        </nav>

        <div className="grid min-w-0 gap-3 md:gap-4">
          {activeSection === "general" ? (
            <GeneralSettingsSection
              canManageUsers={canManageUsers}
              connected={socket.status === "connected"}
              environment={environment.data}
              manage={manage}
              settings={settings.data}
              status={status.data}
              user={user}
            />
          ) : null}

          {activeSection === "ai" && canConfigureAi ? <AiSettingsSection key={user?.id} /> : null}
          {activeSection === "telemetry" && manage ? <TelemetrySettingsSection /> : null}
          {activeSection === "resources" && manage ? (
            <LocalResourcesSection
              key={new URLSearchParams(location.searchStr).get("resource") ?? "default"}
            />
          ) : null}

          {activeSection === "schedule" ? <ScheduleSettingsSection /> : null}
          {activeSection === "services" ? <ServicesSettingsSection /> : null}
          {activeSection === "notifications" ? <NotificationsSettingsSection /> : null}

          {activeSection === "team" ? (
            <>
              <UsersPanel ownId={canManageUsers ? user?.id : undefined} />
              {manage ? <PairingPanel /> : null}
            </>
          ) : null}

          {activeSection === "data" ? (
            <>
              <BackupSettings manage={manage} />
              {manage && vault.data && !vault.data.managed ? <VaultDeltaPanel /> : null}
              <TrashDataSection view="overview" />
            </>
          ) : null}

          {activeSection === "trash" ? <TrashDataSection view="trash" /> : null}
          {activeSection === "integrations" ? <IntegrationsSection /> : null}
        </div>
      </div>
    </div>
  );
}
