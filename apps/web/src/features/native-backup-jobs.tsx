import type { BackupVerificationSummary, NativeJobSummary } from "@pluma/contracts/vault-jobs";
import { ArcRings } from "@pluma/ui";
import { Button } from "../components/ui/primitives";
import { nativeBackups } from "../lib/api/native-backups";

export function RecoveryVerificationSummaryCard({
  summary,
}: {
  summary: BackupVerificationSummary;
}) {
  const { lastVerifiedBackup, lastProvenRestore, lastVerifiedPreflight, storageLocality } = summary;
  const sameFsWarning =
    storageLocality.sameFilesystemAsVault === true ||
    storageLocality.mirrorsOnSameFilesystemAsVault > 0;
  return (
    <section
      aria-label="Estado de recuperação verificada"
      className="mt-4 grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-4 text-sm"
    >
      <h3 className="font-semibold text-clinical-text">Estado de recuperação verificada</h3>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="grid gap-1 rounded-md border border-clinical-border bg-clinical-surface p-3">
          <span className="text-xs font-medium text-clinical-muted">Última cópia verificada</span>
          {lastVerifiedBackup ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums">
                  {new Date(lastVerifiedBackup.completedAt).toLocaleString("pt-BR")}
                </span>
                <span
                  className={
                    lastVerifiedBackup.verifiedOnDisk
                      ? "rounded border border-clinical-success/25 bg-clinical-success-surface px-1.5 py-0.5 text-xs font-medium text-clinical-success-ink"
                      : "rounded border border-clinical-danger/35 bg-clinical-danger-surface px-1.5 py-0.5 text-xs font-medium text-clinical-danger-ink"
                  }
                >
                  {lastVerifiedBackup.verifiedOnDisk
                    ? "Arquivo verificado em disco"
                    : "Arquivo indisponível ou divergente"}
                </span>
              </div>
              <p className="text-xs text-clinical-muted tabular-nums">
                Checkpoint seq {lastVerifiedBackup.throughGlobalSeq} · SHA-256{" "}
                <span className="font-mono">{lastVerifiedBackup.sha256.slice(0, 12)}</span>
              </p>
              <p className="text-xs text-clinical-muted">
                {lastVerifiedBackup.pendingReplicas > 0
                  ? `${lastVerifiedBackup.pendingReplicas} réplica(s) pendente(s)`
                  : lastVerifiedBackup.mirrorDirectoriesCount > 0
                    ? `Espelhos atualizados (${lastVerifiedBackup.mirrorDirectoriesCount})`
                    : "Nenhum espelho configurado"}
              </p>
            </>
          ) : (
            <p className="text-clinical-muted">Nenhuma cópia verificada registrada</p>
          )}
        </div>

        <div className="grid gap-1 rounded-md border border-clinical-border bg-clinical-surface p-3">
          <span className="text-xs font-medium text-clinical-muted">Último restore comprovado</span>
          {lastProvenRestore ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium tabular-nums">
                  {new Date(lastProvenRestore.completedAt).toLocaleString("pt-BR")}
                </span>
                <span className="rounded border border-clinical-success/25 bg-clinical-success-surface px-1.5 py-0.5 text-xs font-medium text-clinical-success-ink">
                  Restauração aplicada e comprovada
                </span>
              </div>
              <p className="break-all text-xs text-clinical-muted">
                Cópia de segurança:{" "}
                <span className="font-mono">{lastProvenRestore.safetyFileName}</span>
              </p>
            </>
          ) : (
            <p className="text-clinical-muted">
              Nenhuma restauração aplicada registrada neste cofre
            </p>
          )}
          {lastVerifiedPreflight ? (
            <div className="mt-2 border-t border-clinical-border pt-2 text-xs text-clinical-muted">
              <p className="font-medium text-clinical-text">
                Última prévia verificada (isolada, sem substituir o cofre)
              </p>
              <p className="tabular-nums">
                {new Date(lastVerifiedPreflight.completedAt).toLocaleString("pt-BR")} ·{" "}
                {lastVerifiedPreflight.facts} fatos · {lastVerifiedPreflight.projections} projeções
                · {lastVerifiedPreflight.sameVault ? "Mesmo cofre" : "Outro cofre"}
              </p>
              <p className="font-mono">
                SHA-256: {lastVerifiedPreflight.sourceSha256.slice(0, 12)}
              </p>
            </div>
          ) : null}
        </div>
      </div>

      <div
        role={sameFsWarning ? "alert" : "note"}
        className={
          sameFsWarning
            ? "grid gap-1 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-xs text-clinical-warning-ink"
            : "grid gap-1 rounded-md border border-clinical-border bg-clinical-surface p-3 text-xs text-clinical-muted"
        }
      >
        <p className="font-medium">Aviso de mídia física</p>
        <p>Pastas distintas neste computador não garantem discos físicos separados.</p>
        {storageLocality.sameFilesystemAsVault === true &&
        storageLocality.mirrorsOnSameFilesystemAsVault > 0 ? (
          <p>
            O destino principal e {storageLocality.mirrorsOnSameFilesystemAsVault} espelho(s)
            compartilham o mesmo sistema de arquivos/volume do cofre ativo.
          </p>
        ) : storageLocality.sameFilesystemAsVault === true ? (
          <p>
            O destino principal de backup compartilha o mesmo sistema de arquivos/volume do cofre
            ativo.
          </p>
        ) : storageLocality.mirrorsOnSameFilesystemAsVault > 0 ? (
          <p>
            {storageLocality.mirrorsOnSameFilesystemAsVault} espelho(s) configurado(s) compartilham
            o mesmo sistema de arquivos/volume do cofre ativo.
          </p>
        ) : storageLocality.sameFilesystemAsVault === null ? (
          <p>
            Não foi possível confirmar o volume do destino principal agora (pasta ausente ou
            desmontada).
          </p>
        ) : null}
      </div>
    </section>
  );
}

