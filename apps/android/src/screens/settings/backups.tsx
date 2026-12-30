import { Fragment, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BackupVerificationSummary, NativeBackupPolicy } from "@pluma/contracts/vault-jobs";
import type { ScreenProps } from "../../navigation";
import { useVisibleDeadline } from "../../display-clock";
import type { Hub } from "../../hub";
import { Action, Badge, EmptyState, Field, Message, Section, SwitchRow } from "../../ui";
import { View } from "react-native";
import { Load, Row, Save, dateTime } from "../controls";
import { VaultDeltaSync } from "./delta-sync";

function BackupPolicy({ hub, initial }: { hub: Hub; initial: NativeBackupPolicy }) {
  const queryClient = useQueryClient();
  const [minutes, setMinutes] = useState(String(initial.intervalMinutes));
  const [enabled, setEnabled] = useState(initial.enabled);
  return (
    <Section
      title={
        initial.clinicalArchive ? "Rotina do histórico clínico" : "Rotina de recuperação do cofre"
      }
    >
      <Message>
        Histórico clínico incremental e recuperação completa são independentes. Configure destinos e
        rotinas completas no computador servidor.
      </Message>
      {initial.recoveryRoutine && (
        <Message>
          Recuperação automática: {initial.recoveryRoutine.enabled ? "habilitada" : "desabilitada"}
        </Message>
      )}
      <SwitchRow label="Backup automático habilitado" value={enabled} onValueChange={setEnabled} />
      <Field
        label="Intervalo em minutos"
        value={minutes}
        keyboardType="number-pad"
        onChangeText={setMinutes}
      />
      <Save
        label="Salvar política de backup"
        successLabel="Política de backup salva"
        disabled={!Number.isInteger(+minutes) || +minutes < 5 || +minutes > 10080}
        run={() => hub.backup.setPolicy({ enabled, intervalMinutes: +minutes })}
        done={() => {
          void queryClient.invalidateQueries({ queryKey: ["backup-policy"] });
        }}
      />
    </Section>
  );
}
type Draft =
  | { kind: "artifact"; artifactId: string; title: string }
  | { kind: "upload"; uploadId: string; title: string };
const names = {
  "vault.snapshot.create": "Backup do cofre",
  "vault.restore.preflight": "Prévia de restauração",
  "vault.restore.apply": "Restauração do cofre",
};
const states = {
  queued: "Na fila",
  running: "Em andamento",
  succeeded: "Concluído",
  failed: "Falhou",
  cancelled: "Cancelado",
};
function RecoveryVerificationCard({ summary }: { summary: BackupVerificationSummary }) {
  const { lastVerifiedBackup, lastProvenRestore, lastVerifiedPreflight, storageLocality } = summary;
  const sameFsWarning =
    storageLocality.sameFilesystemAsVault === true ||
    storageLocality.mirrorsOnSameFilesystemAsVault > 0;
  return (
    <Section title="Estado de recuperação verificada">
      <Message muted>Última cópia verificada</Message>
      {lastVerifiedBackup ? (
        <>
          <Badge tone={lastVerifiedBackup.verifiedOnDisk ? "green" : "red"}>
            {lastVerifiedBackup.verifiedOnDisk
              ? "Arquivo verificado em disco"
              : "Arquivo indisponível ou divergente"}
          </Badge>
          <Message>
            {dateTime(lastVerifiedBackup.completedAt)} · seq {lastVerifiedBackup.throughGlobalSeq} ·
            SHA-256 {lastVerifiedBackup.sha256.slice(0, 12)}
          </Message>
          <Message muted>
            {lastVerifiedBackup.pendingReplicas > 0
              ? `${lastVerifiedBackup.pendingReplicas} réplica(s) pendente(s)`
              : lastVerifiedBackup.mirrorDirectoriesCount > 0
                ? `Espelhos atualizados (${lastVerifiedBackup.mirrorDirectoriesCount})`
                : "Nenhum espelho configurado"}
          </Message>
        </>
      ) : (
        <Message muted>Nenhuma cópia verificada registrada</Message>
      )}

      <Message muted>Último restore comprovado</Message>
      {lastProvenRestore ? (
        <>
          <Badge tone="green">Restauração aplicada e comprovada</Badge>
          <Message>
            {dateTime(lastProvenRestore.completedAt)} · {lastProvenRestore.safetyFileName}
          </Message>
        </>
      ) : (
        <Message muted>Nenhuma restauração aplicada registrada neste cofre</Message>
      )}

      {lastVerifiedPreflight ? (
        <>
          <Message muted>Última prévia verificada (isolada, sem substituir o cofre)</Message>
          <Message>
            {dateTime(lastVerifiedPreflight.completedAt)} · {lastVerifiedPreflight.facts} fatos ·{" "}
            {lastVerifiedPreflight.projections} projeções ·{" "}
            {lastVerifiedPreflight.sameVault ? "Mesmo cofre" : "Outro cofre"} · SHA-256{" "}
            {lastVerifiedPreflight.sourceSha256.slice(0, 12)}
          </Message>
        </>
      ) : null}

      <Message muted>Aviso de mídia física</Message>
      <Message>Pastas distintas neste computador não garantem discos físicos separados.</Message>
      {sameFsWarning ? (
        <Message error>
          {storageLocality.sameFilesystemAsVault === true &&
          storageLocality.mirrorsOnSameFilesystemAsVault > 0
            ? `O destino principal e ${storageLocality.mirrorsOnSameFilesystemAsVault} espelho(s) compartilham o mesmo sistema de arquivos/volume do cofre ativo.`
            : storageLocality.sameFilesystemAsVault === true
              ? "O destino principal de backup compartilha o mesmo sistema de arquivos/volume do cofre ativo."
              : `${storageLocality.mirrorsOnSameFilesystemAsVault} espelho(s) configurado(s) compartilham o mesmo sistema de arquivos/volume do cofre ativo.`}
        </Message>
      ) : storageLocality.sameFilesystemAsVault === null ? (
        <Message muted>
          Não foi possível confirmar o volume do destino principal agora (pasta ausente ou
          desmontada).
        </Message>
      ) : null}
    </Section>
  );
}

