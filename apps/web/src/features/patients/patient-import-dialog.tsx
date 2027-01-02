import { useMutation, useQuery } from "@tanstack/react-query";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { Download, Upload } from "lucide-react";
import { useState } from "react";
import {
  buildPatientImportApplyInput,
  buildPatientImportErrorCsv,
  detectPatientImportFormat,
  emptyPatientImportMapping,
  patientImportFieldKeys,
  patientImportFieldLabels,
  patientImportOutcomeLabels,
  requiredPatientImportFields,
  setPatientImportResolution,
  unresolvedPatientImportHomonyms,
} from "@pluma/client-runtime/operations/imports";
import type {
  PatientImportApplyOutput,
  PatientImportFormat,
  PatientImportMapping,
  PatientImportMappingOverride,
  PatientImportPreviewOutput,
  PatientImportResolutionAction,
} from "@pluma/contracts/patient-import";
import { Dialog } from "@pluma/ui";
import { Button, Field, Select } from "../../components/ui/primitives";
import { getSession, queryKeys } from "../../lib/api";
import {
  applyPatientImport,
  downloadBinaryFile,
  previewPatientImport,
} from "../../lib/api/portability";
import { fileToBase64 } from "../patient-detail/helpers";

type WizardStep = 1 | 2 | 3 | 4;

const maxFileBytes = 2 * 1024 * 1024;

