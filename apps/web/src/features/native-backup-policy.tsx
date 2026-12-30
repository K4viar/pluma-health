import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { NativeBackupPolicy } from "@pluma/contracts/vault-jobs";
import { Button, Field, Input, Panel } from "../components/ui/primitives";
import { nativeBackups } from "../lib/api/native-backups";
import { queryKeys } from "../lib/api/query-keys";
import { ErrorNotice } from "./ui-feedback";

/** "1440" -> "1 dia"; "90" -> "1 h 30 min"; below an hour stays in minutes. */
function formatIntervalMinutes(value: string): string | null {
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes < 60) return null;
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return days === 1 ? "1 dia" : `${days} dias`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hourLabel = hours === 1 ? "1 hora" : `${hours} horas`;
  return rest ? `${hourLabel} e ${rest} min` : hourLabel;
}

export function BackupPolicyForm({
  policy,
  local,
}: {
  policy: NativeBackupPolicy;
  local: boolean;
}) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(Boolean(policy.clinicalArchive) && policy.enabled);
  const [timestampFrequency, setTimestampFrequency] = useState<
    "off" | "consultation" | "daily" | "weekly" | "monthly"
  >(policy.timestamp?.frequency ?? "off");
  const [timestampEndpoint, setTimestampEndpoint] = useState(policy.timestamp?.endpoint ?? "");
  const [timestampPem, setTimestampPem] = useState(
    (policy.timestamp?.trustedCertificates ?? []).join("\n"),
  );
  const [timestampOid, setTimestampOid] = useState(policy.timestamp?.policyOid ?? "");
  const [timestampRevocation, setTimestampRevocation] = useState(
    policy.timestamp?.requireRevocationEvidence ?? true,
  );

  const recovery = policy.recoveryRoutine;
  const [recoveryEnabled, setRecoveryEnabled] = useState(
    recovery?.enabled ?? (!policy.clinicalArchive && policy.enabled),
  );
  const [recoveryIntervalEnabled, setRecoveryIntervalEnabled] = useState(
    recovery?.intervalEnabled ?? true,
  );
  const [recoveryInterval, setRecoveryInterval] = useState(
    String(recovery?.intervalMinutes ?? (!policy.clinicalArchive ? policy.intervalMinutes : 1440)),
  );
  const [recoveryDaily, setRecoveryDaily] = useState(Boolean(recovery?.dailyAt));
  const [recoveryTime, setRecoveryTime] = useState(recovery?.dailyAt ?? "23:00");
  const [recoveryClose, setRecoveryClose] = useState(recovery?.onClose ?? false);
  const [recoveryLock, setRecoveryLock] = useState(recovery?.onLock ?? false);
  const [recoveryDirectory, setRecoveryDirectory] = useState(
    recovery?.directory ?? policy.directory,
  );
  const [recoveryMirrors, setRecoveryMirrors] = useState(
    (
      recovery?.mirrorDirectories ??
      (!policy.clinicalArchive ? policy.mirrorDirectories : []) ??
      []
    ).join("\n"),
  );
  const [deduplicate, setDeduplicate] = useState(recovery?.deduplicate ?? false);
  const [transcripts, setTranscripts] = useState(policy.clinicalArchive?.transcripts ?? false);
  const [drafts, setDrafts] = useState(policy.clinicalArchive?.drafts ?? false);
  const [scheduling, setScheduling] = useState(policy.clinicalArchive?.scheduling ?? false);
  const [compressionLevel, setCompressionLevel] = useState(policy.compressionLevel ?? 6);
  const [onLock, setOnLock] = useState(policy.onLock ?? false);
  const [intervalEnabled, setIntervalEnabled] = useState(policy.intervalEnabled !== false);
  const [interval, setInterval] = useState(String(policy.intervalMinutes));
  const [afterConsultation, setAfterConsultation] = useState(
    policy.clinicalArchive ? (policy.afterConsultation ?? true) : true,
  );
  const [onClose, setOnClose] = useState(policy.onClose ?? false);
  const [dailyEnabled, setDailyEnabled] = useState(Boolean(policy.dailyAt));
  const [dailyAt, setDailyAt] = useState(policy.dailyAt ?? "20:00");
  const [timezone, setTimezone] = useState(policy.timezone ?? "America/Sao_Paulo");
  const [directory, setDirectory] = useState(
    policy.clinicalArchive ? policy.directory : policy.directory + "-clinical",
  );
  const [mirrors, setMirrors] = useState(
    (policy.clinicalArchive ? (policy.mirrorDirectories ?? []) : []).join("\n"),
  );
  const [retentionEnabled, setRetentionEnabled] = useState(
    Boolean(recovery?.retention ?? (!policy.clinicalArchive ? policy.retention : null)),
  );
  const [daily, setDaily] = useState(
    String(
      recovery?.retention?.daily ??
        (!policy.clinicalArchive ? policy.retention?.daily : undefined) ??
        30,
    ),
  );
  const [weekly, setWeekly] = useState(
    String(
      recovery?.retention?.weekly ??
        (!policy.clinicalArchive ? policy.retention?.weekly : undefined) ??
        12,
    ),
  );
  const [monthly, setMonthly] = useState(
    String(
      recovery?.retention?.monthly ??
        (!policy.clinicalArchive ? policy.retention?.monthly : undefined) ??
        12,
    ),
  );
  const mutation = useMutation({
    mutationFn: () =>
      nativeBackups.setPolicy({
        enabled,
        deduplicate: false,
        clinicalArchive: { transcripts, drafts, scheduling },
        ...(local
          ? {
              recoveryRoutine: {
                enabled: recoveryEnabled,
                intervalMinutes: Number(recoveryInterval),
                intervalEnabled: recoveryIntervalEnabled,
                dailyAt: recoveryDaily ? recoveryTime : null,
                onClose: recoveryClose,
                onLock: recoveryLock,
                directory: recoveryDirectory,
                mirrorDirectories: recoveryMirrors
                  .split("\n")
                  .map((item) => item.trim())
                  .filter(Boolean),
                deduplicate,
                retention: retentionEnabled
                  ? { daily: Number(daily), weekly: Number(weekly), monthly: Number(monthly) }
                  : null,
              },
            }
          : {}),
        compressionLevel,
        onLock,
        intervalEnabled,
        intervalMinutes: Number(interval),
        afterConsultation,
        onClose,
        dailyAt: dailyEnabled ? dailyAt : null,
        timezone,
        ...(local
          ? {
              directory,
              timestamp:
                timestampFrequency === "off"
                  ? null
                  : {
                      frequency: timestampFrequency,
                      endpoint: timestampEndpoint.trim(),
                      trustedCertificates:
                        timestampPem.match(
                          /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu,
                        ) ?? [],
                      ...(timestampOid.trim() ? { policyOid: timestampOid.trim() } : {}),
                      requireRevocationEvidence: timestampRevocation,
                    },
              mirrorDirectories: mirrors
                .split("\n")
                .map((item) => item.trim())
                .filter(Boolean),
            }
          : {}),
        retention: null,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.backupPolicy }),
  });
  return (
    <Panel>
      <h2 className="text-lg font-semibold">Configuração das rotinas</h2>
      <p className="mt-2 text-sm text-clinical-muted">
        As duas rotinas são independentes, com agenda e destinos próprios. Não sincronize a pasta
        ativa do cofre.
      </p>
      {!local && !policy.clinicalArchive && (
        <p className="mt-2 text-sm text-clinical-warning-ink">
          Configure os destinos iniciais no computador servidor.
        </p>
      )}
      <form
        className="mt-4 grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <fieldset className="grid gap-4 rounded-lg border border-clinical-border p-4">
          <legend className="font-semibold">1. Histórico dos prontuários — incremental</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-clinical-primary"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            Ativar histórico clínico automático
          </label>
          <fieldset disabled={!enabled} className="grid gap-4 disabled:opacity-60">
            <div className="grid gap-2 rounded-md border border-clinical-border p-3 text-sm">
              <p>
                Prontuário concluído, documentos aprovados e adendos, dados clínicos estruturados,
                exames, áudios arquivados e suas autorizações são preservados.
              </p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={transcripts}
                  onChange={(e) => setTranscripts(e.target.checked)}
                />{" "}
                Transcrições brutas
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={drafts}
                  onChange={(e) => setDrafts(e.target.checked)}
                />{" "}
                Rascunhos e documentos não aprovados
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={scheduling}
                  onChange={(e) => setScheduling(e.target.checked)}
                />{" "}
                Agenda e agendamentos
              </label>
              <p className="text-clinical-warning-ink">
                Versões são preservadas sem rotação automática. Preserve a pasta inteira, inclusive
                .pluma-clinical-v1. Alterar categorias não remove arquivos já publicados.
              </p>
            </div>
            <Field label="Compressão antes da criptografia (novos dados)">
              <select
                className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                value={compressionLevel}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (value === 3 || value === 6 || value === 12 || value === 22)
                    setCompressionLevel(value);
                }}
              >
                <option value={3}>Rápida — Zstd 3</option>
                <option value={6}>Equilibrada — Zstd 6</option>
                <option value={12}>Alta — Zstd 12</option>
                <option value={22}>Máxima — Zstd 22</option>
              </select>
            </Field>
            {local ? (
              <fieldset className="grid gap-3 rounded-lg border border-clinical-border p-3">
                <legend className="text-sm font-semibold">
                  Carimbo de tempo que comprova a data (RFC 3161)
                </legend>
                <Field label="Frequência">
                  <select
                    className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                    value={timestampFrequency}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (
                        value === "off" ||
                        value === "consultation" ||
                        value === "daily" ||
                        value === "weekly" ||
                        value === "monthly"
                      )
                        setTimestampFrequency(value);
                    }}
                  >
                    <option value="off">Desativado</option>
                    <option value="consultation">
                      Após atendimentos (verificação a cada minuto)
                    </option>
                    <option value="daily">Diária</option>
                    <option value="weekly">Semanal</option>
                    <option value="monthly">Mensal</option>
                  </select>
                </Field>
                {timestampFrequency !== "off" ? (
                  <>
                    <Field label="URL HTTPS da autoridade de carimbo">
                      <input
                        className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                        type="url"
                        required
                        value={timestampEndpoint}
                        onChange={(event) => setTimestampEndpoint(event.target.value)}
                      />
                    </Field>
                    <Field label="Certificados de confiança (arquivo PEM)">
                      <textarea
                        className="rounded-md border border-clinical-border bg-clinical-surface p-2 font-mono text-xs"
                        required
                        rows={5}
                        value={timestampPem}
                        onChange={(event) => setTimestampPem(event.target.value)}
                      />
                    </Field>
                    <Field label="Identificador da política (OID, opcional)">
                      <input
                        className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                        value={timestampOid}
                        onChange={(event) => setTimestampOid(event.target.value)}
                      />
                    </Field>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 accent-clinical-primary"
                        checked={timestampRevocation}
                        onChange={(event) => setTimestampRevocation(event.target.checked)}
                      />{" "}
                      Exigir evidência de revogação na validação
                    </label>
                    <p className="text-sm text-clinical-muted">
                      Apenas o resumo criptográfico é transmitido. Configure uma autoridade
                      credenciada na ICP-Brasil se precisar dessa qualificação. A verificação RFC
                      3161 não comprova por si só o credenciamento. Os lotes são avaliados após as
                      20h, no fuso configurado, enquanto o cofre está aberto.
                    </p>
                  </>
                ) : null}
              </fieldset>
            ) : null}
            <fieldset className="grid gap-3 rounded-lg border border-clinical-border p-3">
              <legend className="text-sm font-semibold">Quando criar uma cópia</legend>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={onLock}
                  onChange={(event) => setOnLock(event.target.checked)}
                />
                Antes de bloquear o cofre
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={afterConsultation}
                  onChange={(event) => setAfterConsultation(event.target.checked)}
                />
                Após concluir atendimentos
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={onClose}
                  onChange={(event) => setOnClose(event.target.checked)}
                />
                Ao fechar o aplicativo, se houver alterações
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={dailyEnabled}
                  onChange={(event) => setDailyEnabled(event.target.checked)}
                />
                Diariamente em horário definido
              </label>
              {dailyEnabled ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field label="Horário diário">
                    <Input
                      type="time"
                      lang="pt-BR"
                      required
                      value={dailyAt}
                      onChange={(event) => setDailyAt(event.target.value)}
                    />
                  </Field>
                  <Field label="Fuso horário (ex.: America/Sao_Paulo)">
                    <Input
                      value={timezone}
                      required
                      onChange={(event) => setTimezone(event.target.value)}
                    />
                  </Field>
                </div>
              ) : null}
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-clinical-primary"
                  checked={intervalEnabled}
                  onChange={(event) => setIntervalEnabled(event.target.checked)}
                />
                Em intervalos regulares
              </label>
              <Field label="Intervalo entre cópias (minutos)">
                <Input
                  type="number"
                  min={5}
                  max={10080}
                  required
                  disabled={!intervalEnabled}
                  value={interval}
                  onChange={(event) => setInterval(event.target.value)}
                />
                {formatIntervalMinutes(interval) ? (
                  <span className="text-xs font-normal text-clinical-muted">
                    Equivale a {formatIntervalMinutes(interval)}.
                  </span>
                ) : null}
              </Field>
            </fieldset>
            <Field label="Pasta do histórico clínico">
              <Input
                value={directory}
                disabled={!local}
                onChange={(event) => setDirectory(event.target.value)}
              />
            </Field>
            <Field label="Destinos adicionais (um caminho absoluto por linha)">
              <textarea
                className="min-h-24 rounded-lg border border-clinical-border bg-clinical-surface p-3 text-sm"
                value={mirrors}
                disabled={!local}
                onChange={(event) => setMirrors(event.target.value)}
              />
            </Field>
            <p className="text-sm text-clinical-muted">
              Crie as pastas adicionais antes de salvar. Podem ser pastas sincronizadas pelo
              OneDrive, Google Drive, Dropbox, iCloud, Nextcloud ou unidades externas. A verificação
              confirma o arquivo no destino local, não o envio pelo provedor. As cópias pendentes
              são retomadas após desbloqueio.
            </p>
          </fieldset>
        </fieldset>
        <fieldset
          disabled={!local}
          className="grid gap-4 rounded-lg border border-clinical-border p-4"
        >
          <legend className="font-semibold">2. Recuperação operacional — cofre completo</legend>
          <p className="text-sm text-clinical-warning-ink">
            Inclui todos os dados persistidos, inclusive os excluídos do histórico clínico. Mantenha
            estes destinos separados.
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-clinical-primary"
              checked={recoveryEnabled}
              onChange={(e) => setRecoveryEnabled(e.target.checked)}
            />{" "}
            Ativar recuperação operacional automática
          </label>
          <fieldset disabled={!recoveryEnabled} className="grid gap-4 disabled:opacity-60">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={recoveryIntervalEnabled}
                onChange={(e) => setRecoveryIntervalEnabled(e.target.checked)}
              />{" "}
              Em intervalos regulares
            </label>
            <Field label="Intervalo (minutos)">
              <Input
                type="number"
                min={5}
                max={10080}
                disabled={!recoveryIntervalEnabled}
                value={recoveryInterval}
                onChange={(e) => setRecoveryInterval(e.target.value)}
              />
              {formatIntervalMinutes(recoveryInterval) ? (
                <span className="text-xs font-normal text-clinical-muted">
                  Equivale a {formatIntervalMinutes(recoveryInterval)}.
                </span>
              ) : null}
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={recoveryDaily}
                onChange={(e) => setRecoveryDaily(e.target.checked)}
              />{" "}
              Diariamente em horário definido
            </label>
            {recoveryDaily && (
              <Field label="Horário">
                <Input
                  type="time"
                  lang="pt-BR"
                  value={recoveryTime}
                  onChange={(e) => setRecoveryTime(e.target.value)}
                />
              </Field>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={recoveryClose}
                onChange={(e) => setRecoveryClose(e.target.checked)}
              />{" "}
              Ao fechar, se houver alterações
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={recoveryLock}
                onChange={(e) => setRecoveryLock(e.target.checked)}
              />{" "}
              Antes de bloquear o cofre
            </label>
            <Field label="Pasta da recuperação operacional">
              <Input
                value={recoveryDirectory}
                onChange={(e) => setRecoveryDirectory(e.target.value)}
              />
            </Field>
            <Field label="Destinos adicionais exclusivos (um caminho por linha)">
              <textarea
                className="min-h-24 rounded-lg border border-clinical-border bg-clinical-surface p-3 text-sm"
                value={recoveryMirrors}
                onChange={(e) => setRecoveryMirrors(e.target.value)}
              />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={deduplicate}
                onChange={(e) => setDeduplicate(e.target.checked)}
              />{" "}
              Reutilizar blocos de cópias completas automáticas (experimental)
            </label>
            {deduplicate && (
              <p className="text-sm text-clinical-muted">
                Preserve a pasta .pluma-repository-v1 junto com os manifestos. Cópias manuais são
                portáteis. A retenção limita manifestos, não o espaço ocupado pelos blocos
                compartilhados. Para recuperar espaço, use a compactação offline verificada em uma
                nova pasta, sem alterar a original.
              </p>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-clinical-primary"
                checked={retentionEnabled}
                onChange={(event) => setRetentionEnabled(event.target.checked)}
              />
              Limitar versões automáticas na pasta principal
            </label>
            {retentionEnabled ? (
              <div className="grid gap-3">
                <p className="text-sm text-clinical-warning-ink">
                  ATENÇÃO: cópias automáticas antigas serão excluídas da pasta principal após uma
                  nova cópia verificada. Cópias manuais, de segurança da restauração, pendentes de
                  replicação e das últimas 24h são preservadas. Pastas adicionais não são limpas
                  automaticamente.
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Field label="Diárias">
                    <Input
                      type="number"
                      min={1}
                      max={365}
                      required
                      value={daily}
                      onChange={(event) => setDaily(event.target.value)}
                    />
                  </Field>
                  <Field label="Semanais">
                    <Input
                      type="number"
                      min={1}
                      max={104}
                      required
                      value={weekly}
                      onChange={(event) => setWeekly(event.target.value)}
                    />
                  </Field>
                  <Field label="Mensais">
                    <Input
                      type="number"
                      min={1}
                      max={120}
                      required
                      value={monthly}
                      onChange={(event) => setMonthly(event.target.value)}
                    />
                  </Field>
                </div>
              </div>
            ) : null}
          </fieldset>
        </fieldset>
        <ErrorNotice
          error={mutation.error}
          message="Não foi possível salvar a rotina de backup. Ela continua como estava."
        />
        <Button
          type="submit"
          disabled={
            mutation.isPending ||
            Number(interval) < 5 ||
            Number(interval) > 10080 ||
            (!local && !policy.clinicalArchive) ||
            (local &&
              (Number(recoveryInterval) < 5 ||
                Number(recoveryInterval) > 10080 ||
                (recoveryEnabled &&
                  !recoveryIntervalEnabled &&
                  !recoveryDaily &&
                  !recoveryClose &&
                  !recoveryLock))) ||
            (enabled &&
              !intervalEnabled &&
              !afterConsultation &&
              !onClose &&
              !onLock &&
              !dailyEnabled)
          }
        >
          Salvar as duas rotinas
        </Button>
      </form>
    </Panel>
  );
}