export function Backups(props: ScreenProps) {
  const { hub } = props;
  const queryClient = useQueryClient();
  const policy = useQuery({ queryKey: ["backup-policy"], queryFn: hub.backup.policy });
  const jobs = useQuery({
    queryKey: ["backup-jobs"],
    queryFn: hub.backup.jobs,
    refetchInterval: (q) =>
      q.state.data?.jobs.some((j) => j.status === "queued" || j.status === "running") ? 1200 : 8000,
  });
  const latestTerminalJobId = jobs.data?.jobs.find(
    (job) => job.status !== "queued" && job.status !== "running",
  )?.id;
  const seenTerminalJobRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!latestTerminalJobId) return;
    if (
      seenTerminalJobRef.current !== undefined &&
      seenTerminalJobRef.current !== latestTerminalJobId
    ) {
      void queryClient.invalidateQueries({ queryKey: ["backup-policy"] });
    }
    seenTerminalJobRef.current = latestTerminalJobId;
  }, [latestTerminalJobId, queryClient]);
  const [draft, setDraft] = useState<Draft | null>(null),
    [jobId, setJobId] = useState(""),
    [pass, setPass] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [restoreOpen, setRestoreOpen] = useState(false),
    [deltaOpen, setDeltaOpen] = useState(false);
  function change(d: Draft | null) {
    setDraft(d);
    setJobId("");
    setPass("");
    setConfirmation("");
  }
  const selected = jobs.data?.jobs.find((j) => j.id === jobId);
  const preview =
    selected?.status === "succeeded" && selected.result?.type === "preflight"
      ? selected.result
      : null;
  const previewValid = useVisibleDeadline(preview?.expiresAt);
  const managed = policy.data?.managed === true;
  return (
    <>
      <Load query={policy} skeleton="detail">
        {(r) => (
          <>
            {r.verificationSummary ? (
              <RecoveryVerificationCard summary={r.verificationSummary} />
            ) : null}
            {r.managed ? (
              <Section title="Backups hospedados">
                <Message>
                  O serviço administra a rotina de recuperação. Solicite a credencial de recuperação
                  para migrar uma cópia.
                </Message>
              </Section>
            ) : (
              <BackupPolicy initial={r.policy} hub={hub} />
            )}
          </>
        )}
      </Load>
      <Section title="Cópias criptografadas">
        {policy.data?.policy.clinicalArchive && (
          <Save
            variant="secondary"
            label="Registrar versão clínica"
            activity="transfer"
            run={() => hub.backup.create(hub.newRequestId(), "clinical")}
          />
        )}
        <Save
          label="Criar cópia completa"
          successLabel="Cópia solicitada"
          activity="transfer"
          run={() => hub.backup.create(hub.newRequestId(), "recovery")}
        />
        <View style={{ minHeight: 160 }}>
          <Load query={jobs}>
            {(r) => (
              <>
                {!r.jobs.length && (
                  <EmptyState title="Nenhuma operação registrada">
                    Cópias e restaurações aparecerão aqui.
                  </EmptyState>
                )}
                {r.jobs.map((job, index) => {
                  const result = job.result;
                  return (
                    <Fragment key={job.id}>
                      <Row
                        title={
                          result?.type === "snapshot" && result.clinicalArchive
                            ? "Histórico clínico"
                            : names[job.type]
                        }
                        detail={states[job.status] + " · " + dateTime(job.createdAt)}
                        last={index === r.jobs.length - 1}
                      />
                      {(job.status === "running" || job.status === "queued") && (
                        <Message
                          activity={
                            job.type === "vault.restore.preflight" ? "assemble" : "transfer"
                          }
                        >
                          {states[job.status]}…
                        </Message>
                      )}
                      {job.error && <Message error>{job.error}</Message>}
                      {job.status === "succeeded" && result?.type === "snapshot" && (
                        <>
                          <Message>{result.fileName}</Message>
                          {result.clinicalArchive ? (
                            <Message>
                              {result.unchanged
                                ? "Sem alterações clínicas"
                                : "Versão incremental publicada"}
                              . Não é uma cópia para restauração integral.
                            </Message>
                          ) : (
                            <Save
                              variant="secondary"
                              label="Salvar arquivo .plumavault no aparelho"
                              activity="download"
                              run={() => hub.snapshotFiles.save(result.artifactId)}
                            />
                          )}
                          {!managed && !draft && !result.clinicalArchive && (
                            <Action
                              secondary
                              label="Revisar este backup para restauração"
                              onPress={() => {
                                change({
                                  kind: "artifact",
                                  artifactId: result.artifactId,
                                  title: result.fileName,
                                });
                                setRestoreOpen(true);
                              }}
                            />
                          )}
                        </>
                      )}
                      {result?.type === "restore" && (
                        <Message>
                          Cópia de segurança anterior à restauração · {result.safetyFileName}
                        </Message>
                      )}
                    </Fragment>
                  );
                })}
              </>
            )}
          </Load>
        </View>
      </Section>
      {!managed && (
        <Section title="Restaurar cofre">
          {!draft && (
            <Action
              secondary
              label={restoreOpen ? "Recolher restauração" : "Restaurar a partir de uma cópia"}
              onPress={() => setRestoreOpen(!restoreOpen)}
            />
          )}
          {(restoreOpen || draft) && !draft && (
            <Save
              label="Escolher arquivo .plumavault"
              run={() => hub.snapshotFiles.upload()}
              done={(u) => change({ kind: "upload", uploadId: u.uploadId, title: u.sha256 })}
            />
          )}
          {(restoreOpen || draft) && draft && (
            <>
              <Message>Origem selecionada · {draft.title}</Message>
              <Field
                label="Senha de recuperação do backup"
                secureTextEntry
                value={pass}
                onChangeText={setPass}
              />
              {!jobId && (
                <Save
                  label="Verificar backup e preparar prévia"
                  activity="assemble"
                  disabled={pass.length < 12}
                  run={() =>
                    hub.backup.preflight({
                      requestId: hub.newRequestId(),
                      ...(draft.kind === "artifact"
                        ? { artifactId: draft.artifactId }
                        : { uploadId: draft.uploadId }),
                      passphrase: pass,
                    })
                  }
                  done={(r) => {
                    setJobId(r.jobId);
                    setPass("");
                  }}
                />
              )}
              {!!jobId && !preview && (
                <Message
                  activity={
                    !selected || selected.status === "queued" || selected.status === "running"
                      ? "assemble"
                      : undefined
                  }
                >
                  {selected?.error ??
                    (selected ? states[selected.status] : "Consultando a prévia…")}
                </Message>
              )}
              {preview && (
                <>
                  <Message>
                    {preview.facts} fatos · {preview.projections} projeções
                  </Message>
                  <Message muted>
                    Identificadores e SHA-256 da cópia ficam nos detalhes técnicos do arquivo.
                  </Message>
                  <Message>
                    {preview.sameVault
                      ? "Backup do mesmo cofre."
                      : "A origem pertence a outro cofre."}{" "}
                    {preview.olderSnapshot ? "O backup é anterior ao estado atual." : ""} Prévia
                    válida até {dateTime(preview.expiresAt)}.
                  </Message>
                  <Field
                    label="Digite RESTAURAR para confirmar"
                    value={confirmation}
                    autoCapitalize="characters"
                    onChangeText={setConfirmation}
                  />
                  <Save
                    label="Aplicar restauração"
                    activity="transfer"
                    confirm="Substituir o cofre do hub por esta cópia verificada? As sessões serão encerradas."
                    disabled={confirmation !== "RESTAURAR" || pass.length < 12 || !previewValid}
                    run={async () => {
                      // The confirmation dialog can stay open past the displayed deadline.
                      if (!(Date.parse(preview.expiresAt) > Date.now()))
                        throw new Error("A prévia expirou. Verifique o backup novamente.");
                      return hub.backup.apply({
                        requestId: hub.newRequestId(),
                        preflightId: preview.preflightId,
                        passphrase: pass,
                        confirmation: "RESTAURAR",
                      });
                    }}
                    done={() => change(null)}
                  />
                </>
              )}
              <Save
                variant="danger"
                label="Descartar prévia e seleção"
                confirm="Descartar a prévia e a cópia selecionada? Nada será restaurado."
                run={hub.backup.discard}
                done={() => change(null)}
              />
            </>
          )}
        </Section>
      )}
      {!managed && (
        <>
          <Action
            secondary
            label={
              deltaOpen
                ? "Recolher sincronização entre cofres"
                : "Sincronização entre cofres (arquivo)"
            }
            onPress={() => setDeltaOpen(!deltaOpen)}
          />
          {deltaOpen && <VaultDeltaSync {...props} />}
        </>
      )}
    </>
  );
}