export function PatientImportDialog({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: () => Promise<void>;
}) {
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canEditNotes = roleHasPermission(session.data?.user?.role ?? "viewer", "clinical:write");
  const visibleFieldKeys = canEditNotes
    ? patientImportFieldKeys
    : patientImportFieldKeys.filter((field) => field !== "notes");
  const [step, setStep] = useState<WizardStep>(1);
  const [fileName, setFileName] = useState("");
  const [format, setFormat] = useState<PatientImportFormat>("csv");
  const [content, setContent] = useState("");
  const [contentBase64, setContentBase64] = useState("");
  const [fileError, setFileError] = useState("");
  const [mapping, setMapping] = useState<PatientImportMapping>(emptyPatientImportMapping);
  const [preview, setPreview] = useState<PatientImportPreviewOutput | null>(null);
  const [batchRequestId, setBatchRequestId] = useState<string>(() => crypto.randomUUID());
  const [resolutions, setResolutions] = useState<Record<number, PatientImportResolutionAction>>({});
  const [result, setResult] = useState<PatientImportApplyOutput | null>(null);

  const previewMutation = useMutation({
    mutationFn: (request: { nextStep: 2 | 3; mapping?: PatientImportMappingOverride }) =>
      previewPatientImport({
        format,
        ...(contentBase64 ? { contentBase64 } : { content }),
        ...(request.mapping !== undefined ? { mapping: request.mapping } : {}),
      }),
    onSuccess: (data, request) => {
      setPreview(data);
      setMapping(canEditNotes ? data.appliedMapping : { ...data.appliedMapping, notes: "" });
      setBatchRequestId(crypto.randomUUID());
      setResolutions({});
      setResult(null);
      setStep(request.nextStep);
    },
  });

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!preview) throw new Error("Gere a pré-visualização antes de aplicar.");
      return applyPatientImport(
        buildPatientImportApplyInput({
          batchRequestId,
          format,
          ...(contentBase64 ? { contentBase64 } : { content }),
          mapping: canEditNotes ? mapping : { ...mapping, notes: "" },
          preview,
          resolutions,
        }),
      );
    },
    onSuccess: async (data) => {
      setResult(data);
      setStep(4);
      if (data.createdCount > 0 || data.replayedCount > 0) {
        await onImported();
      }
    },
  });

  const pending = previewMutation.isPending || applyMutation.isPending;

  const unresolvedHomonyms = unresolvedPatientImportHomonyms(preview, resolutions);
  const failedResults = result?.results.filter((item) => item.outcome === "failed") ?? [];

  async function handleFileChange(file: File | undefined) {
    setFileError("");
    previewMutation.reset();
    applyMutation.reset();
    if (!file) {
      setFileName("");
      setContent("");
      setContentBase64("");
      return;
    }
    if (file.size === 0) {
      setFileError("O arquivo selecionado está vazio.");
      return;
    }
    if (file.size > maxFileBytes) {
      setFileError("O arquivo ultrapassa o limite máximo de 2 MB.");
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      setFileError("O arquivo não está em UTF-8 válido. Converta para UTF-8 e tente novamente.");
      setFileName("");
      setContent("");
      setContentBase64("");
      return;
    }
    const base64 = await fileToBase64(file);
    const detectedFormat = detectPatientImportFormat(file.name, file.type);
    setFileName(file.name);
    setFormat(detectedFormat);
    setContent(text);
    setContentBase64(base64);
    setPreview(null);
    setMapping(emptyPatientImportMapping());
    setResolutions({});
    setResult(null);
  }

  function downloadErrorCsv() {
    if (!result || !preview) return;
    const csv = buildPatientImportErrorCsv(preview, result);
    downloadBinaryFile(
      "linhas-com-erro-importacao.csv",
      new TextEncoder().encode(csv),
      "text/csv;charset=utf-8",
    );
  }

  return (
    <Dialog
      open
      title="Importar pacientes (CSV/JSON)"
      description={`Etapa ${step} de 4`}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <div className="grid max-w-3xl gap-4 p-5">
        {step === 1 ? (
          <div className="grid gap-4">
            <p className="text-sm text-clinical-muted">
              Envie um arquivo CSV (separado por vírgula ou ponto e vírgula, até 500 linhas) ou JSON
              (array de pacientes, <code>{`{ patients: [...] }`}</code> ou exportação Pluma).
              Nenhuma mesclagem silenciosa é realizada.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Formato do arquivo">
                <Select
                  value={format}
                  disabled={pending}
                  onChange={(event) => setFormat(event.target.value === "json" ? "json" : "csv")}
                >
                  <option value="csv">CSV (planilha)</option>
                  <option value="json">JSON</option>
                </Select>
              </Field>
              <Field label="Arquivo CSV ou JSON (máx. 2 MB)">
                <input
                  type="file"
                  accept=".csv,.json,.txt,text/csv,application/json,text/plain"
                  disabled={pending}
                  onChange={(event) => {
                    void handleFileChange(event.target.files?.[0]);
                  }}
                  className="block w-full rounded-md border border-clinical-border-strong bg-clinical-surface px-2.5 py-2 text-sm text-clinical-text file:mr-3 file:rounded file:border-0 file:bg-clinical-surface-subtle file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-clinical-text"
                />
              </Field>
            </div>
            {fileName ? (
              <p className="text-xs text-clinical-muted">
                Arquivo selecionado: <strong className="text-clinical-text">{fileName}</strong>
              </p>
            ) : null}
            {fileError ? (
              <p role="alert" className="text-sm text-clinical-danger-ink">
                {fileError}
              </p>
            ) : null}
            {previewMutation.error ? (
              <p role="alert" className="text-sm text-clinical-danger-ink">
                {previewMutation.error.message}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={!content.trim() || pending}
                onClick={() =>
                  previewMutation.mutate(
                    canEditNotes ? { nextStep: 2 } : { nextStep: 2, mapping: { notes: "" } },
                  )
                }
              >
                <Upload size={15} aria-hidden="true" />
                {previewMutation.isPending ? "Analisando..." : "Analisar colunas"}
              </Button>
            </div>
          </div>
        ) : null}

        {step === 2 && preview ? (
          <div className="grid gap-4">
            <p className="text-sm text-clinical-muted">
              Confira o mapeamento automático das {preview.detectedColumns.length} colunas
              detectadas antes de gerar a pré-visualização.
              {!canEditNotes ? " Observações clínicas não são importadas por este perfil." : ""}
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {visibleFieldKeys.map((field) => (
                <Field
                  key={field}
                  label={`${patientImportFieldLabels[field]}${requiredPatientImportFields.has(field) ? " *" : ""}`}
                >
                  <Select
                    value={mapping[field] ?? ""}
                    disabled={pending}
                    onChange={(event) => {
                      const nextColumn = event.target.value;
                      setMapping((previous) => ({ ...previous, [field]: nextColumn }));
                    }}
                  >
                    <option value="">Não mapear</option>
                    {preview.detectedColumns.map((column) => (
                      <option key={column} value={column}>
                        {column}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
            {previewMutation.error ? (
              <p role="alert" className="text-sm text-clinical-danger-ink">
                {previewMutation.error.message}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-between gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={() => setStep(1)}
              >
                Voltar
              </Button>
              <Button
                type="button"
                disabled={pending}
                onClick={() =>
                  previewMutation.mutate({
                    nextStep: 3,
                    mapping: canEditNotes ? mapping : { ...mapping, notes: "" },
                  })
                }
              >
                {previewMutation.isPending ? "Validando linhas..." : "Gerar pré-visualização"}
              </Button>
            </div>
          </div>
        ) : null}

        {step === 3 && preview ? (
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <SummaryCounter label="Prontos" value={preview.counts.ready} />
              <SummaryCounter
                label="Homônimos"
                value={preview.counts.homonymWarning}
                tone={preview.counts.homonymWarning > 0 ? "warning" : "neutral"}
              />
              <SummaryCounter
                label="CPF duplicado"
                value={preview.counts.duplicateCpf}
                tone={preview.counts.duplicateCpf > 0 ? "danger" : "neutral"}
              />
              <SummaryCounter
                label="Inválidos"
                value={preview.counts.invalid}
                tone={preview.counts.invalid > 0 ? "danger" : "neutral"}
              />
            </div>

            {unresolvedHomonyms.length > 0 ? (
              <p
                role="alert"
                className="rounded-md border border-clinical-warning/40 bg-clinical-warning-surface p-2.5 text-sm text-clinical-warning-ink"
              >
                Escolha explicitamente “Criar novo” ou “Ignorar” para os {unresolvedHomonyms.length}{" "}
                homônimos pendentes antes de aplicar.
              </p>
            ) : null}

            <div className="max-h-72 overflow-auto rounded-lg border border-clinical-border">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-clinical-surface-subtle text-clinical-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Linha</th>
                    <th className="px-3 py-2 font-medium">Dados</th>
                    <th className="px-3 py-2 font-medium">Situação</th>
                    <th className="px-3 py-2 font-medium">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-clinical-border">
                  {preview.rows.map((row) => (
                    <tr key={row.rowIndex} className="align-top">
                      <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums text-clinical-muted">
                        {row.rowIndex + 1}
                      </td>
                      <td className="min-w-44 px-3 py-2 text-clinical-text">
                        <p className="font-medium break-words">{row.sourceSummary}</p>
                        {row.errors.length > 0 ? (
                          <p className="mt-1 text-clinical-danger-ink">{row.errors.join(" ")}</p>
                        ) : null}
                        {row.matches.length > 0 ? (
                          <ul className="mt-1 space-y-0.5 text-clinical-muted">
                            {row.matches.map((match) => (
                              <li key={match.patientId}>
                                Correspondência: {match.fullName}
                                {match.birthDate ? ` (${match.birthDate})` : ""}
                                {match.cpfMasked ? ` · ${match.cpfMasked}` : ""}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {row.status === "ready" ? (
                          <span className="text-clinical-success-ink">Pronto</span>
                        ) : row.status === "homonym_warning" ? (
                          <span className="rounded border border-clinical-warning/40 bg-clinical-warning-surface px-1.5 py-0.5 font-medium text-clinical-warning-ink">
                            Homônimo
                          </span>
                        ) : row.status === "duplicate_cpf" ? (
                          <span className="rounded border border-clinical-danger/40 bg-clinical-danger-surface px-1.5 py-0.5 font-medium text-clinical-danger-ink">
                            CPF duplicado
                          </span>
                        ) : (
                          <span className="rounded border border-clinical-danger/40 bg-clinical-danger-surface px-1.5 py-0.5 font-medium text-clinical-danger-ink">
                            Inválido
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {row.status === "homonym_warning" ? (
                          <Select
                            aria-label={`Decisão para homônimo na linha ${row.rowIndex + 1}`}
                            value={resolutions[row.rowIndex] ?? ""}
                            disabled={pending}
                            onChange={(event) => {
                              const value = event.target.value;
                              setResolutions((previous) =>
                                setPatientImportResolution(previous, row.rowIndex, value),
                              );
                            }}
                          >
                            <option value="">Escolher...</option>
                            <option value="create">Criar novo</option>
                            <option value="skip">Ignorar</option>
                          </Select>
                        ) : row.status === "duplicate_cpf" ? (
                          <span className="text-clinical-muted">Ignorar (bloqueado)</span>
                        ) : row.status === "ready" ? (
                          <span className="text-clinical-muted">Criar</span>
                        ) : (
                          <span className="text-clinical-muted">Não importar</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {applyMutation.error ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-clinical-danger/40 bg-clinical-danger-surface p-2.5 text-sm text-clinical-danger-ink"
              >
                <span>{applyMutation.error.message}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() =>
                    previewMutation.mutate({
                      nextStep: 3,
                      mapping: canEditNotes ? mapping : { ...mapping, notes: "" },
                    })
                  }
                >
                  Revalidar pré-visualização
                </Button>
              </div>
            ) : null}

            <div className="flex flex-wrap justify-between gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={() => setStep(2)}
              >
                Ajustar colunas
              </Button>
              <Button
                type="button"
                disabled={pending || unresolvedHomonyms.length > 0}
                onClick={() => applyMutation.mutate()}
              >
                {applyMutation.isPending ? "Importando..." : "Aplicar importação"}
              </Button>
            </div>
          </div>
        ) : null}

        {step === 4 && result ? (
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <SummaryCounter label="Criados" value={result.createdCount} />
              <SummaryCounter label="Reaproveitados" value={result.replayedCount} />
              <SummaryCounter label="Ignorados" value={result.skippedCount} />
              <SummaryCounter
                label="Falhas"
                value={result.failedCount}
                tone={result.failedCount > 0 ? "danger" : "neutral"}
              />
            </div>

            <div className="max-h-64 overflow-auto rounded-lg border border-clinical-border">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-clinical-surface-subtle text-clinical-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Linha</th>
                    <th className="px-3 py-2 font-medium">Resultado</th>
                    <th className="px-3 py-2 font-medium">Observação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-clinical-border">
                  {result.results.map((item) => (
                    <tr key={item.rowIndex}>
                      <td className="whitespace-nowrap px-3 py-2 font-mono tabular-nums text-clinical-muted">
                        {item.rowIndex + 1}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-medium text-clinical-text">
                        {patientImportOutcomeLabels[item.outcome]}
                      </td>
                      <td className="px-3 py-2 text-clinical-muted">
                        {item.reason ?? (item.patientId ? `ID: ${item.patientId}` : "—")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap justify-between gap-2">
              <div>
                {failedResults.length > 0 ? (
                  <Button type="button" variant="secondary" onClick={downloadErrorCsv}>
                    <Download size={15} aria-hidden="true" />
                    Baixar CSV de erros
                  </Button>
                ) : null}
              </div>
              <Button type="button" onClick={onClose}>
                Concluir
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

function SummaryCounter({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: number;
  tone?: "neutral" | "warning" | "danger";
}) {
  const borderClass =
    tone === "danger"
      ? "border-clinical-danger/40 bg-clinical-danger-surface text-clinical-danger-ink"
      : tone === "warning"
        ? "border-clinical-warning/40 bg-clinical-warning-surface text-clinical-warning-ink"
        : "border-clinical-border bg-clinical-surface-subtle text-clinical-text";
  return (
    <div className={`rounded-md border px-3 py-2 ${borderClass}`}>
      <div className="text-[11px] opacity-80">{label}</div>
      <div className="font-mono text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}
