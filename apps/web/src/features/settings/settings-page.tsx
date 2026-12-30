import { roleHasPermission, type Permission } from "@pluma/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  Bell,
  BriefcaseMedical,
  CalendarClock,
  ChevronRight,
  DatabaseBackup,
  FileText,
  Lock,
  Package,
  Plug,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  Users,
  Wifi,
} from "lucide-react";
import {
  getAppSettings,
  getEnvironment,
  getSession,
  getSettingsStatus,
  queryKeys,
} from "../../lib/api";
import { Button, Panel } from "../../components/ui/primitives";
import { RowsSkeleton } from "../ui-feedback";
import { LazySection } from "../../components/lazy-section";
import { lazy } from "react";
import { nativeVault } from "../../lib/api/native-vault";
import { useAccessScope } from "../../lib/access-scope";
import { vaultStatusKey } from "../../lib/native-private-state";
// Each settings section is its own chunk, preloaded on nav hover/focus;
// opening settings no longer parses backup, vault-delta, Vidaas, local
// resources and every other section up front.
const sectionLoaders = {
  general: () => import("./general-settings-section"),
  access: () => import("./local-access-settings"),
  schedule: () => import("./schedule-settings-section"),
  services: () => import("./services-settings-section"),
  notifications: () => import("./notifications-settings-section"),
  trash: () => import("./trash-data-section"),
  vault: () => import("./vault-security-panel"),
  data: () => Promise.all([import("./general-settings-section"), import("./vault-delta-panel")]),
  team: () => Promise.all([import("./users-panel"), import("./pairing-panel")]),
  telemetry: () => import("./telemetry-settings-section"),
  resources: () => import("./local-resources-section"),
  ai: () => import("./ai-settings-section"),
  integrations: () => import("./integrations-section"),
  documents: () => import("./document-settings-form"),
} as const;
const SecuritySection = lazy(async () => ({
  default: (await import("./security-section")).SecuritySection,
}));
const GeneralSettingsSection = lazy(async () => ({
  default: (await sectionLoaders.general()).GeneralSettingsSection,
}));
const BackupSettings = lazy(async () => ({
  default: (await sectionLoaders.general()).BackupSettings,
}));
const DesktopLocalDataPanel = lazy(async () => ({
  default: (await sectionLoaders.general()).DesktopLocalDataPanel,
}));
const EndpointSettings = lazy(async () => ({
  default: (await sectionLoaders.access()).EndpointSettings,
}));
const NetworkSettings = lazy(async () => ({
  default: (await sectionLoaders.access()).NetworkSettings,
}));
const ScheduleSettingsSection = lazy(async () => ({
  default: (await sectionLoaders.schedule()).ScheduleSettingsSection,
}));
const ServicesSettingsSection = lazy(async () => ({
  default: (await sectionLoaders.services()).ServicesSettingsSection,
}));
const NotificationsSettingsSection = lazy(async () => ({
  default: (await sectionLoaders.notifications()).NotificationsSettingsSection,
}));
const TrashDataSection = lazy(async () => ({
  default: (await sectionLoaders.trash()).TrashDataSection,
}));
const VaultSecurityPanel = lazy(async () => ({
  default: (await sectionLoaders.vault()).VaultSecurityPanel,
}));
const VaultDeltaPanel = lazy(async () => ({
  default: (await import("./vault-delta-panel")).VaultDeltaPanel,
}));
const UsersPanel = lazy(async () => ({
  default: (await import("./users-panel")).UsersPanel,
}));
const PairingPanel = lazy(async () => ({
  default: (await import("./pairing-panel")).PairingPanel,
}));
const TelemetrySettingsSection = lazy(async () => ({
  default: (await sectionLoaders.telemetry()).TelemetrySettingsSection,
}));
const LocalResourcesSection = lazy(async () => ({
  default: (await sectionLoaders.resources()).LocalResourcesSection,
}));
const AiSettingsSection = lazy(async () => ({
  default: (await sectionLoaders.ai()).AiSettingsSection,
}));
const IntegrationsSection = lazy(async () => ({
  default: (await sectionLoaders.integrations()).IntegrationsSection,
}));
const DocumentSettingsForm = lazy(async () => ({
  default: (await sectionLoaders.documents()).DocumentSettingsForm,
}));

type SettingsSectionId =
  | "general"
  | "access"
  | "schedule"
  | "services"
  | "notifications"
  | "trash"
  | "vault"
  | "data"
  | "team"
  | "telemetry"
  | "resources"
  | "ai"
  | "integrations"
  | "documents";

const dailySections = [
  { id: "general", label: "Perfil", icon: UserRound },
  { id: "access", label: "Acesso local e Tailscale", icon: Wifi },
  { id: "schedule", label: "Agenda e disponibilidade", icon: CalendarClock },
  { id: "services", label: "Serviços", icon: BriefcaseMedical },
  { id: "notifications", label: "Notificações", icon: Bell },
  { id: "trash", label: "Lixeira", icon: Trash2 },
] as const satisfies readonly { id: SettingsSectionId; label: string; icon: typeof UserRound }[];

