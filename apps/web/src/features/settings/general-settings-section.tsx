import { roleHasPermission } from "@medsuite/contracts/permissions";
import { SigningDiagnosticsPanel } from "./signing-diagnostics-panel";
import type { UserSession } from "@medsuite/contracts/auth";
import type { AppSettings } from "@medsuite/contracts/settings";
import { ThemeToggle, useTheme } from "@medsuite/medcalc-ui";
import { usePerformanceMode } from "@medsuite/ui";
import { useId, useState } from "react";
import { ClinicalMacrosDialog } from "../../components/clinical-editor-macros-dialog";
import { Button, Field, LoadingNotice, Panel, Select } from "../../components/ui/primitives";
import type { getEnvironment, getSettingsStatus } from "../../lib/api";
import { useClinicalMacros, useEditorPreferences } from "../../lib/editor-preferences";
import { NativeBackupPanel } from "../native-backup-panel";
import { DocumentSettingsForm } from "./document-settings-form";
import { EndpointSettings, NetworkSettings } from "./local-access-settings";
import { PairingPanel } from "./pairing-panel";
import { SecuritySection } from "./security-section";
import { UsersPanel, settingsRoles } from "./users-panel";

function AppearanceSettingsPanel() {
  const { theme } = useTheme();
  const performance = usePerformanceMode();
  const performanceInputId = useId();
  const themeDescription = {
    light: "Modo claro ativo em todo o prontuário e nas calculadoras.",
    dark: "Modo escuro ativo em todo o prontuário e nas calculadoras.",
    system: "Acompanha automaticamente a preferência claro/escuro do sistema operacional.",
  }[theme];

  return (
    <Panel>
      <div className="grid gap-2.5" data-testid="appearance-settings-panel">
        <div>
          <h2 className="text-sm font-semibold md:text-base">Aparência</h2>
          <p className="text-xs text-clinical-muted">Tema visual e animações deste dispositivo.</p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2.5">
          <div className="min-w-0">
            <p className="text-xs font-medium text-clinical-text md:text-sm">Tema da interface</p>
            <p className="text-[11px] text-clinical-muted">{themeDescription}</p>
          </div>
          <ThemeToggle />
        </div>

        <div className="flex items-start gap-2.5 rounded-md border border-clinical-border p-2.5 text-xs md:text-sm">
          <input
            id={performanceInputId}
            type="checkbox"
            checked={performance.enabled}
            onChange={(event) => performance.setEnabled(event.target.checked)}
            className="mt-0.5 size-4 cursor-pointer rounded border-clinical-border-strong accent-clinical-primary"
          />
          <label htmlFor={performanceInputId} className="grid cursor-pointer gap-0.5">
            <span className="font-medium text-clinical-text">Modo performance</span>
            <span className="text-[11px] text-clinical-muted">
              Reduz transições e animações para priorizar resposta imediata.
            </span>
          </label>
        </div>
      </div>
    </Panel>
  );
}

const editorSettingsFields = [
  {
    key: "fontSize",
    label: "Tamanho da fonte",
    options: [
      ["compact", "Compacto (13 px)"],
      ["normal", "Padrão (14 px)"],
      ["comfortable", "Confortável (16 px)"],
    ],
  },
  {
    key: "lineHeight",
    label: "Espaçamento entre linhas",
    options: [
      ["compact", "Compacto (1,5)"],
      ["normal", "Padrão (1,65)"],
      ["relaxed", "Amplo (1,85)"],
    ],
  },
  {
    key: "readingWidth",
    label: "Largura de leitura",
    options: [
      ["comfortable", "Confortável (72 colunas)"],
      ["full", "Largura total"],
    ],
  },
] as const;

