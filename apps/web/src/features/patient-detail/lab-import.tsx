import { labUnitCompatible } from "@pluma/contracts/clinical/lab-measurement";
import { useChartCommitGuard } from "./chart-commit-guard";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  labAnalyteLabel,
  labApproval,
  labReviewNotices,
  reviewRows,
  type LabReviewRow,
} from "@pluma/client-runtime/lab-review";
import {
  labReviewNeedsPartialAcknowledgement,
  ocrMediaTypes,
  type LabExtractionProposal,
} from "@pluma/contracts/ai/ocr";
import { DotSquare } from "@pluma/ui";
import { Button, Field, Input } from "../../components/ui/primitives";
import { clinicalApi } from "../../lib/api/client";
import { getEnvironment } from "../../lib/api/settings";
import { readNativeOcr, useNativeExecution } from "../../lib/native-execution";
import { readDeviceOcr, supportsDeviceOcr } from "../../lib/device-ocr";
import { consultationAllowsAi } from "@pluma/contracts/consultation";
import { getConsultation, queryKeys } from "../../lib/api";
import { readOcrUpload } from "../../lib/ocr-upload";
import { useAbortableRequest } from "../../lib/use-abortable-request";
import { LibraryDialog } from "../library/library-controls";
import { Link } from "@tanstack/react-router";

export function LabImport({
  patientId,
  consultationId,
  onSaved,
}: {
  patientId: string;
  consultationId: string | null;
  onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
        Importar laudo (PDF ou foto)
      </Button>
      {open && (
        <LabImportDialog
          key={consultationId ?? "none"}
          patientId={patientId}
          consultationId={consultationId}
          onClose={() => setOpen(false)}
          onSaved={onSaved}
        />
      )}
    </>
  );
}