const adminSections = [
  { id: "vault", label: "Cofre e segurança", icon: Lock, permission: "settings:manage" },
  { id: "data", label: "Backup e dados", icon: DatabaseBackup, permission: "settings:manage" },
  { id: "team", label: "Equipe e pareamento", icon: Users, permission: "settings:manage" },
  {
    id: "telemetry",
    label: "Privacidade e diagnósticos",
    icon: Activity,
    permission: "settings:manage",
  },
  { id: "resources", label: "Recursos locais", icon: Package, permission: "settings:manage" },
  { id: "ai", label: "Preparar IA", icon: Sparkles, permission: "clinical:write" },
  { id: "integrations", label: "Integrações e API", icon: Plug, permission: "settings:manage" },
  { id: "documents", label: "Documentos", icon: FileText, permission: "settings:manage" },
] as const satisfies readonly {
  id: SettingsSectionId;
  label: string;
  icon: typeof Lock;
  permission: Permission;
}[];

const adminSectionPermission = new Map<SettingsSectionId, Permission>(
  adminSections.map(({ id, permission }) => [id, permission]),
);

function resolveSettingsSection(raw: string | null): SettingsSectionId {
  switch (raw) {
    case "access":
    case "schedule":
    case "services":
    case "notifications":
    case "trash":
    case "vault":
    case "data":
    case "team":
    case "telemetry":
    case "resources":
    case "ai":
    case "integrations":
    case "documents":
      return raw;
    default:
      return "general";
  }
}

