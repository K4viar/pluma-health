import { activeSignedDocument } from "@pluma/client-runtime/operations";
import type {
  DeliverableDocumentType,
  DocumentDeliveryView,
  RecordDocumentDeliveryInput,
} from "@pluma/contracts/clinical/document-delivery";
import type { DocumentIssueSnapshot } from "@pluma/contracts/clinical/document-issue";
import { useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Circle, RotateCcw } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Badge, Button, EmptyState, Input } from "../../components/ui/primitives";
import { clientRuntime } from "../../connection/runtime";
import {
  listDocumentDeliveries,
  listPatientDocuments,
  queryKeys,
  recordDocumentDelivery,
} from "../../lib/api";
import { SectionAnchor } from "./section-anchor";

function deliveryChannelLabel(channel: DocumentDeliveryView["channel"]) {
  return channel === "electronic_signed_original"
    ? "Original digital assinado"
    : "Cópia em papel assinada";
}

export function DocumentDeliveryToggle({
  documentType,
  documentId,
  patientId,
  sourceHead,
  issue,
  deliveredAt: legacyDeliveredAt,
  canWrite,
  onUpdated,
}: {
  documentType: DeliverableDocumentType;
  documentId: string;
  patientId: string;
  sourceHead?: string | undefined;
  issue?: DocumentIssueSnapshot | undefined;
  deliveredAt?: string | null | undefined;
  canWrite: boolean;
  onUpdated: () => Promise<unknown> | void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [confirmNote, setConfirmNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const confirmRequestIdRef = useRef<{ key: string; id: string } | null>(null);
  const withdrawRequestIdRef = useRef<{ key: string; id: string } | null>(null);
  const scopeKey = `${patientId}:${documentType}:${documentId}:${sourceHead ?? ""}`;
  const scopeRef = useRef(scopeKey);
  useLayoutEffect(() => {
    scopeRef.current = scopeKey;
  }, [scopeKey]);

  const formalDeliverable =
    Boolean(sourceHead) &&
    Boolean(issue) &&
    issue?.kind === documentType &&
    issue.mode !== "clinical_record" &&
    issue.identity.kind === "complete";
  const needsSignedOriginal = formalDeliverable && issue?.mode === "electronic_candidate";

  const deliveriesQuery = useQuery({
    queryKey: queryKeys.documentDeliveries(patientId),
    queryFn: ({ signal }) => listDocumentDeliveries({ patientId }, signal),
    enabled: Boolean(patientId),
  });
  const archivesQuery = useQuery({
    queryKey: queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    enabled: Boolean(patientId) && needsSignedOriginal,
  });

  const mutation = useMutation({
    mutationFn: async (input: {
      payload: RecordDocumentDeliveryInput;
      epoch: number | null;
      expectedScope: string;
    }) => {
      if (input.epoch === null || input.epoch !== clientRuntime.http.accessEpoch()) {
        throw new Error("O acesso ao prontuário mudou. Atualize antes de confirmar.");
      }
      const result = await recordDocumentDelivery(input.payload);
      return {
        result,
        stale:
          input.epoch !== clientRuntime.http.accessEpoch() ||
          scopeRef.current !== input.expectedScope,
      };
    },
    onSuccess: async ({ result, stale }) => {
      if (stale) return;
      if (result.delivery.status === "confirmed") {
        confirmRequestIdRef.current = null;
        setConfirming(false);
        setConfirmNote("");
      } else {
        withdrawRequestIdRef.current = null;
        setWithdrawing(false);
        setWithdrawReason("");
      }
      toast({
        title:
          result.delivery.status === "confirmed"
            ? "Entrega documental confirmada."
            : "Confirmação de entrega retirada.",
        tone: "success",
      });
      await Promise.all([
        Promise.resolve(onUpdated()),
        queryClient.invalidateQueries({ queryKey: queryKeys.documentDeliveries(patientId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
      ]);
    },
    onError: (error) => {
      toast({
        title: error instanceof Error ? error.message : "Não foi possível atualizar a entrega.",
        tone: "danger",
      });
    },
  });

  if (issue?.mode === "clinical_record") return null;

  if (deliveriesQuery.isError || (needsSignedOriginal && archivesQuery.isError)) {
    return (
      <div className="no-print flex flex-wrap items-center gap-2 text-xs text-clinical-danger-ink">
        <span role="alert">Não foi possível confirmar o estado de entrega.</span>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => {
            void deliveriesQuery.refetch();
            if (needsSignedOriginal) void archivesQuery.refetch();
          }}
        >
          Recarregar entrega
        </Button>
      </div>
    );
  }

  if (deliveriesQuery.isPending || (needsSignedOriginal && archivesQuery.isPending)) {
    return (
      <span className="no-print text-xs text-clinical-muted">Conferindo estado de entrega…</span>
    );
  }

  const docDeliveries = deliveriesQuery.data.deliveries.filter(
    (entry) =>
      entry.patientId === patientId &&
      entry.documentType === documentType &&
      entry.documentId === documentId,
  );
  const currentConfirmed = docDeliveries.find(
    (entry) => entry.currentRevision && entry.status === "confirmed",
  );
  const historyEntries = docDeliveries.filter((entry) => entry.id !== currentConfirmed?.id);
  const signedOriginalDoc =
    needsSignedOriginal && sourceHead && issue
      ? activeSignedDocument(
          archivesQuery.data?.patientDocuments ?? [],
          patientId,
          documentType,
          documentId,
          sourceHead,
        )
      : undefined;
  const verifiedSignedOriginal =
    signedOriginalDoc?.signedPdf &&
    signedOriginalDoc.signedPdf.issueReviewDigest === issue?.reviewDigest &&
    (signedOriginalDoc.signedPdf.provider !== "serpro" ||
      Boolean(signedOriginalDoc.signedPdf.detachedSignature))
      ? signedOriginalDoc
      : undefined;

  if (!formalDeliverable) {
    if (!legacyDeliveredAt && !docDeliveries.length) return null;
    return (
      <div className="no-print flex flex-wrap items-center gap-2 text-xs text-clinical-muted">
        {legacyDeliveredAt ? (
          <Badge tone="slate">
            Registro histórico de entrega ({new Date(legacyDeliveredAt).toLocaleDateString("pt-BR")}
            ) — sem recibo estruturado
          </Badge>
        ) : null}
      </div>
    );
  }

  const submitConfirm = () => {
    if (!sourceHead || !issue) return;
    if (needsSignedOriginal && !verifiedSignedOriginal?.signedPdf) return;
    const trimmedNote = confirmNote.trim();
    const intentKey = JSON.stringify({
      patientId,
      documentType,
      documentId,
      expectedSourceHead: sourceHead,
      channel: issue.mode === "paper" ? "paper_handover" : "electronic_signed_original",
      signedOriginalId: verifiedSignedOriginal?.id ?? null,
      signedOriginalSha256: verifiedSignedOriginal?.signedPdf?.sha256 ?? null,
      detachedId: verifiedSignedOriginal?.signedPdf?.detachedSignature?.id ?? null,
      detachedSha256: verifiedSignedOriginal?.signedPdf?.detachedSignature?.sha256 ?? null,
      note: trimmedNote,
    });
    const requestId =
      confirmRequestIdRef.current?.key === intentKey
        ? confirmRequestIdRef.current.id
        : crypto.randomUUID();
    confirmRequestIdRef.current = { key: intentKey, id: requestId };
    const payload: RecordDocumentDeliveryInput =
      issue.mode === "paper"
        ? {
            action: "confirm",
            requestId,
            patientId,
            documentType,
            documentId,
            expectedSourceHead: sourceHead,
            channel: "paper_handover",
            ...(trimmedNote ? { note: trimmedNote } : {}),
          }
        : {
            action: "confirm",
            requestId,
            patientId,
            documentType,
            documentId,
            expectedSourceHead: sourceHead,
            channel: "electronic_signed_original",
            signedOriginal: {
              documentId: verifiedSignedOriginal!.id,
              sha256: verifiedSignedOriginal!.signedPdf!.sha256,
              ...(verifiedSignedOriginal!.signedPdf!.detachedSignature
                ? {
                    detachedSignatureDocumentId:
                      verifiedSignedOriginal!.signedPdf!.detachedSignature.id,
                    detachedSignatureSha256:
                      verifiedSignedOriginal!.signedPdf!.detachedSignature.sha256,
                  }
                : {}),
            },
            ...(trimmedNote ? { note: trimmedNote } : {}),
          };
    mutation.mutate({
      payload,
      epoch: clientRuntime.http.accessEpoch(),
      expectedScope: scopeKey,
    });
  };

  const submitWithdraw = () => {
    const trimmedReason = withdrawReason.trim();
    if (!currentConfirmed || trimmedReason.length < 3) return;
    const intentKey = JSON.stringify({
      patientId,
      documentType,
      documentId,
      deliveryId: currentConfirmed.id,
      expectedUpdatedAt: currentConfirmed.updatedAt,
      reason: trimmedReason,
    });
    const requestId =
      withdrawRequestIdRef.current?.key === intentKey
        ? withdrawRequestIdRef.current.id
        : crypto.randomUUID();
    withdrawRequestIdRef.current = { key: intentKey, id: requestId };
    mutation.mutate({
      payload: {
        action: "withdraw",
        requestId,
        patientId,
        documentType,
        documentId,
        deliveryId: currentConfirmed.id,
        expectedUpdatedAt: currentConfirmed.updatedAt,
        reason: trimmedReason,
      },
      epoch: clientRuntime.http.accessEpoch(),
      expectedScope: scopeKey,
    });
  };

  return (
    <div className="no-print grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {currentConfirmed ? (
          <>
            <span className="inline-flex items-center gap-1 text-xs font-medium text-clinical-success-ink">
              <CheckCircle2 size={14} aria-hidden="true" />
              Entregue em {new Date(currentConfirmed.confirmedAt).toLocaleString("pt-BR")} ·{" "}
              {deliveryChannelLabel(currentConfirmed.channel)} · {currentConfirmed.confirmedByName}
            </span>
            {canWrite && !withdrawing ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={mutation.isPending}
                onClick={() => {
                  withdrawRequestIdRef.current = null;
                  setWithdrawing(true);
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />
                Retirar entrega
              </Button>
            ) : null}
          </>
        ) : needsSignedOriginal && !verifiedSignedOriginal ? (
          <Badge tone="amber">Aguardando PDF assinado para entrega</Badge>
        ) : canWrite ? (
          confirming ? null : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={mutation.isPending}
              onClick={() => {
                confirmRequestIdRef.current = null;
                setConfirming(true);
              }}
            >
              <Circle size={14} aria-hidden="true" />
              {needsSignedOriginal
                ? "Confirmar entrega do original assinado"
                : "Confirmar entrega em papel"}
            </Button>
          )
        ) : (
          <Badge tone="slate">Entrega não confirmada</Badge>
        )}
      </div>

      {canWrite && confirming && !currentConfirmed ? (
        <div className="grid gap-2 rounded-md border border-clinical-border bg-clinical-surface p-2.5 text-xs">
          <p className="font-medium text-clinical-text">
            {needsSignedOriginal
              ? "Confirme que o arquivo original assinado foi entregue ao paciente (baixar ou imprimir não confirma entrega)."
              : "Confirme que a via em papel assinada à mão foi entregue ao paciente (imprimir não confirma entrega)."}
          </p>
          <Input
            aria-label="Observação da entrega (opcional)"
            placeholder="Observação opcional (ex.: entregue em mãos ao paciente)"
            maxLength={500}
            value={confirmNote}
            onChange={(event) => setConfirmNote(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={mutation.isPending} onClick={submitConfirm}>
              {mutation.isPending ? "Confirmando…" : "Confirmar entrega"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={mutation.isPending}
              onClick={() => {
                setConfirming(false);
                setConfirmNote("");
              }}
            >
              Cancelar
            </Button>
          </div>
        </div>
      ) : null}

      {canWrite && withdrawing && currentConfirmed ? (
        <div className="grid gap-2 rounded-md border border-clinical-warning/40 bg-clinical-warning-surface p-2.5 text-xs">
          <p className="font-medium text-clinical-warning-ink">
            Retirar confirmação de entrega (o registro anterior permanece no histórico):
          </p>
          <Input
            aria-label="Motivo da retirada da entrega"
            placeholder="Motivo (mínimo 3 caracteres)"
            maxLength={500}
            value={withdrawReason}
            onChange={(event) => setWithdrawReason(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="danger"
              disabled={mutation.isPending || withdrawReason.trim().length < 3}
              onClick={submitWithdraw}
            >
              {mutation.isPending ? "Retirando…" : "Confirmar retirada"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={mutation.isPending}
              onClick={() => {
                setWithdrawing(false);
                setWithdrawReason("");
              }}
            >
              Cancelar
            </Button>
          </div>
        </div>
      ) : null}

      {historyEntries.length > 0 ? (
        <details className="text-xs text-clinical-muted">
          <summary className="cursor-pointer font-medium text-clinical-primary hover:underline">
            Histórico de entregas ({historyEntries.length})
          </summary>
          <ul className="mt-1 grid gap-1 border-l-2 border-clinical-border pl-2.5">
            {historyEntries.map((entry) => (
              <li key={entry.id}>
                {deliveryChannelLabel(entry.channel)} · confirmado em{" "}
                {new Date(entry.confirmedAt).toLocaleString("pt-BR")} por {entry.confirmedByName}
                {!entry.currentRevision ? " · revisão anterior" : ""}
                {entry.withdrawal
                  ? ` · retirado em ${new Date(entry.withdrawal.withdrawnAt).toLocaleString("pt-BR")} por ${entry.withdrawal.withdrawnByName} (${entry.withdrawal.reason})`
                  : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

type RecordItem = {
  id: string;
  title: string;
  subtitle: string;
  body: ReactNode;
};

export function RecordList({
  id,
  title,
  empty,
  items,
}: {
  id?: string | undefined;
  title: string;
  empty: string;
  items: RecordItem[];
}) {
  // Compact rows: the initially most recent record starts expanded by ID (so a
  // newly arriving first record does not collapse it), and collapsed bodies
  // stay mounted while hidden so in-progress correction drafts survive toggling.
  const [defaultExpandedId, setDefaultExpandedId] = useState<string | null>(
    () => items[0]?.id ?? null,
  );
  const [expandedById, setExpandedById] = useState<Readonly<Record<string, boolean>>>({});
  if (defaultExpandedId === null && items[0]) {
    setDefaultExpandedId(items[0].id);
  }
  const activeDefaultId = defaultExpandedId ?? items[0]?.id ?? null;
  const toggle = (itemId: string, currentlyExpanded: boolean) =>
    setExpandedById((previous) => ({ ...previous, [itemId]: !currentlyExpanded }));

  return (
    <SectionAnchor id={id} className="mt-4 border-t border-clinical-border pt-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-clinical-text">{title}</h3>
        {items.length > 0 ? (
          <span className="text-xs tabular-nums text-clinical-muted">
            {items.length} {items.length === 1 ? "registro" : "registros"}
          </span>
        ) : null}
      </div>
      {items.length > 0 ? (
        <div className="grid gap-2">
          {items.map((item) => {
            const expanded = expandedById[item.id] ?? item.id === activeDefaultId;
            return (
              <article
                key={item.id}
                className="rounded-md border border-clinical-border bg-clinical-surface-subtle"
              >
                <div className="relative flex min-h-11 items-center justify-between gap-3 rounded-md px-3 py-2 transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-clinical-primary">
                  <div className="min-w-0">
                    <h4 className="break-words text-sm font-semibold text-clinical-text [overflow-wrap:anywhere]">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggle(item.id, expanded)}
                        className="cursor-pointer text-left focus:outline-none after:absolute after:inset-0 after:rounded-md after:content-['']"
                      >
                        {item.title}
                      </button>
                    </h4>
                    <p className="text-xs text-clinical-muted">{item.subtitle}</p>
                  </div>
                  <ChevronDown
                    size={18}
                    aria-hidden="true"
                    className={`shrink-0 text-clinical-muted transition-transform duration-[var(--motion-duration-fast)] ${expanded ? "rotate-180" : ""}`}
                  />
                </div>
                <div
                  hidden={!expanded}
                  className="break-words px-3 pb-3 text-sm text-clinical-text [overflow-wrap:anywhere]"
                >
                  {item.body}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState>{empty}</EmptyState>
      )}
    </SectionAnchor>
  );
}
