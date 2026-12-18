import { requestJson, type RpcMethod, type RpcRequestInput } from "@pluma/client-runtime/rpc";
import { TransportError } from "@pluma/contracts/errors";
import {
  ExternalPrescriptionDraftOutput,
  ExternalPrescriptionFetchSignedOutput,
  ExternalPrescriptionProviderListOutput,
  ExternalPrescriptionStatusOutput,
  type ExternalPrescriptionStatus,
} from "@pluma/contracts/rx/provider";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useId, useState } from "react";
import { Badge, Button, Field, Input, Select } from "../components/ui/primitives";
import { clientRuntime } from "../connection/runtime";
import { queryKeys } from "../lib/api";
import { getActiveApiBaseUrl } from "../lib/api/client";

async function requestExternalRx<S extends Schema.Decoder<unknown>>(
  schema: S,
  path: string,
  method: RpcMethod,
  input?: RpcRequestInput,
): Promise<S["Type"]> {
  const base = getActiveApiBaseUrl();
  const epoch = clientRuntime.http.accessEpoch();
  if (epoch === null) throw new TransportError({ status: 401, message: "Sessão expirada." });
  const result = await requestJson(
    base,
    path.split("/"),
    method,
    input,
    clientRuntime.http.fetch,
    undefined,
    clientRuntime.http.run,
  );
  if (epoch !== clientRuntime.http.accessEpoch() || base !== getActiveApiBaseUrl())
    throw new TransportError({ status: 409, message: "O acesso ao prontuário mudou." });
  return Schema.decodeUnknownSync(schema)(result);
}

const statusLabels: Record<ExternalPrescriptionStatus, string> = {
  draft: "Rascunho criado no provedor",
  pending: "Aguardando assinatura no provedor",
  signed: "Assinada no provedor",
  unavailable: "Indisponível no provedor",
};

