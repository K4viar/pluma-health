import type { LocalResourceJob } from "@medsuite/contracts/ai/local-resources";
import { Button, LoadingNotice } from "../../components/ui/primitives";

const format = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });
const formatSpeed = new Intl.NumberFormat("pt-BR", { maximumSignificantDigits: 3 });
export const phases = {
  preparing: "Preparando",
  downloading: "Baixando",
  verifying: "Verificando integridade",
  extracting: "Extraindo arquivos",
  installing: "Instalando dependências",
  testing: "Testando",
  removing: "Removendo",
  failed: "Operação interrompida",
} as const;

export function dataSize(bytes: number) {
  if (bytes >= 1_000_000_000) return format.format(bytes / 1_000_000_000) + " GB";
  if (bytes >= 1_000_000) return format.format(bytes / 1_000_000) + " MB";
  if (bytes >= 1000) return format.format(bytes / 1000) + " KB";
  return format.format(bytes) + " B";
}

export function LocalResourceProgress({
  job,
  cancel,
  cancelling,
  batch = false,
}: {
  job: LocalResourceJob;
  cancel: () => void;
  cancelling: boolean;
  batch?: boolean;
}) {
  return (
    <div className="grid gap-1.5 rounded-lg border border-clinical-border bg-clinical-surface-subtle/75 p-3 text-sm">
      {job.phase === "failed" ? (
        <output className="font-medium text-clinical-danger-ink">{phases[job.phase]}</output>
      ) : (
        <LoadingNotice
          kind={
            job.phase === "downloading"
              ? "download"
              : job.phase === "installing" || job.phase === "removing"
                ? "process"
                : job.phase === "testing"
                  ? "ping"
                  : "load"
          }
          size={22}
          className="font-medium text-clinical-text"
        >
          {phases[job.phase]}
        </LoadingNotice>
      )}
      {job.phase === "downloading" && job.totalBytes > 0 && (
        <>
          <progress
            aria-label="Progresso do download"
            className="w-full accent-clinical-primary motion-safe:[&::-webkit-progress-value]:transition-[width] motion-safe:[&::-webkit-progress-value]:duration-200"
            max={job.totalBytes}
            value={job.completedBytes}
          />
          <div className="flex flex-wrap justify-between gap-x-3 text-xs text-clinical-muted tabular-nums">
            <span>
              {dataSize(job.completedBytes)} de {dataSize(job.totalBytes)} (
              {Math.floor((job.completedBytes / job.totalBytes) * 100)}%)
            </span>
            {job.bytesPerSecond !== null && (
              <span>
                {formatSpeed.format((job.bytesPerSecond * 8) / 1_000_000)} Mbps
                {job.bytesPerSecond > 0 && job.completedBytes < job.totalBytes
                  ? " · ~" +
                    Math.max(
                      1,
                      Math.ceil((job.totalBytes - job.completedBytes) / job.bytesPerSecond / 60),
                    ) +
                    " min"
                  : ""}
              </span>
            )}
          </div>
        </>
      )}
      {["preparing", "downloading", "verifying", "extracting", "installing"].includes(job.phase) ||
      (batch && job.phase === "testing") ? (
        <Button variant="secondary" disabled={cancelling} onClick={cancel}>
          {cancelling
            ? "Cancelando…"
            : job.phase === "testing"
              ? "Encerrar após este teste"
              : job.phase === "downloading"
                ? batch
                  ? "Cancelar download e fila"
                  : "Cancelar download"
                : batch
                  ? "Cancelar instalação e fila"
                  : "Cancelar instalação"}
        </Button>
      ) : null}
      {(job.phase === "verifying" || job.phase === "extracting") && (
        <progress aria-label={phases[job.phase]} className="w-full accent-clinical-primary" />
      )}
      {job.phase === "installing" && (
        <>
          <progress
            aria-label="Instalando dependências"
            className="w-full accent-clinical-primary"
          />
          <p>O download de dependências pode variar em tamanho e duração.</p>
        </>
      )}
      {job.message && (
        <p
          role={job.phase === "failed" ? "alert" : "status"}
          className="whitespace-pre-wrap break-words"
        >
          {job.message}
        </p>
      )}
    </div>
  );
}
