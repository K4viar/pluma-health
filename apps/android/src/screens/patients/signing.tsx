import { useEffect, useRef, useState } from "react";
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
  ExternalPrescriptionProviderListOutput,
  ExternalPrescriptionStatusOutput,
  type ExternalPrescriptionStatus,
} from "@pluma/contracts/rx/provider";
import { encodeQrMatrix } from "@pluma/shared/qr-svg";
import {
  choosePatientFile,
  saveSigningPreview,
  saveArchivedSignedPdf,
  cancelPatientFiles,
} from "../../patient-files";
import { Action, ActionRow, Field, Message, Section, SelectField, SwitchRow } from "../../ui";
import type { Hub } from "../../hub";

const base = "/api/vidaas";
type Attempt = {
  id: string;
  previewSha256: string;
  reviewedFile: boolean;
  authorization?: ClinicalSigningAuthorization;
};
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
type SigningProps = {
  hub: Hub;
  kind: SigningSourceKind;
  id: string;
  updatedAt: string;
  patientId: string;
  sourceHead?: string | undefined;
};
export function ClinicalSigning(props: SigningProps) {
  const epoch = props.hub.http.accessEpoch();
  if (!props.sourceHead || epoch === null)
    return <Message muted>Revise a versão atual antes de assinar.</Message>;
  return (
    <ClinicalSigningAttempt
      key={JSON.stringify([epoch, props.patientId, props.kind, props.id, props.sourceHead])}
      {...props}
      sourceHead={props.sourceHead}
    />
  );
}
const cancelSigningAttempt = (hub: Hub, attemptId: string) =>
  hub.request(base + "/attempts/" + attemptId, Schema.Struct({ cancelled: Schema.Boolean }), {
    method: "DELETE",
  });
