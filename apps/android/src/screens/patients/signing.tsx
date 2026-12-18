import { useState } from "react";
import { Linking, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { TransportError } from "@pluma/contracts/errors";
import {
  clinicalSigningStatus,
  clinicalSigningPrepared,
  clinicalSigningPreview,
  clinicalSigningAuthorization,
  clinicalSigningPoll,
  clinicalSigningCompleted,
  type SigningSourceKind,
  type ClinicalSigningAuthorization,
} from "@pluma/contracts/patient-document";
import {
  ExternalPrescriptionDraftOutput,
  ExternalPrescriptionFetchSignedOutput,
  ExternalPrescriptionProviderListOutput,
  ExternalPrescriptionStatusOutput,
  type ExternalPrescriptionStatus,
} from "@pluma/contracts/rx/provider";
import { encodeQrMatrix } from "@pluma/shared/qr-svg";
import { choosePatientFile, savePatientFile, saveArchivedSignedPdf } from "../../patient-files";
import { Action, ActionRow, Field, Message, Section, SelectField, SwitchRow } from "../../ui";
import type { Hub } from "../../hub";

const base = "/api/vidaas";
type Attempt = { id: string; reviewedFile: boolean; authorization?: ClinicalSigningAuthorization };
function Qr({ payload }: { payload: string }) {
  const matrix = encodeQrMatrix(payload),
    module = Math.max(2, Math.floor(240 / (matrix.length + 8)));
  const rows = matrix.map((row, y) => ({
    y,
    cells: row.map((dark, x) => ({ x, dark })),
  }));
  return (
    <View
      accessible
      accessibilityLabel="QR Code de autorização do certificado"
      accessibilityRole="image"
      style={{ alignSelf: "center", backgroundColor: "white", padding: module * 4 }}
    >
      {rows.map((row) => (
        <View key={row.y} style={{ flexDirection: "row" }}>
          {row.cells.map(({ dark, x }) => (
            <View
              key={x}
              style={{ width: module, height: module, backgroundColor: dark ? "black" : "white" }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}
export function ClinicalSigning({
  hub,
  kind,
  id,
  updatedAt,
  patientId,
}: {
  hub: Hub;
  kind: SigningSourceKind;
  id: string;
  updatedAt: string;
  patientId: string;
}) {
  const client = useQueryClient();
  const [cpf, setCpf] = useState("");
  const [aiDisclosed, setAiDisclosed] = useState(false);
  const [credential, setCredential] = useState("");
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [result, setResult] = useState<{ documentId: string; sha256: string } | null>(null);
  const status = useQuery({
    queryKey: ["remote-signing-status", id],
    queryFn: () => hub.request(base + "/status", clinicalSigningStatus),
    retry: false,
  });
  const externalRx = useQuery({
    queryKey: ["external-prescription-providers"],
    enabled: kind === "prescription",
    queryFn: () =>
      hub.request("/api/prescriptions/external-providers", ExternalPrescriptionProviderListOutput),
    retry: false,
  });
  const externalProviders = externalRx.data?.providers ?? [];
  const [chosen, setChosen] = useState<"vidaas" | "birdid" | "safeid" | "externalPdf" | null>(null);
  const provider =
    chosen ??
    (status.data?.externalPdf
      ? "externalPdf"
      : status.data?.available
        ? "vidaas"
        : status.data?.birdid
          ? "birdid"
          : "safeid");
  const requiresCpf =
    provider === "externalPdf"
      ? !status.data?.bound
      : provider === "vidaas"
        ? status.data?.vidaasRequiresCpf
        : provider === "birdid"
          ? status.data?.birdidRequiresCpf
          : status.data?.safeidRequiresCpf;
  const path = base + "/attempts/" + attempt?.id;
  const poll = useQuery({
    queryKey: ["remote-signing-poll", attempt?.id],
    enabled: attempt?.authorization?.kind === "qr",
    queryFn: () => hub.request(path + "/poll", clinicalSigningPoll, { method: "POST", body: {} }),
    retry: false,
    gcTime: 0,
    refetchInterval: (q) =>
      q.state.status === "error" || (q.state.data && q.state.data.status !== "pending")
        ? false
        : 2500,
  });
  const task = useMutation({
    mutationFn: async (
      action: "prepare" | "review" | "begin" | "finish" | "cancel" | "save" | "import",
    ) => {
      if (action === "prepare") {
        const data = await hub.request(base + "/prepare", clinicalSigningPrepared, {
          method: "POST",
          body: {
            provider,
            kind,
            sourceId: id,
            expectedUpdatedAt: updatedAt,
            ...(aiDisclosed ? { aiAssistanceDisclosed: true } : {}),
            ...(requiresCpf ? { cpf: cpf.replace(/\D/gu, "") } : {}),
          },
        });
        setChosen(provider);
        setAttempt({ id: data.attemptId, reviewedFile: false });
        return;
      }
      if (action === "save" && result) {
        await saveArchivedSignedPdf(hub, patientId, result.documentId, result.sha256, true);
        return;
      }
      if (!attempt) throw new Error("Operação indisponível.");
      if (action === "cancel") {
        try {
          await hub.request(path, Schema.Struct({ cancelled: Schema.Boolean }), {
            method: "DELETE",
          });
        } catch (error) {
          if (!(error instanceof TransportError && error.status === 404)) throw error;
        }
        setAttempt(null);
        return;
      }
      if (action === "review") {
        const epoch = hub.http.accessEpoch();
        const data = await hub.request(path + "/preview-json", clinicalSigningPreview);
        const saved = await savePatientFile(
          hub,
          {
            fileName: "revisar.pdf",
            mimeType: "application/pdf",
            content: data.pdfBase64,
            base64: true,
            openWhenSaved: true,
          },
          epoch,
        );
        if (saved) setAttempt({ ...attempt, reviewedFile: true });
        return;
      }
      if (action === "import" && provider === "externalPdf" && attempt.reviewedFile) {
        const file = await choosePatientFile(hub);
        if (!file) return;
        if (file.mimeType !== "application/pdf" || file.accessEpoch !== hub.http.accessEpoch())
          throw new Error("Selecione o PDF original assinado no contexto de acesso atual.");
        const signed = await hub.request(path + "/import-signed", clinicalSigningCompleted, {
          method: "POST",
          body: { reviewed: true, pdfBase64: file.contentBase64 },
        });
        setResult({ documentId: signed.documentId, sha256: signed.sha256 });
        setAttempt(null);
        await client.invalidateQueries();
        return;
      }
      if (action === "begin" && attempt.reviewedFile && provider !== "externalPdf") {
        const authorization = await hub.request(path + "/begin", clinicalSigningAuthorization, {
          method: "POST",
          body: {
            reviewed: true,
          },
        });
        setAttempt({ ...attempt, authorization });
        return;
      }
      if (action === "finish" && attempt.authorization) {
        const signed = await hub.request(path + "/finish", clinicalSigningCompleted, {
          method: "POST",
          body:
            attempt.authorization.kind !== "redirect" ? {} : { credentialId: credential.trim() },
        });
        setResult({ documentId: signed.documentId, sha256: signed.sha256 });
        setAttempt(null);
        await client.invalidateQueries();
        return;
      }
      throw new Error("Operação indisponível.");
    },
    onSettled: () => {
      setCredential("");
      void status.refetch();
    },
  });
  const hasStandard = Boolean(
    status.data?.available ||
    status.data?.birdid ||
    status.data?.safeid ||
    status.data?.externalPdf,
  );
  if (!hasStandard && !externalProviders.length && !attempt && !result)
    return kind === "consultation" && status.isSuccess ? (
      <Message muted>
        Assinatura indisponível neste dispositivo. Utilize o certificado local no computador ou um
        provedor remoto configurado.
      </Message>
    ) : null;
  const availableProviders = (
    [
      {
        id: "externalPdf",
        label: "Assinar fora e reimportar PDF",
        available: status.data?.externalPdf,
      },
      { id: "vidaas", label: "VIDaaS", available: status.data?.available },
      { id: "birdid", label: "Bird ID", available: status.data?.birdid },
      { id: "safeid", label: "SafeID", available: status.data?.safeid },
    ] as const
  ).filter((item) => item.available);
  const busy = task.isPending;
  return (
    <Section title="Assinatura digital · ICP-Brasil">
      {!attempt && !result && hasStandard && (
        <>
          <Message>
            O PDF será preparado no cofre. Revise todas as páginas antes de autorizar.
          </Message>
          {availableProviders.length === 1 ? (
            <Message>Certificado: {availableProviders[0]?.label}</Message>
          ) : (
            availableProviders.map((item) => (
              <Action
                key={item.id}
                secondary
                label={provider === item.id ? item.label + " (selecionado)" : "Usar " + item.label}
                disabled={busy}
                onPress={() => setChosen(item.id)}
              />
            ))
          )}
          {requiresCpf && (
            <Field
              label="Seu CPF"
              value={cpf}
              onChangeText={setCpf}
              keyboardType="numeric"
              maxLength={14}
            />
          )}
          <Action
            secondary
            label={aiDisclosed ? "Auxílio de IA revisado: sim" : "Informar auxílio de IA revisado"}
            disabled={busy}
            onPress={() => setAiDisclosed(!aiDisclosed)}
          />
          <Action
            label="Preparar assinatura"
            disabled={busy || Boolean(requiresCpf && cpf.replace(/\D/gu, "").length !== 11)}
            onPress={() => task.mutate("prepare")}
          />
        </>
      )}
      {attempt && !attempt.authorization && (
        <>
          <Message>
            O PDF de revisão contém dados clínicos. Escolha um destino protegido e confira todas as
            páginas.
          </Message>
          <Action
            label="Salvar e abrir PDF exato para revisão"
            disabled={busy}
            onPress={() => task.mutate("review")}
          />
          {provider === "externalPdf" && (
            <Message>
              Exporte o PDF para um assinador ICP-Brasil compatível (por exemplo, app VIDaaS, se
              preservar o PDF original). Não edite ou reimprima o arquivo. A compatibilidade do
              aplicativo externo deve ser confirmada antes de uso clínico.
            </Message>
          )}
          <Action
            label={
              provider === "externalPdf"
                ? "Conferi as páginas — importar PDF assinado"
                : "Conferi todas as páginas e autorizo a assinatura"
            }
            disabled={busy || !attempt.reviewedFile}
            onPress={() => task.mutate(provider === "externalPdf" ? "import" : "begin")}
          />
        </>
      )}
      {attempt?.authorization?.kind === "redirect" && (
        <>
          <Action
            label="Abrir autorização oficial"
            disabled={busy}
            onPress={() => {
              if (attempt.authorization?.kind === "redirect")
                void Linking.openURL(attempt.authorization.authorizationUrl).catch(() => undefined);
            }}
          />
          <Field
            label="Identificador de credencial"
            secureTextEntry
            value={credential}
            onChangeText={setCredential}
            autoCapitalize="none"
          />
          <Action
            label="Assinar e arquivar PDF"
            disabled={
              busy ||
              !/^(?:[A-Za-z0-9_-]{1,200}|[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{1,200})$/u.test(
                credential.trim(),
              )
            }
            onPress={() => task.mutate("finish")}
          />
        </>
      )}
      {attempt?.authorization?.kind === "qr" && (
        <>
          {(!poll.data || poll.data.status === "pending") && !poll.error && (
            <>
              <Qr payload={attempt.authorization.payload} />
              <Message>Escaneie com o aplicativo do certificado em outro dispositivo.</Message>
            </>
          )}
          {poll.data?.status === "authorized" && (
            <Action
              label="Assinar e arquivar PDF"
              disabled={busy}
              onPress={() => task.mutate("finish")}
            />
          )}
          {(poll.error || poll.data?.status === "denied") && (
            <Message error>Autorização recusada, expirada ou indisponível.</Message>
          )}
        </>
      )}
      {attempt && (
        <Action secondary label="Cancelar" disabled={busy} onPress={() => task.mutate("cancel")} />
      )}
      {result && (
        <>
          <Message>PDF assinado, verificado e arquivado.</Message>
          <Action label="Salvar PDF assinado" disabled={busy} onPress={() => task.mutate("save")} />
        </>
      )}
      {task.error && (
        <>
          <Message error>{task.error.message}</Message>
          <Action
            secondary
            label="Reiniciar"
            disabled={busy}
            onPress={() => {
              if (attempt) task.mutate("cancel");
              else task.reset();
            }}
          />
        </>
      )}
      {!attempt && !result && kind === "prescription" && externalProviders.length > 0 && (
        <AndroidExternalRxSection
          hub={hub}
          prescriptionId={id}
          patientId={patientId}
          revision={updatedAt}
          requiresCpf={!status.data?.bound}
          providers={externalProviders}
          onSigned={async (signed) => {
            setResult(signed);
            await client.invalidateQueries({ queryKey: ["chart", patientId] });
          }}
        />
      )}
    </Section>
  );
}

const externalRxStatusLabels: Record<ExternalPrescriptionStatus, string> = {
  draft: "Rascunho criado no provedor",
  pending: "Aguardando assinatura no provedor",
  signed: "Assinada no provedor",
  unavailable: "Indisponível no provedor",
};

function AndroidExternalRxSection({
  hub,
  prescriptionId,
  patientId,
  revision,
  requiresCpf,
  providers,
  onSigned,
}: {
  hub: Hub;
  prescriptionId: string;
  patientId: string;
  revision: string;
  requiresCpf: boolean;
  providers: (typeof ExternalPrescriptionProviderListOutput.Type)["providers"];
  onSigned: (result: { documentId: string; sha256: string }) => Promise<void>;
}) {
  const [selectedId, setSelectedId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [cpf, setCpf] = useState("");
  const [remoteStatus, setRemoteStatus] = useState<ExternalPrescriptionStatus | null>(null);
  const [notice, setNotice] = useState("");
  const active = providers.find((item) => item.providerId === selectedId) ?? providers[0];
  const prefix = active
    ? `/api/prescriptions/${encodeURIComponent(prescriptionId)}/external/${encodeURIComponent(active.providerId)}`
    : "";
  const baseBody = { confirmed: true as const, patientId, revision };
  const action = useMutation({
    mutationFn: async (op: "draft" | "status" | "fetch") => {
      if (op === "draft") {
        const res = await hub.request(prefix + "/draft", ExternalPrescriptionDraftOutput, {
          method: "POST",
          body: baseBody,
        });
        setRemoteStatus("draft");
        setNotice(`Rascunho enviado (${res.draftId}).`);
        return;
      }
      if (op === "status") {
        const res = await hub.request(prefix + "/status", ExternalPrescriptionStatusOutput, {
          method: "POST",
          body: baseBody,
        });
        setRemoteStatus(res.status);
        setNotice("");
        return;
      }
      const digits = cpf.replace(/\D/gu, "");
      const res = await hub.request(
        prefix + "/fetch-signed",
        ExternalPrescriptionFetchSignedOutput,
        {
          method: "POST",
          body: { ...baseBody, ...(digits.length === 11 ? { cpf: digits } : {}) },
        },
      );
      if (res.status === "pending") {
        setRemoteStatus("pending");
        setNotice("O provedor ainda não disponibilizou o PDF assinado.");
        return;
      }
      setRemoteStatus("signed");
      await onSigned({ documentId: res.documentId, sha256: res.sha256 });
    },
  });
  if (!active) return null;
  const digits = cpf.replace(/\D/gu, "");
  return (
    <Section subtle title="Provedor externo de receita">
      <Message muted>
        Cada envio exige confirmação explícita e registra auditoria antes da transmissão.
      </Message>
      {providers.length > 1 ? (
        <SelectField
          label="Provedor"
          value={active.providerId}
          options={providers.map((item) => [item.providerId, item.displayName] as const)}
          onChange={setSelectedId}
        />
      ) : (
        <Message>{`Provedor: ${active.displayName}`}</Message>
      )}
      {remoteStatus ? <Message>{externalRxStatusLabels[remoteStatus]}</Message> : null}
      {requiresCpf ? (
        <Field
          label="Seu CPF"
          value={cpf}
          onChangeText={setCpf}
          keyboardType="numeric"
          maxLength={14}
        />
      ) : null}
      <SwitchRow
        label={`Autorizo enviar esta revisão a ${active.displayName}`}
        value={confirmed}
        onValueChange={setConfirmed}
      />
      <ActionRow>
        <Action
          variant="secondary"
          size="sm"
          label="Enviar rascunho"
          disabled={!confirmed || action.isPending}
          onPress={() => action.mutate("draft")}
        />
        <Action
          variant="secondary"
          size="sm"
          label="Consultar status"
          disabled={!confirmed || action.isPending}
          onPress={() => action.mutate("status")}
        />
      </ActionRow>
      {active.supportsDigitalSignature ? (
        <Action
          label="Importar PDF assinado"
          disabled={!confirmed || action.isPending || (requiresCpf && digits.length !== 11)}
          onPress={() => action.mutate("fetch")}
        />
      ) : null}
      {notice ? <Message>{notice}</Message> : null}
      {action.error ? <Message error>{action.error.message}</Message> : null}
    </Section>
  );
}