function EditorSettingsPanel() {
  const { preferences, updatePreferences, resetPreferences } = useEditorPreferences();
  const { macros } = useClinicalMacros();
  const [macrosOpen, setMacrosOpen] = useState(false);

  return (
    <Panel>
      <div className="grid gap-2.5">
        <div>
          <h2 className="text-sm font-semibold md:text-base">Editor clínico</h2>
          <p className="text-xs text-clinical-muted">Preferências de leitura deste dispositivo.</p>
        </div>
        <div className="grid gap-2.5 rounded-md border border-clinical-border p-2.5 sm:grid-cols-3">
          {editorSettingsFields.map(({ key, label, options }) => (
            <Field key={key} label={label}>
              <Select
                value={preferences[key]}
                onChange={(event) => {
                  const option = options.find(([value]) => value === event.target.value);
                  if (option) updatePreferences({ [key]: option[0] });
                }}
              >
                {options.map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </Select>
            </Field>
          ))}
          <label className="flex w-fit cursor-pointer items-center gap-2.5 text-xs font-medium sm:col-span-3 md:text-sm">
            <input
              type="checkbox"
              checked={preferences.showWordCount}
              onChange={(event) => updatePreferences({ showWordCount: event.target.checked })}
              className="size-4 shrink-0 cursor-pointer rounded border-clinical-border-strong accent-clinical-primary"
            />
            Exibir contador de palavras e caracteres
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2.5">
          <div>
            <p className="text-xs font-medium text-clinical-text md:text-sm">Macros de texto (;)</p>
            <p className="text-[11px] text-clinical-muted">{macros.length} macros configuradas</p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={() => setMacrosOpen(true)}>
            Gerenciar macros
          </Button>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="justify-self-start"
          onClick={resetPreferences}
        >
          Restaurar padrões
        </Button>
      </div>
      <ClinicalMacrosDialog open={macrosOpen} onClose={() => setMacrosOpen(false)} />
    </Panel>
  );
}

export function GeneralSettingsSection({
  canManageUsers,
  connected,
  environment,
  manage,
  settings,
  status,
  user,
}: {
  canManageUsers: boolean;
  connected: boolean;
  environment: Awaited<ReturnType<typeof getEnvironment>> | undefined;
  manage: boolean;
  settings: AppSettings | undefined;
  status: Awaited<ReturnType<typeof getSettingsStatus>> | undefined;
  user: UserSession | null | undefined;
}) {
  return (
    <>
      <AppearanceSettingsPanel />
      <EditorSettingsPanel />
      <div className="grid gap-3 md:gap-4 xl:grid-cols-2">
        <Panel>
          <h2 className="text-sm font-semibold md:text-base">Sessão ativa</h2>
          <dl className="mt-2 divide-y divide-clinical-border/60 text-xs">
            <div className="flex items-baseline justify-between gap-3 py-1.5">
              <dt className="text-clinical-muted">Profissional</dt>
              <dd className="text-right font-medium text-clinical-text">{user?.name ?? "—"}</dd>
            </div>
            {user?.crm ? (
              <div className="flex items-baseline justify-between gap-3 py-1.5">
                <dt className="text-clinical-muted">CRM / UF</dt>
                <dd className="text-right font-medium text-clinical-text">{user.crm}</dd>
              </div>
            ) : null}
            {user?.specialty ? (
              <div className="flex items-baseline justify-between gap-3 py-1.5">
                <dt className="text-clinical-muted">Especialidade</dt>
                <dd className="text-right font-medium text-clinical-text">{user.specialty}</dd>
              </div>
            ) : null}
            <div className="flex items-baseline justify-between gap-3 py-1.5">
              <dt className="text-clinical-muted">Perfil de acesso</dt>
              <dd className="text-right font-medium text-clinical-text">
                {settingsRoles.find((role) => role.value === user?.role)?.label ?? "—"}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 py-1.5">
              <dt className="text-clinical-muted">Conexão em tempo real</dt>
              <dd className="text-right font-medium text-clinical-text">
                {connected ? "Conectado" : "Reconectando ao servidor"}
              </dd>
            </div>
          </dl>
        </Panel>
        <NetworkSettings status={status} />
      </div>
      {user ? <SecuritySection key={user.id} user={user} canManageVault={manage} /> : null}
      <Panel>
        <h2 className="text-sm font-semibold md:text-base">Assinatura digital ICP-Brasil</h2>
        <div className="mt-2 grid gap-2 text-xs">
          {user && roleHasPermission(user.role, "clinical:write") && <SigningDiagnosticsPanel />}
          <p>
            Configure seu CRM no perfil. Na primeira assinatura, informe seu CPF se solicitado. O
            vínculo só é criado após verificar o certificado. O VIDaaS em nuvem exige um canal
            habilitado pela Valid; os assinadores locais não exigem esse canal.
          </p>
          <a
            className="underline"
            href="https://certificadodigital.cfm.org.br/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Solicitar certificado gratuito do CFM
          </a>
          <a
            className="underline"
            href="https://validcertificadora.com.br/pages/certificado-em-nuvem"
            target="_blank"
            rel="noopener noreferrer"
          >
            Instalar VIDaaS Connect (Windows / macOS)
          </a>
          <a
            className="underline"
            href="https://artefatos-assinador.serpro.gov.br/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Instalar Assinador SERPRO (Windows / macOS / Linux)
          </a>
          <p>
            No Windows, o certificado instalado pode assinar o próprio PDF. No SERPRO, preserve o
            PDF e a assinatura .p7s. O uso depende da compatibilidade do driver e da validação da
            cadeia.
          </p>
        </div>
      </Panel>
      <EndpointSettings environment={environment} canMintToken={manage} />
      {settings ? (
        <DocumentSettingsForm initial={settings} editable={manage} />
      ) : (
        <Panel>
          <LoadingNotice kind="load">Carregando cabeçalho de documentos...</LoadingNotice>
        </Panel>
      )}
      <UsersPanel ownId={canManageUsers ? user?.id : undefined} />
      <BackupSettings manage={manage} />
      {manage ? <PairingPanel /> : null}
      <Panel>
        <h2 className="text-lg font-semibold">Documentação</h2>
        <div className="mt-3 flex flex-wrap gap-4 text-sm">
          <a
            className="text-clinical-primary underline underline-offset-2"
            href="/docs/security-compliance.md"
            target="_blank"
            rel="noreferrer"
          >
            Segurança e lacunas de conformidade
          </a>
          <a
            className="text-clinical-primary underline underline-offset-2"
            href="/docs/access-local.md"
            target="_blank"
            rel="noreferrer"
          >
            Configuração LAN/Tailscale
          </a>
        </div>
      </Panel>
    </>
  );
}

export function BackupSettings({ manage }: { manage: boolean }) {
  return manage ? (
    <NativeBackupPanel />
  ) : (
    <Panel>
      <p className="text-sm text-clinical-muted">
        Cópias de segurança e restauração são gerenciadas pelo administrador.
      </p>
    </Panel>
  );
}