function ClinicalSigningAttempt({
  hub,
  kind,
  id,
  updatedAt,
  patientId,
  sourceHead,
}: SigningProps & { sourceHead: string }) {
  const client = useQueryClient();
  const [cpf, setCpf] = useState("");
  const [aiDisclosed, setAiDisclosed] = useState(false);
  const [credential, setCredential] = useState("");
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [result, setResult] = useState<typeof clinicalSigningCompleted.Type | null>(null);
  const [confirmBinding, setConfirmBinding] = useState(false);
  const attemptRef = useRef<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelPatientFiles();
      const pending = attemptRef.current;
      attemptRef.current = null;
      if (pending) void cancelSigningAttempt(hub, pending).catch(() => undefined);
    };
  }, [hub]);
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
    mutationFn: async (action: "prepare" | "review" | "begin" | "finish" | "save" | "import") => {
      if (action === "prepare") {
        const data = await hub.request(base + "/prepare", clinicalSigningPrepared, {
          method: "POST",
          body: {
            provider,
            kind,
            sourceId: id,
            expectedUpdatedAt: updatedAt,
            expectedSourceHead: sourceHead,
            patientId,
            ...(!status.data?.bound && confirmBinding ? { confirmIdentityBinding: true } : {}),
            ...(kind === "consultation" && aiDisclosed ? { aiAssistanceDisclosed: true } : {}),
            ...(requiresCpf ? { cpf: cpf.replace(/\D/gu, "") } : {}),
          },
        });
        if (!mounted.current || data.sourceHead !== sourceHead) {
          void cancelSigningAttempt(hub, data.attemptId).catch(() => undefined);
          throw new Error("A revisão selecionada mudou.");
        }
        attemptRef.current = data.attemptId;
        setChosen(provider);
        setAttempt({ id: data.attemptId, reviewedFile: false, previewSha256: data.previewSha256 });
        return;
      }
      if (action === "save" && result) {
        await saveArchivedSignedPdf(hub, patientId, result.documentId, result.sha256, true);
        return;
      }
      if (!attempt) throw new Error("Operação indisponível.");
      const activeAttempt = () => {
        if (!mounted.current || attemptRef.current !== attempt.id)
          throw new Error("A autorização foi cancelada ou o documento mudou.");
      };
      activeAttempt();
      if (action === "review") {
        const epoch = hub.http.accessEpoch();
        const data = await hub.request(path + "/preview-json", clinicalSigningPreview);
        activeAttempt();
        const saved = await saveSigningPreview(hub, data, attempt.previewSha256, epoch);
        activeAttempt();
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
          body: {
            reviewed: true,
            previewSha256: attempt.previewSha256,
            pdfBase64: file.contentBase64,
          },
        });
        activeAttempt();
        if (signed.sourceHead !== sourceHead) throw new Error("O PDF pertence a outra revisão.");
        attemptRef.current = null;
        setResult(signed);
        setAttempt(null);
        await client.invalidateQueries();
        return;
      }
      if (action === "begin" && attempt.reviewedFile && provider !== "externalPdf") {
        const authorization = await hub.request(path + "/begin", clinicalSigningAuthorization, {
          method: "POST",
          body: {
            reviewed: true,
            previewSha256: attempt.previewSha256,
          },
        });
        activeAttempt();
        setAttempt({ ...attempt, authorization });
        return;
      }
      if (action === "finish" && attempt.authorization) {
        const signed = await hub.request(path + "/finish", clinicalSigningCompleted, {
          method: "POST",
          body:
            attempt.authorization.kind !== "redirect" ? {} : { credentialId: credential.trim() },
        });
        activeAttempt();
        if (signed.sourceHead !== sourceHead) throw new Error("O PDF pertence a outra revisão.");
        attemptRef.current = null;
        setResult(signed);
        setAttempt(null);
        await client.invalidateQueries();
        return;
      }
      throw new Error("Operação indisponível.");
    },
    onSettled: () => {
      if (!mounted.current) return;
      setCredential("");
      void status.refetch();
      void client.invalidateQueries({ queryKey: ["chart", patientId, "documents"] });
    },
  });
  const cancel = useMutation({
    mutationFn: async () => {
      const pendingId = attemptRef.current;
      if (!pendingId) return;
      cancelPatientFiles();
      try {
        await cancelSigningAttempt(hub, pendingId);
      } catch (error) {
        if (!(error instanceof TransportError && error.status === 404)) throw error;
      }
      if (attemptRef.current === pendingId) attemptRef.current = null;
    },
    onSuccess: () => {
      if (!mounted.current) return;
      setAttempt(null);
      setCredential("");
      void client.invalidateQueries({ queryKey: ["chart", patientId, "documents"] });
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
  const busy = task.isPending || cancel.isPending;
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
          {kind === "consultation" && (
            <Action
              secondary
              label={
                aiDisclosed ? "Auxílio de IA revisado: sim" : "Informar auxílio de IA revisado"
              }
              disabled={busy}
              onPress={() => setAiDisclosed(!aiDisclosed)}
            />
          )}
          {!status.data?.bound && (
            <SwitchRow
              label="Conferi titular, CPF e CRM e autorizo vincular o certificado ao meu perfil."
              value={confirmBinding}
              onValueChange={setConfirmBinding}
              disabled={busy}
            />
          )}
          <Action
            label={task.isPending ? "Preparando assinatura…" : "Preparar assinatura"}
            loading={task.isPending}
            disabled={
              busy ||
              (!status.data?.bound && !confirmBinding) ||
              Boolean(requiresCpf && cpf.replace(/\D/gu, "").length !== 11)
            }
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
            label={
              task.isPending ? "Salvando PDF de revisão…" : "Salvar e abrir PDF exato para revisão"
            }
            loading={task.isPending}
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
            loading={task.isPending}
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
            label={task.isPending ? "Assinando e arquivando…" : "Assinar e arquivar PDF"}
            loading={task.isPending}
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
              label={task.isPending ? "Assinando e arquivando…" : "Assinar e arquivar PDF"}
              loading={task.isPending}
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
        <Action
          secondary
          label={cancel.isPending ? "Cancelando…" : "Cancelar"}
          loading={cancel.isPending}
          disabled={cancel.isPending}
          onPress={() => cancel.mutate()}
        />
      )}
      {result && (
        <>
          <Message>PDF assinado, verificado e arquivado.</Message>
          <Action
            label={task.isPending ? "Salvando PDF assinado…" : "Salvar PDF assinado"}
            loading={task.isPending}
            disabled={busy}
            onPress={() => task.mutate("save")}
          />
        </>
      )}
      {cancel.error && <Message error>{cancel.error.message}</Message>}
      {task.error && (
        <>
          <Message error>{task.error.message}</Message>
          <Action
            secondary
            label="Reiniciar"
            disabled={busy}
            onPress={() => {
              if (attempt) cancel.mutate();
              else task.reset();
            }}
          />
        </>
      )}
      {!attempt && !result && kind === "prescription" && externalProviders.length > 0 && (
        <AndroidExternalRxSection
          key={sourceHead}
          expectedSourceHead={sourceHead}
          hub={hub}
          prescriptionId={id}
          patientId={patientId}
          revision={updatedAt}
          providers={externalProviders}
        />
      )}
    </Section>
  );
}