export function useExternalPrescriptionProviders(enabled: boolean) {
  return useQuery({
    queryKey: ["external-prescription-providers"],
    queryFn: () =>
      requestExternalRx(
        ExternalPrescriptionProviderListOutput,
        "api/prescriptions/external-providers",
        "$get",
      ),
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

export function ExternalPrescriptionProviderPanel({
  prescriptionId,
  patientId,
  revision,
  requiresCpf,
  onSigned,
}: {
  readonly prescriptionId: string;
  readonly patientId: string;
  readonly revision: string;
  readonly requiresCpf: boolean;
  readonly onSigned: (result: { documentId: string; sha256: string }) => void;
}) {
  const consentId = useId();
  const queryClient = useQueryClient();
  const providersQuery = useExternalPrescriptionProviders(true);
  const providers = providersQuery.data?.providers ?? [];

  const [selectedId, setSelectedId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [cpf, setCpf] = useState("");
  const [draftId, setDraftId] = useState<string | null>(null);
  const [remoteStatus, setRemoteStatus] = useState<ExternalPrescriptionStatus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const active = providers.find((item) => item.providerId === selectedId) ?? providers[0];

  const baseInput = { confirmed: true as const, patientId, revision };
  const routePrefix = active
    ? `api/prescriptions/${encodeURIComponent(prescriptionId)}/external/${encodeURIComponent(active.providerId)}`
    : "";

  const sendDraft = useMutation({
    mutationFn: () =>
      requestExternalRx(ExternalPrescriptionDraftOutput, `${routePrefix}/draft`, "$post", {
        json: baseInput,
      }),
    onSuccess: (result) => {
      setDraftId(result.draftId);
      setRemoteStatus("draft");
      setNotice(`Rascunho enviado (${result.draftId}).`);
    },
  });

  const checkStatus = useMutation({
    mutationFn: () =>
      requestExternalRx(ExternalPrescriptionStatusOutput, `${routePrefix}/status`, "$post", {
        json: baseInput,
      }),
    onSuccess: ({ status }) => {
      setRemoteStatus(status);
      setNotice(null);
    },
  });

  const fetchSigned = useMutation({
    mutationFn: () => {
      const digits = cpf.replace(/\D/gu, "");
      return requestExternalRx(
        ExternalPrescriptionFetchSignedOutput,
        `${routePrefix}/fetch-signed`,
        "$post",
        {
          json: {
            ...baseInput,
            ...(digits.length === 11 ? { cpf: digits } : {}),
          },
        },
      );
    },
    onSuccess: async (result) => {
      if (result.status === "pending") {
        setRemoteStatus("pending");
        setNotice("O provedor ainda não disponibilizou o PDF assinado.");
        return;
      }
      setRemoteStatus("signed");
      setNotice("PDF assinado verificado e arquivado no prontuário.");
      await queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) });
      onSigned({ documentId: result.documentId, sha256: result.sha256 });
    },
  });

  if (!active) return null;

  const busy = sendDraft.isPending || checkStatus.isPending || fetchSigned.isPending;
  const error = sendDraft.error ?? checkStatus.error ?? fetchSigned.error;
  const digits = cpf.replace(/\D/gu, "");
  const canFetch =
    confirmed && active.supportsDigitalSignature && (!requiresCpf || digits.length === 11);

  return (
    <div className="mt-2 grid gap-2.5 border-t border-clinical-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-clinical-text">Provedor externo de receita</h4>
        {remoteStatus ? (
          <Badge tone={remoteStatus === "signed" ? "green" : "slate"}>
            {statusLabels[remoteStatus]}
          </Badge>
        ) : null}
      </div>
      <p className="text-xs text-clinical-muted">
        Cada envio exige confirmação explícita e registra auditoria antes da transmissão. O PDF
        assinado só é arquivado após verificação independente da assinatura ICP-Brasil.
      </p>
      {providers.length > 1 ? (
        <Field label="Provedor externo">
          <Select
            value={active.providerId}
            disabled={busy}
            onChange={(event) => {
              setSelectedId(event.target.value);
              setDraftId(null);
              setRemoteStatus(null);
              setNotice(null);
            }}
          >
            {providers.map((item) => (
              <option key={item.providerId} value={item.providerId}>
                {item.displayName}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <p className="text-xs font-medium text-clinical-text">
          Provedor: {active.displayName}
          {draftId ? ` · Rascunho ${draftId}` : ""}
        </p>
      )}
      {requiresCpf ? (
        <Field label="CPF do médico para validação ICP-Brasil">
          <Input
            value={cpf}
            disabled={busy}
            inputMode="numeric"
            maxLength={14}
            placeholder="Somente números"
            onChange={(event) => setCpf(event.target.value)}
          />
        </Field>
      ) : null}
      <label
        htmlFor={consentId}
        className="flex cursor-pointer items-start gap-2 text-xs text-clinical-text"
      >
        <input
          id={consentId}
          type="checkbox"
          className="mt-0.5 accent-clinical-primary"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        <span>
          Autorizo o envio desta revisão da receita ao provedor {active.displayName}
          {active.requiresCloudTransmission ? " (transmissão em nuvem)" : ""}.
        </span>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!confirmed || busy}
          onClick={() => sendDraft.mutate()}
        >
          {sendDraft.isPending ? "Enviando…" : "Enviar rascunho"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!confirmed || busy}
          onClick={() => checkStatus.mutate()}
        >
          {checkStatus.isPending ? "Consultando…" : "Consultar status"}
        </Button>
        {active.supportsDigitalSignature ? (
          <Button
            type="button"
            size="sm"
            disabled={!canFetch || busy}
            onClick={() => fetchSigned.mutate()}
          >
            {fetchSigned.isPending ? "Verificando PDF…" : "Importar PDF assinado"}
          </Button>
        ) : null}
      </div>
      {notice ? <output className="block text-xs text-clinical-muted">{notice}</output> : null}
      {error ? (
        <p role="alert" className="text-xs text-clinical-danger-ink">
          {error.message}
        </p>
      ) : null}
    </div>
  );
}