function AdminRestrictedNotice({ onBack }: { onBack: () => void }) {
  return (
    <Panel>
      <div className="grid gap-2.5">
        <h2 className="text-sm font-semibold md:text-base">Seção restrita ao administrador</h2>
        <p className="text-sm text-clinical-muted">
          Cofre, backups, equipe, telemetria, recursos locais, integrações, documentos e preparação
          de IA só podem ser acessados por quem tem a permissão de administração. Seu perfil, sua
          agenda e suas notificações continuam disponíveis.
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="justify-self-start"
          onClick={onBack}
        >
          Voltar ao perfil
        </Button>
      </div>
    </Panel>
  );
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
  const user = session.data?.user;
  const manage = Boolean(user && roleHasPermission(user.role, "settings:manage"));
  const canReadSettings = Boolean(user && roleHasPermission(user.role, "settings:read"));
  const canManageUsers = Boolean(user && roleHasPermission(user.role, "users:manage"));
  const canBindCalendar = Boolean(user && roleHasPermission(user.role, "clinical:write"));
  const visibleDailySections = canReadSettings
    ? dailySections
    : dailySections.filter(({ id }) => id === "general");
  const canAccessSection = (id: SettingsSectionId) => {
    if (!canReadSettings) return id === "general";
    const required = adminSectionPermission.get(id);
    return !required || Boolean(user && roleHasPermission(user.role, required));
  };
  const visibleAdminSections = adminSections.filter(({ id }) => canAccessSection(id));
  const vault = useQuery({
    queryKey: vaultStatusKey(access),
    queryFn: ({ signal }) => nativeVault.status(signal),
    enabled: authenticated && manage && activeSection === "data",
  });
  const status = useQuery({
    queryKey: queryKeys.settingsStatus,
    queryFn: getSettingsStatus,
    enabled: authenticated && canReadSettings && activeSection === "access",
  });
  const environment = useQuery({
    queryKey: queryKeys.environment,
    queryFn: ({ signal }) => getEnvironment(signal),
    enabled: authenticated && canReadSettings && activeSection === "access",
    staleTime: 60_000,
  });
  const settings = useQuery({
    queryKey: queryKeys.appSettings,
    queryFn: getAppSettings,
    enabled: authenticated && manage && activeSection === "documents",
    refetchOnWindowFocus: false,
  });

  function selectSection(section: SettingsSectionId) {
    void navigate({
      to: "/settings",
      search: section === "general" ? {} : { section },
    });
  }

  function renderSectionButton({
    id,
    label,
    icon: Icon,
  }: {
    id: SettingsSectionId;
    label: string;
    icon: typeof UserRound;
  }) {
    const active = activeSection === id;
    return (
      <button
        key={id}
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={() => selectSection(id)}
        onMouseEnter={() => void sectionLoaders[id]().catch(() => {})}
        onFocus={() => void sectionLoaders[id]().catch(() => {})}
        className={`flex min-h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary lg:min-h-9 lg:w-full lg:whitespace-normal ${
          active
            ? "bg-clinical-primary/10 text-clinical-primary"
            : "text-clinical-muted hover:bg-clinical-surface-subtle hover:text-clinical-text"
        }`}
      >
        <Icon size={15} aria-hidden="true" className="shrink-0" />
        <span>{label}</span>
      </button>
    );
  }

  return (
    <div className="grid min-w-0 gap-4">
      <header>
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
          Configurações
        </h1>
      </header>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start">
        <div className="relative min-w-0 lg:sticky lg:top-14 lg:self-start">
          <nav
            aria-label="Seções de configurações"
            className="flex min-w-0 gap-1 overflow-x-auto pr-8 pb-0.5 lg:max-h-[calc(100dvh-4rem)] lg:flex-col lg:overflow-y-auto lg:pr-0 lg:pb-0"
          >
            <p className="hidden px-2.5 pt-1 text-[11px] font-semibold tracking-wide text-clinical-muted uppercase lg:block">
              Perfil e agenda
            </p>
            {visibleDailySections.map(renderSectionButton)}
            {visibleAdminSections.length > 0 ? (
              <>
                <span
                  aria-hidden="true"
                  className="mx-1 my-1.5 w-px shrink-0 bg-clinical-border lg:hidden"
                />
                <p className="hidden items-center gap-1.5 px-2.5 pt-4 text-[11px] font-semibold tracking-wide text-clinical-muted uppercase lg:flex">
                  <ShieldCheck size={12} aria-hidden="true" />
                  Administração
                </p>
                {visibleAdminSections.map(renderSectionButton)}
              </>
            ) : null}
          </nav>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 flex w-10 items-center justify-end bg-gradient-to-l from-clinical-bg via-clinical-bg/80 to-transparent lg:hidden"
          >
            <ChevronRight size={16} className="text-clinical-muted" />
          </div>
        </div>

        <div className="grid min-w-0 gap-6">
          {!canAccessSection(activeSection) ? (
            <AdminRestrictedNotice onBack={() => selectSection("general")} />
          ) : (
            <LazySection
              resetKey={activeSection}
              fallback={
                <Panel>
                  <output className="mb-3 block text-sm text-clinical-muted">
                    Carregando seção…
                  </output>
                  <RowsSkeleton label="Carregando seção" rows={4} />
                </Panel>
              }
            >
              {activeSection === "general" ? (
                canReadSettings ? (
                  <GeneralSettingsSection canBindCalendar={canBindCalendar} user={user} />
                ) : user ? (
                  <SecuritySection key={user.id} user={user} />
                ) : null
              ) : null}

              {activeSection === "access" && (environment.isError || status.isError) ? (
                <Panel>
                  <p role="alert" className="mb-2 text-sm text-clinical-danger-ink">
                    Não foi possível consultar os endereços do servidor.
                  </p>
                  <Button
                    variant="secondary"
                    disabled={environment.isFetching || status.isFetching}
                    onClick={() => {
                      void environment.refetch();
                      void status.refetch();
                    }}
                  >
                    Tentar novamente
                  </Button>
                </Panel>
              ) : activeSection === "access" ? (
                <>
                  <EndpointSettings
                    environment={environment.data}
                    status={status.data}
                    canMintToken={manage}
                  />
                  <NetworkSettings status={status.data} />
                </>
              ) : null}

              {activeSection === "schedule" ? <ScheduleSettingsSection /> : null}
              {activeSection === "services" ? <ServicesSettingsSection /> : null}
              {activeSection === "notifications" ? <NotificationsSettingsSection /> : null}
              {activeSection === "trash" ? <TrashDataSection /> : null}

              {activeSection === "vault" ? <VaultSecurityPanel /> : null}

              {activeSection === "data" ? (
                <>
                  <BackupSettings manage={manage} />
                  {vault.data && !vault.data.managed ? <VaultDeltaPanel /> : null}
                  {manage ? <DesktopLocalDataPanel /> : null}
                </>
              ) : null}

              {activeSection === "team" ? (
                <>
                  <UsersPanel ownId={canManageUsers ? user?.id : undefined} />
                  <PairingPanel />
                </>
              ) : null}

              {activeSection === "telemetry" ? <TelemetrySettingsSection /> : null}
              {activeSection === "resources" ? (
                <LocalResourcesSection
                  key={new URLSearchParams(location.searchStr).get("resource") ?? "default"}
                />
              ) : null}
              {activeSection === "ai" ? <AiSettingsSection key={user?.id} manage={manage} /> : null}
              {activeSection === "integrations" ? <IntegrationsSection /> : null}

              {activeSection === "documents" ? (
                settings.data ? (
                  <DocumentSettingsForm initial={settings.data} editable={manage} />
                ) : settings.isError ? (
                  <Panel>
                    <p role="alert" className="mb-2 text-sm text-clinical-danger-ink">
                      Não foi possível carregar o cabeçalho de documentos.
                    </p>
                    <Button
                      variant="secondary"
                      disabled={settings.isFetching}
                      onClick={() => void settings.refetch()}
                    >
                      Tentar novamente
                    </Button>
                  </Panel>
                ) : (
                  <Panel>
                    <RowsSkeleton label="Carregando cabeçalho de documentos" rows={3} />
                  </Panel>
                )
              ) : null}
            </LazySection>
          )}
        </div>
      </div>
    </div>
  );
}