const externalRxStatusLabels: Record<ExternalPrescriptionStatus, string> = {
  draft: "Rascunho criado no provedor",
  pending: "Aguardando assinatura no provedor",
  signed: "Provedor informa assinatura (não validada no Pluma)",
  unavailable: "Indisponível no provedor",
};

function AndroidExternalRxSection({
  hub,
  prescriptionId,
  patientId,
  revision,
  expectedSourceHead,
  providers,
}: {
  hub: Hub;
  prescriptionId: string;
  patientId: string;
  revision: string;
  expectedSourceHead: string;
  providers: (typeof ExternalPrescriptionProviderListOutput.Type)["providers"];
}) {
  const [selectedId, setSelectedId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [remoteStatus, setRemoteStatus] = useState<ExternalPrescriptionStatus | null>(null);
  const [notice, setNotice] = useState("");
  const active = providers.find((item) => item.providerId === selectedId) ?? providers[0];
  const prefix = active
    ? `/api/prescriptions/${encodeURIComponent(prescriptionId)}/external/${encodeURIComponent(active.providerId)}`
    : "";
  const baseBody = { confirmed: true as const, patientId, revision, expectedSourceHead };
  const action = useMutation({
    mutationFn: async (op: "draft" | "status") => {
      setConfirmed(false);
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
    },
  });
  if (!active) return null;
  return (
    <Section subtle title="Provedor externo de receita">
      <Message muted>
        Cada envio exige confirmação explícita e registra auditoria antes da transmissão. A
        importação automática de PDFs externos não confirma equivalência com a revisão e está
        indisponível.
      </Message>
      {providers.length > 1 ? (
        <SelectField
          label="Provedor"
          value={active.providerId}
          options={providers.map((item) => [item.providerId, item.displayName] as const)}
          onChange={(next) => {
            setSelectedId(next);
            setConfirmed(false);
            setRemoteStatus(null);
            setNotice("");
          }}
        />
      ) : (
        <Message>{`Provedor: ${active.displayName}`}</Message>
      )}
      {remoteStatus ? <Message>{externalRxStatusLabels[remoteStatus]}</Message> : null}
      <SwitchRow
        label={`Autorizo enviar esta revisão a ${active.displayName}`}
        value={confirmed}
        onValueChange={setConfirmed}
      />
      <ActionRow>
        <Action
          variant="secondary"
          size="sm"
          label={
            action.isPending && action.variables === "draft"
              ? "Enviando rascunho…"
              : "Enviar rascunho"
          }
          loading={action.isPending && action.variables === "draft"}
          disabled={!confirmed || action.isPending}
          onPress={() => action.mutate("draft")}
        />
        <Action
          variant="secondary"
          size="sm"
          label={
            action.isPending && action.variables !== "draft"
              ? "Consultando status…"
              : "Consultar status"
          }
          loading={action.isPending && action.variables !== "draft"}
          disabled={!confirmed || action.isPending}
          onPress={() => action.mutate("status")}
        />
      </ActionRow>
      {notice ? <Message>{notice}</Message> : null}
      {action.error ? <Message error>{action.error.message}</Message> : null}
    </Section>
  );
}