export function JobRow({
  job,
  restoreBusy,
  onRestore,
  allowRestore = true,
}: {
  job: NativeJobSummary;
  allowRestore?: boolean;
  restoreBusy: boolean;
  onRestore: (artifactId: string) => void;
}) {
  const labels = {
    "vault.snapshot.create": "Cópia criptografada",
    "vault.restore.preflight": "Prévia de restauração",
    "vault.restore.apply": "Restauração",
  };
  const status = {
    queued: "Na fila",
    running: "Em andamento",
    succeeded: "Concluído",
    failed: "Falhou",
    cancelled: "Interrompido",
  };
  const artifact =
    job.result?.type === "snapshot"
      ? job.result.artifactId
      : job.result?.type === "restore"
        ? job.result.safetyArtifactId
        : null;
  return (
    <li className="rounded-lg border border-clinical-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2">
          {job.status === "running" || job.status === "queued" ? (
            <ArcRings
              animation={job.type === "vault.restore.preflight" ? "assemble" : "transfer"}
              size={16}
              decorative
              className="text-clinical-primary"
            />
          ) : null}
          <span>
            {job.result?.type === "snapshot" && job.result.clinicalArchive
              ? job.result.unchanged
                ? "Versão existente verificada"
                : "Versão clínica"
              : labels[job.type]}{" "}
            · {status[job.status]} · {new Date(job.createdAt).toLocaleString("pt-BR")}
          </span>
        </span>
        {artifact ? (
          <div className="flex flex-wrap items-center gap-3">
            {job.result?.type === "snapshot" && job.result.clinicalArchive ? (
              <span className="text-clinical-muted">Arquivo clínico seletivo (.plumaclinical)</span>
            ) : job.result?.type === "snapshot" && job.result.repository ? (
              <span className="text-clinical-muted">Versão deduplicada (repositório)</span>
            ) : (
              <a
                className="font-medium text-clinical-primary underline"
                href={nativeBackups.downloadUrl(artifact)}
              >
                {job.result?.type === "restore"
                  ? "Baixar cópia anterior preservada"
                  : "Baixar .plumavault"}
              </a>
            )}
            {allowRestore && !(job.result?.type === "snapshot" && job.result.clinicalArchive) && (
              <Button
                variant="secondary"
                onClick={() => onRestore(artifact)}
                disabled={restoreBusy}
              >
                Usar na restauração
              </Button>
            )}
          </div>
        ) : null}
      </div>
      {job.status === "running" || job.status === "queued" ? (
        <div className="mt-2 grid gap-1">
          <progress
            aria-label={job.progress?.message ?? status[job.status]}
            className="h-2 w-full accent-clinical-primary"
            {...(job.progress?.total
              ? { max: job.progress.total, value: job.progress.current ?? 0 }
              : {})}
          />
          <p className="text-xs text-clinical-muted tabular-nums">
            {job.progress?.message ?? status[job.status]}
            {job.progress?.total
              ? ` · ${Math.floor(((job.progress.current ?? 0) / job.progress.total) * 100)}%`
              : ""}
          </p>
        </div>
      ) : job.progress?.message ? (
        <p className="mt-1 text-clinical-muted">{job.progress.message}</p>
      ) : null}
      {job.error ? (
        <p role="alert" className="mt-1 text-clinical-danger-ink">
          {job.error}
        </p>
      ) : null}
      {job.result?.type === "snapshot" && (job.result.retentionWarnings ?? 0) > 0 ? (
        <output className="block mt-1 text-clinical-warning-ink">
          Algumas versões antigas não puderam ser excluídas com segurança.
        </output>
      ) : null}
      {job.result?.type === "snapshot" ? (
        <details className="mt-1 text-xs text-clinical-muted">
          <summary className="min-h-9 cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-clinical-primary">
            Detalhes da cópia
          </summary>
          <p className="break-all font-mono">SHA-256: {job.result.sha256}</p>
        </details>
      ) : null}
    </li>
  );
}