function LabImportDialog({
  patientId,
  consultationId,
  onClose,
  onSaved,
}: {
  patientId: string;
  consultationId: string | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [recognition, setRecognition] = useState<"native" | "device" | "server">();
  const [refineLabels, setRefineLabels] = useState(false);
  const [reading, setReading] = useState(false);
  const [fileName, setFileName] = useState("");
  const [error, setError] = useState("");
  const [proposal, setProposal] = useState<typeof LabExtractionProposal.Type>();
  const [rows, setRows] = useState<LabReviewRow[]>([]);
  const request = useAbortableRequest();
  const setup = useQuery({
    queryKey: queryKeys.aiServicesStatus,
    queryFn: clinicalApi.getAiServicesStatus,
    retry: false,
  });

  const environment = useQuery({
    queryKey: queryKeys.environment,
    queryFn: ({ signal }) => getEnvironment(signal),
  });
  const { bridge, status: nativeStatus } = useNativeExecution();
  const nativeAvailable = nativeStatus.data?.enabled === true && nativeStatus.data.capabilities.ocr;
  const authorizeNative = useMutation({
    mutationFn: () => bridge?.enable() ?? Promise.resolve(undefined),
    onSuccess: async (state) => {
      await nativeStatus.refetch();
      if (state?.enabled && state.capabilities.ocr) setRecognition("native");
    },
  });
  const deviceAvailable = supportsDeviceOcr();
  const route =
    recognition ??
    (nativeAvailable
      ? "native"
      : deviceAvailable && environment.data?.environment.deploymentMode === "hosted-staging"
        ? "device"
        : "server");
  const ocrStatus = setup.data?.services.find((service) => service.id === "ocr");
  const [acknowledged, setAcknowledged] = useState(false);
  const approval = proposal ? labApproval(rows, proposal, acknowledged) : null;
  const guard = useChartCommitGuard();
  const checkContext = () => guard({ patientId, consultationId });
  const save = useMutation({
    mutationFn: ({ id, input }: { id: string; input: NonNullable<typeof approval> }) => {
      checkContext();
      return clinicalApi.approveExtractedLabs(patientId, id, input);
    },
    onSuccess: async () => {
      await onSaved();
      onClose();
    },
  });

  const discard = (id: string) =>
    clinicalApi.discardExtractedLabs(patientId, id).catch(() => undefined);
  const close = () => {
    request.cancel();
    if (proposal?.rows.length) void discard(proposal.proposalId);
    onClose();
  };
  const upload = async (file: File) => {
    const signal = request.start();
    setReading(true);
    setFileName(file.name);
    setError("");
    const work = async () => {
      checkContext();
      if (proposal?.rows.length) await discard(proposal.proposalId);
      if (signal.aborted) return;
      setProposal(undefined);
      setRows([]);
      setAcknowledged(false);
      save.reset();
      const input = await readOcrUpload(file, signal);
      checkContext();
      let expectedAiChoiceAt: string | null | undefined;
      if (consultationId && (route === "native" || route === "device")) {
        const { consultation } = await getConsultation(consultationId);
        if (
          consultation.patientId !== patientId ||
          consultation.status !== "in_progress" ||
          !consultationAllowsAi(consultation.aiPreference)
        )
          throw new Error("O atendimento não está autorizado para leitura automática.");
        expectedAiChoiceAt = consultation.aiPreferenceRecordedAt ?? null;
        signal.throwIfAborted();
      }
      checkContext();
      const deviceOcrReport =
        route === "native"
          ? await readNativeOcr(input, signal)
          : route === "device"
            ? await readDeviceOcr(file, input.mediaType, signal)
            : undefined;
      signal.throwIfAborted();
      checkContext();
      const result = await clinicalApi.extractLabs(
        patientId,
        {
          ...input,
          ...(deviceOcrReport && { deviceOcrReport }),
          ...(expectedAiChoiceAt !== undefined && { expectedAiChoiceAt }),
          ...(consultationId && { consultationId }),
          ...(refineLabels && { refineLabels }),
        },
        signal,
      );
      if (signal.aborted) {
        if (result.rows.length) void discard(result.proposalId);
        return;
      }
      try {
        checkContext();
      } catch (cause) {
        if (result.rows.length) void discard(result.proposalId);
        throw cause;
      }
      setProposal(result);
      setRows(reviewRows(result));
    };
    return work()
      .catch((cause: unknown) => {
        if (!signal.aborted)
          setError(cause instanceof Error ? cause.message : "Não foi possível ler o laudo.");
      })
      .finally(() => {
        if (!signal.aborted) setReading(false);
      });
  };
  const edit = (id: string, change: Partial<Omit<LabReviewRow, "source">>) =>
    setRows((current) =>
      current.map((row) => (row.source.id === id ? { ...row, ...change } : row)),
    );

  return (
    <LibraryDialog
      title="Importar laudo (PDF ou foto)"
      onClose={close}
      busy={save.isPending}
      dirty={Boolean(proposal?.rows.length)}
    >
      {({ requestClose }) => (
        <div className="grid gap-4">
          <label className="grid gap-1.5 text-sm font-medium">
            Local do reconhecimento
            <select
              className="rounded-lg border border-clinical-border p-2"
              value={route}
              disabled={reading || save.isPending}
              onChange={(event) =>
                setRecognition(
                  event.currentTarget.value === "native"
                    ? "native"
                    : event.currentTarget.value === "device"
                      ? "device"
                      : "server",
                )
              }
            >
              {bridge && (
                <option value="native" disabled={!nativeAvailable}>
                  Neste computador (OCR nativo)
                </option>
              )}
              <option value="device" disabled={!deviceAvailable}>
                Neste dispositivo (OCR)
              </option>
              <option value="server">No servidor da clínica (OCR)</option>
            </select>
          </label>
          {bridge && !nativeStatus.data?.enabled && (
            <Button
              type="button"
              variant="secondary"
              disabled={authorizeNative.isPending || reading || save.isPending}
              onClick={() => authorizeNative.mutate()}
            >
              Autorizar OCR nativo neste computador
            </Button>
          )}
          {bridge && nativeStatus.data?.enabled && !nativeAvailable && (
            <p className="text-sm text-clinical-muted">
              OCR nativo não instalado ou inativo. Use o OCR do navegador ou instale o modelo no
              aplicativo local.
            </p>
          )}
          {route !== "server" && (
            <p className="text-sm text-clinical-muted">
              O reconhecimento usa o processador deste dispositivo. O texto e o laudo original são
              enviados ao servidor da clínica para conferência e arquivamento. Se a leitura falhar,
              selecione outro modo manualmente.
            </p>
          )}
          <label className="grid gap-1.5 text-sm font-medium">
            <span>Arquivo do laudo</span>
            <input
              type="file"
              className="peer sr-only"
              accept={ocrMediaTypes.join(",")}
              disabled={reading || save.isPending}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void upload(file);
              }}
            />
            <span
              aria-hidden="true"
              className="cursor-pointer break-words rounded-lg border border-clinical-border px-3 py-2 peer-focus-visible:ring-2 peer-focus-visible:ring-clinical-primary peer-disabled:cursor-not-allowed peer-disabled:opacity-60"
            >
              {fileName || "Selecionar PDF ou foto"}
            </span>
          </label>
          {route === "server" && (
            <p className="text-sm text-clinical-muted">
              {ocrStatus && (
                <>
                  OCR local:{" "}
                  {ocrStatus.state === "connected"
                    ? "disponível"
                    : (ocrStatus.detail ?? ocrStatus.providerLabel)}
                  .{" "}
                </>
              )}
              A leitura precisa do OCR no computador da clínica. Confira a instalação e ativação em{" "}
              <Link
                to="/settings"
                search={{ section: "resources", resource: "ocr" }}
                className="font-medium underline"
              >
                Recursos locais → Leitura de laudos
              </Link>
              .
            </p>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={refineLabels}
              disabled={reading || save.isPending}
              onChange={(event) => setRefineLabels(event.target.checked)}
            />
            Revisar rótulos incomuns com IA local ou enviar só rótulos pseudonimizados à nuvem ZDR
            configurada
          </label>
          {reading && (
            <output className="flex items-center gap-2.5 rounded-lg border border-clinical-border bg-clinical-surface-subtle px-3 py-2 text-sm text-clinical-text">
              <DotSquare animation="read" size={24} decorative className="text-clinical-primary" />
              <span>
                {route !== "server"
                  ? "Reconhecendo o texto neste dispositivo…"
                  : "Reconhecendo o texto no computador da clínica…"}
              </span>
            </output>
          )}
          {proposal && (
            <div className="grid gap-4 lg:grid-cols-2">
              <section className="min-w-0">
                <h3 className="font-semibold">Texto reconhecido no laudo</h3>
                <div className="mt-2 grid gap-2">
                  {proposal.report.pages.map(({ page, text }) => (
                    <details key={page} className="rounded-lg border border-clinical-border p-3">
                      <summary className="cursor-pointer">Página {page}</summary>
                      <p className="mt-2 whitespace-pre-wrap break-words text-sm">
                        {text || "Sem texto reconhecido."}
                      </p>
                    </details>
                  ))}
                </div>
              </section>
              <section className="grid min-w-0 gap-3">
                <h3 className="font-semibold">Resultados para conferência</h3>
                {proposal.recognition === "device" && (
                  <p>
                    OCR deste dispositivo. Confira cada resultado no laudo original antes de
                    confirmar.
                  </p>
                )}
                <p>Ao confirmar, o laudo original será arquivado com os exames selecionados.</p>
                <p>Inclua somente os resultados atuais que você conferiu no original.</p>
                {proposal.reviewSummary.notices.length > 0 && (
                  <details>
                    <summary>
                      Linhas excluídas ou com ressalvas (
                      {proposal.reviewSummary.notices.length +
                        proposal.reviewSummary.unlistedNotices}
                      )
                    </summary>
                    <ul>
                      {labReviewNotices(proposal).map((notice) => (
                        <li key={notice}>{notice}</li>
                      ))}
                    </ul>
                    {proposal.reviewSummary.unlistedNotices > 0 && (
                      <p>
                        Mais {proposal.reviewSummary.unlistedNotices} avisos não exibidos. Confira
                        as páginas acima.
                      </p>
                    )}
                  </details>
                )}
                {labReviewNeedsPartialAcknowledgement(proposal.reviewSummary) && (
                  <label>
                    <input
                      type="checkbox"
                      checked={acknowledged}
                      disabled={save.isPending}
                      onChange={(event) => setAcknowledged(event.target.checked)}
                    />{" "}
                    Conferi a leitura parcial e as omissões no original.
                  </label>
                )}
                {!rows.length && (
                  <p>Nenhum exame compatível foi reconhecido. Confira o texto do laudo.</p>
                )}
                {rows.map(({ source, included, value, unit, collectionDate }) => (
                  <fieldset
                    key={source.id}
                    className="grid min-w-0 gap-2 rounded-lg border border-clinical-border p-3"
                    disabled={save.isPending}
                  >
                    <legend className="px-1 font-semibold">
                      {labAnalyteLabel(source.analyte)}
                    </legend>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={included}
                        onChange={(event) => edit(source.id, { included: event.target.checked })}
                      />
                      Incluir resultado
                    </label>
                    <blockquote className="break-words text-sm text-clinical-muted">
                      Página {source.evidence.page} · {source.evidence.excerpt}
                    </blockquote>
                    {source.priorResultText && (
                      <p>Anterior (não importado): {source.priorResultText}</p>
                    )}
                    {source.referenceRange && (
                      <p>Referência (não importada): {source.referenceRange}</p>
                    )}
                    {source.collectionEvidence && (
                      <p className="break-words text-sm text-clinical-muted">
                        Página {source.collectionEvidence.page} ·{" "}
                        {source.collectionEvidence.excerpt}
                      </p>
                    )}
                    {included && (
                      <>
                        <Field label="Valor">
                          <Input
                            value={value}
                            onChange={(event) => edit(source.id, { value: event.target.value })}
                          />
                        </Field>
                        <Field
                          label={
                            !source.unit && !labUnitCompatible(source.analyte, source.value, null)
                              ? "Unidade · ausente no laudo"
                              : "Unidade"
                          }
                        >
                          <Input
                            value={unit}
                            aria-invalid={!labUnitCompatible(source.analyte, source.value, unit)}
                            onChange={(event) => edit(source.id, { unit: event.target.value })}
                          />
                        </Field>
                        <Field
                          label={
                            !source.collectionDate
                              ? "Data da coleta · ausente no laudo"
                              : "Data da coleta"
                          }
                        >
                          <Input
                            placeholder="DD/MM/AAAA"
                            maxLength={10}
                            aria-invalid={!collectionDate}
                            value={collectionDate}
                            onChange={(event) =>
                              edit(source.id, { collectionDate: event.target.value })
                            }
                          />
                        </Field>
                      </>
                    )}
                  </fieldset>
                ))}
              </section>
            </div>
          )}
          {(error || save.error) && (
            <p role="alert" className="text-sm text-clinical-danger">
              {error || save.error?.message}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={save.isPending}
              onClick={requestClose}
            >
              Cancelar
            </Button>
            {proposal && rows.length > 0 && (
              <Button
                type="button"
                disabled={!approval || save.isPending || reading}
                onClick={() => {
                  if (approval) save.mutate({ id: proposal.proposalId, input: approval });
                }}
                className="h-auto whitespace-normal"
              >
                Confirmar e salvar exames no prontuário
              </Button>
            )}
          </div>
        </div>
      )}
    </LibraryDialog>
  );
}
