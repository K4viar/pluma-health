import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { requestJson, type RpcMethod, type RpcRequestInput } from "@pluma/client-runtime/rpc";
import { TransportError } from "@pluma/contracts/errors";
import {
  clinicalSigningStatus,
  clinicalSigningPrepared,
  clinicalSigningAuthorization,
  clinicalSigningPoll,
  type ClinicalSigningAuthorization,
  clinicalSigningCompleted,
  localSigningResponseTimeoutSeconds,
  clinicalSigningCertificates,
  clinicalSigningHash,
  clinicalSigningProvider,
  type ClinicalSigningProvider,
  type SigningSourceKind,
} from "@pluma/contracts/patient-document";
import { clientRuntime } from "../connection/runtime";
import { getActiveApiBaseUrl } from "../lib/api/client";
import { useAccessScope } from "../lib/access-scope";
import { listPatientDocuments, queryKeys } from "../lib/api";
import { activeSignedDocument } from "@pluma/client-runtime/operations";
import { CheckmarkDraw } from "@pluma/ui";
import { Button, Field, FileInput, LoadingNotice, Select } from "../components/ui/primitives";
import { signSerproHash } from "./serpro-local-signer";
import { encodeQrMatrix, qrMatrixToSvgPath } from "../lib/qr-svg";
import { fileToBase64 } from "./patient-detail/helpers";
import { SignedPdfActions } from "./signed-pdf-actions";
import {
  ExternalPrescriptionProviderPanel,
  useExternalPrescriptionProviders,
} from "./external-rx-provider-panel";

export async function requestSigning<S extends Schema.Decoder<unknown>>(
  schema: S,
  path: string,
  method: RpcMethod,
  input?: RpcRequestInput,
): Promise<S["Type"]> {
  const base = getActiveApiBaseUrl(),
    epoch = clientRuntime.http.accessEpoch();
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
type State =
  | { stage: "new" }
  | { stage: "prepared"; id: string; expiresAt: string; previewSha256: string }
  | {
      stage: "authorized";
      id: string;
      expiresAt: string;
      authorization: ClinicalSigningAuthorization;
    }
  | ({ stage: "complete"; attemptId: string } & typeof clinicalSigningCompleted.Type);
type SigningProps = {
  kind: SigningSourceKind;
  sourceId: string;
  updatedAt: string;
  patientId: string;
  sourceHead?: string | undefined;
};
export function VidaasSigningPanel(props: SigningProps) {
  const { epoch, blocked } = useAccessScope();
  if (!props.sourceHead || blocked || clientRuntime.http.accessEpoch() !== epoch)
    return <p className="text-sm">Revise a versão atual do documento antes de assinar.</p>;
  return (
    <SigningPanel
      key={JSON.stringify([
        epoch,
        getActiveApiBaseUrl(),
        props.patientId,
        props.kind,
        props.sourceId,
        props.sourceHead,
      ])}
      {...props}
      sourceHead={props.sourceHead}
    />
  );
}
const cancelAttempt = (id: string) =>
  requestSigning(
    Schema.Struct({ cancelled: Schema.Boolean }),
    "api/vidaas/attempts/:id",
    "$delete",
    { param: { id } },
  );
function SigningPanel({
  kind,
  sourceId,
  updatedAt,
  patientId,
  sourceHead,
}: SigningProps & { sourceHead: string }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<State>({ stage: "new" });
  const [confirmBinding, setConfirmBinding] = useState(false);
  const attemptRef = useRef<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const pending = attemptRef.current;
      attemptRef.current = null;
      if (pending) void cancelAttempt(pending).catch(() => undefined);
    };
  }, []);
  const [aiDisclosed, setAiDisclosed] = useState(false);
  const [profile, setProfile] = useState<"pbad-pades" | "pades-etsi">("pbad-pades");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [credential, setCredential] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<ClinicalSigningProvider | null>(null);
  const [cpf, setCpf] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [password, setPassword] = useState("");
  const [a1File, setA1File] = useState<File | null>(null);

  const archives = useQuery({
    queryKey: queryKeys.patientDocuments(patientId),
    queryFn: () => listPatientDocuments(patientId),
    refetchOnMount: "always",
  });
  const archived = activeSignedDocument(
    archives.data?.patientDocuments ?? [],
    patientId,
    kind,
    sourceId,
    sourceHead,
  );
  const status = useQuery({
    queryKey: [...queryKeys.patientDocuments(patientId), "vidaas-status", sourceId],
    queryFn: () => requestSigning(clinicalSigningStatus, "api/vidaas/status", "$get"),
    retry: false,
    staleTime: 0,
  });
  const externalRxProviders = useExternalPrescriptionProviders(kind === "prescription");
  const hasExternalRxProvider = (externalRxProviders.data?.providers.length ?? 0) > 0;
  const provider =
    selectedProvider ??
    (status.data?.windows
      ? "windows"
      : status.data?.a1
        ? "a1"
        : status.data?.pkcs11
          ? "pkcs11"
          : status.data?.externalPdf
            ? "externalPdf"
            : status.data?.available
              ? "vidaas"
              : status.data?.birdid
                ? "birdid"
                : status.data?.safeid
                  ? "safeid"
                  : status.data?.serpro && kind !== "consultation"
                    ? "serpro"
                    : "externalPdf");
  const remote = provider === "vidaas" || provider === "birdid" || provider === "safeid";
  const requiresCpf =
    provider === "vidaas"
      ? status.data?.vidaasRequiresCpf
      : provider === "birdid"
        ? status.data?.birdidRequiresCpf
        : provider === "safeid"
          ? status.data?.safeidRequiresCpf
          : !status.data?.bound;
  const certificateCpf = cpf.replace(/\D/gu, "");
  const certificates = useQuery({
    queryKey: [
      ...queryKeys.patientDocuments(patientId),
      "signing-certificates",
      status.data?.bound ? "bound" : certificateCpf,
    ],
    queryFn: () =>
      requestSigning(clinicalSigningCertificates, "api/vidaas/certificates", "$post", {
        json: requiresCpf ? { cpf: certificateCpf } : {},
      }),
    enabled:
      provider === "windows" &&
      Boolean(status.data?.windows) &&
      (!requiresCpf || certificateCpf.length === 11),
    retry: false,
    gcTime: 0,
  });
  const installed = certificates.data?.certificates ?? [];
  const selectedFingerprint = installed.some((cert) => cert.fingerprint === fingerprint)
    ? fingerprint
    : installed.length === 1
      ? installed[0]!.fingerprint
      : "";
  const qrAttempt =
    state.stage === "authorized" && state.authorization.kind === "qr" ? state.id : null;
  const authorizationPoll = useQuery({
    queryKey: [...queryKeys.patientDocuments(patientId), "signing-authorization", qrAttempt],
    queryFn: () =>
      requestSigning(clinicalSigningPoll, "api/vidaas/attempts/:id/poll", "$post", {
        param: { id: qrAttempt! },
        json: {},
      }),
    enabled: qrAttempt !== null,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      query.state.status === "error" || (query.state.data && query.state.data.status !== "pending")
        ? false
        : 2500,
  });
  const task = useMutation({
    mutationFn: async (
      action: "prepare" | "begin" | "finish" | "local" | "import",
    ): Promise<State> => {
      if (action === "prepare") {
        const result = await requestSigning(
          clinicalSigningPrepared,
          "api/vidaas/prepare",
          "$post",
          {
            json: {
              provider,
              ...(requiresCpf ? { cpf: cpf.replace(/\D/gu, "") } : {}),
              kind,
              sourceId,
              expectedUpdatedAt: updatedAt,
              expectedSourceHead: sourceHead,
              patientId,
              ...(!status.data?.bound && confirmBinding ? { confirmIdentityBinding: true } : {}),
              ...(provider !== "serpro" && provider !== "externalPdf"
                ? { padesProfile: profile }
                : {}),
              ...(kind === "consultation" && aiDisclosed ? { aiAssistanceDisclosed: true } : {}),
            },
          },
        );
        if (!mounted.current || result.sourceHead !== sourceHead) {
          void cancelAttempt(result.attemptId).catch(() => undefined);
          throw new Error("A versão revisada mudou.");
        }
        attemptRef.current = result.attemptId;
        setSelectedProvider(provider);
        if (provider === "windows") setFingerprint(selectedFingerprint);
        return {
          stage: "prepared",
          id: result.attemptId,
          expiresAt: result.expiresAt,
          previewSha256: result.previewSha256,
        };
      }
      if (state.stage === "new" || state.stage === "complete")
        throw new Error("Operação indisponível.");
      const path = "api/vidaas/attempts/:id";
      const activeAttempt = () => {
        if (!mounted.current || attemptRef.current !== state.id)
          throw new Error("A autorização foi cancelada ou o documento mudou.");
      };
      activeAttempt();
      if (
        action === "import" &&
        provider === "externalPdf" &&
        state.stage === "prepared" &&
        reviewed
      ) {
        if (!importFile || !importFile.size || importFile.size > 10 * 1024 * 1024)
          throw new Error("Selecione um PDF assinado de até 10 MiB.");
        const result = await requestSigning(
          clinicalSigningCompleted,
          path + "/import-signed",
          "$post",
          {
            param: { id: state.id },
            json: {
              reviewed: true,
              previewSha256: state.previewSha256,
              pdfBase64: await fileToBase64(importFile),
            },
          },
        );
        activeAttempt();
        if (result.sourceHead !== sourceHead)
          throw new Error("O arquivo pertence a outra revisão.");
        return { stage: "complete", attemptId: state.id, ...result };
      }
      if (
        action === "local" &&
        state.stage === "prepared" &&
        reviewed &&
        !remote &&
        provider !== "externalPdf"
      ) {
        let input: RpcRequestInput;
        if (provider === "windows")
          input = {
            param: { id: state.id },
            json: {
              provider: "windows",
              reviewed: true,
              previewSha256: state.previewSha256,
              fingerprint,
            },
            timeoutMs: localSigningResponseTimeoutSeconds * 1000,
          };
        else if (provider === "a1") {
          if (!a1File || a1File.size > 1024 * 1024 || !a1File.size)
            throw new Error("Selecione um certificado .p12 ou .pfx de até 1 MiB.");
          input = {
            param: { id: state.id },
            json: {
              provider,
              reviewed: true,
              previewSha256: state.previewSha256,
              password,
              pkcs12Base64: await fileToBase64(a1File),
            },
          };
        } else if (provider === "pkcs11")
          input = {
            param: { id: state.id },
            json: { provider, reviewed: true, previewSha256: state.previewSha256, password },
          };
        else {
          const algorithm = "sha256";
          const hash = await requestSigning(clinicalSigningHash, path + "/serpro-hash", "$post", {
            param: { id: state.id },
            json: { reviewed: true, previewSha256: state.previewSha256, algorithm },
          });
          const cmsBase64 = await signSerproHash(hash.digest, algorithm);
          input = { param: { id: state.id }, json: { provider: "serpro", cmsBase64 } };
        }
        const result = await requestSigning(
          clinicalSigningCompleted,
          path + "/finish-local",
          "$post",
          input,
        );
        activeAttempt();
        if (result.sourceHead !== sourceHead)
          throw new Error("O arquivo pertence a outra revisão.");
        return { stage: "complete", attemptId: state.id, ...result };
      }
      if (action === "begin" && state.stage === "prepared" && reviewed) {
        const result = await requestSigning(
          clinicalSigningAuthorization,
          path + "/begin",
          "$post",
          {
            param: { id: state.id },
            json: {
              reviewed: true,
              previewSha256: state.previewSha256,
            },
          },
        );
        activeAttempt();
        return {
          stage: "authorized",
          id: state.id,
          expiresAt: state.expiresAt,
          authorization: result,
        };
      }
      if (action === "finish" && state.stage === "authorized") {
        const result = await requestSigning(clinicalSigningCompleted, path + "/finish", "$post", {
          param: { id: state.id },
          json: state.authorization.kind !== "redirect" ? {} : { credentialId: credential.trim() },
        });
        activeAttempt();
        if (result.sourceHead !== sourceHead)
          throw new Error("O arquivo pertence a outra revisão.");
        return { stage: "complete", attemptId: state.id, ...result };
      }
      throw new Error("Operação indisponível.");
    },
    onSuccess: async (next) => {
      if (!mounted.current) return;
      if (next.stage === "complete" && attemptRef.current !== next.attemptId) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) });
        return;
      }
      if (next.stage === "authorized" && attemptRef.current !== next.id) return;
      if (next.stage === "complete" || next.stage === "new") attemptRef.current = null;
      setState(next);
      await status.refetch();
      setCredential("");
      setPassword("");
      setA1File(null);
      setReviewed(false);
      setImportFile(null);
      if (next.stage === "complete")
        await queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) });
    },
    onError: () => {
      if (!mounted.current) return;
      void queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) });
      setCredential("");
      setPassword("");
      setA1File(null);
    },
  });
  const cancel = useMutation({
    mutationFn: async () => {
      const id = attemptRef.current;
      if (!id) return;
      try {
        await cancelAttempt(id);
      } catch (error) {
        if (!(error instanceof TransportError && error.status === 404)) throw error;
      }
      if (attemptRef.current === id) attemptRef.current = null;
    },
    onSuccess: async () => {
      if (!mounted.current) return;
      setState({ stage: "new" });
      setCredential("");
      setPassword("");
      setA1File(null);
      setImportFile(null);
      setReviewed(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) });
      await status.refetch();
    },
  });
  const automaticAttempt = useRef<string | null>(null);
  const mutateSigning = task.mutate;
  const qrApproved = authorizationPoll.data?.status === "authorized";
  useEffect(() => {
    if (!qrAttempt) {
      automaticAttempt.current = null;
      return;
    }
    if (!qrApproved || task.isPending || cancel.isPending || automaticAttempt.current === qrAttempt)
      return;
    automaticAttempt.current = qrAttempt;
    mutateSigning("finish");
  }, [qrAttempt, qrApproved, task.isPending, cancel.isPending, mutateSigning]);

  if (archived?.signedPdf && archives.isSuccess && !archives.isFetching)
    return (
      <section className="no-print my-3 grid gap-2 text-sm">
        <h3 className="font-semibold">Documento assinado</h3>
        <SignedPdfActions
          documentId={archived.id}
          sha256={archived.signedPdf.sha256}
          patientId={archived.patientId}
          sourceHead={archived.signedPdf.sourceHead}
          detachedSignatureDocumentId={archived.signedPdf.detachedSignatureDocumentId}
          detachedSignature={archived.signedPdf.detachedSignature}
        />
      </section>
    );
  if (state.stage === "new" && (!archives.isSuccess || archives.isFetching))
    return (
      <p className="text-sm">
        {archives.isError
          ? "Não foi possível consultar os PDFs assinados."
          : "Conferindo PDFs assinados…"}
      </p>
    );
  const busy = task.isPending || cancel.isPending;
  const hasStandardProvider = Boolean(
    status.data?.available ||
    status.data?.birdid ||
    status.data?.safeid ||
    status.data?.windows ||
    (status.data?.serpro && kind !== "consultation") ||
    status.data?.a1 ||
    status.data?.pkcs11 ||
    status.data?.externalPdf,
  );
  if (!hasStandardProvider && !hasExternalRxProvider)
    return kind === "consultation" && status.isSuccess ? (
      <p className="text-sm text-clinical-muted">
        Nenhum método PAdES disponível neste dispositivo. No Windows, utilize o VIDaaS Connect ou um
        certificado local; não é necessário contratar uma API.
      </p>
    ) : null;
  return (
    <section className="no-print my-3 grid gap-3 rounded-lg border border-clinical-border p-3 text-sm text-clinical-text">
      <h3 className="font-semibold">Assinatura digital · ICP-Brasil</h3>
      {state.stage === "new" && hasStandardProvider && (
        <>
          <p>
            Revise o PDF, autorize no seu certificado e baixe o arquivo assinado. O conteúdo clínico
            não é enviado ao provedor pelo Pluma.
          </p>
          <Field label="Método de assinatura">
            <Select
              value={provider}
              disabled={busy}
              onChange={(e) =>
                setSelectedProvider(
                  Schema.decodeUnknownSync(clinicalSigningProvider)(e.target.value),
                )
              }
            >
              {status.data?.windows && (
                <option value="windows">
                  Certificado do Windows (VIDaaS Connect, A1/A3) — PDF
                </option>
              )}
              {status.data?.a1 && <option value="a1">Certificado A1 local (PKCS#12) — PDF</option>}
              {status.data?.pkcs11 && (
                <option value="pkcs11">Token A3 local (PKCS#11) — PDF</option>
              )}
              {status.data?.serpro && kind !== "consultation" && (
                <option value="serpro">Assinador SERPRO — PDF + assinatura .p7s</option>
              )}
              {status.data?.externalPdf && (
                <option value="externalPdf">
                  Assinar fora e reimportar PDF (assinador compatível)
                </option>
              )}
              {status.data?.available && <option value="vidaas">VIDaaS em nuvem — PDF</option>}
              {status.data?.birdid && <option value="birdid">Bird ID em nuvem — PDF</option>}
              {status.data?.safeid && <option value="safeid">SafeID em nuvem — PDF</option>}
            </Select>
          </Field>
          {requiresCpf && (
            <Field label="Seu CPF (primeira assinatura)">
              <input
                className="rounded border border-clinical-border p-2"
                inputMode="numeric"
                autoComplete="off"
                value={cpf}
                onChange={(e) => {
                  setCpf(e.target.value);
                  setFingerprint("");
                }}
                maxLength={14}
              />
              <p className="text-xs text-clinical-muted">
                Será vinculado ao cadastro apenas após verificar o certificado. O CRM informado no
                perfil não é validado pelo CFM automaticamente.
              </p>
            </Field>
          )}
          {provider === "windows" && (
            <>
              <Field label="Certificado instalado">
                <Select
                  value={selectedFingerprint}
                  onChange={(e) => setFingerprint(e.target.value)}
                >
                  <option value="">Selecione</option>
                  {certificates.data?.certificates.map((cert) => (
                    <option key={cert.fingerprint} value={cert.fingerprint}>
                      {cert.subject} · {new Date(cert.expiresAt).toLocaleDateString("pt-BR")}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                disabled={certificates.isFetching || (requiresCpf && certificateCpf.length !== 11)}
                onClick={() => void certificates.refetch()}
              >
                Atualizar certificados
              </Button>
              <p className="text-xs text-clinical-muted">
                Usa o certificado gratuito do CFM? Abra o VIDaaS Connect e escaneie o QR que ele
                mostrar. Ao voltar, atualize a lista. Você não precisa de uma chave de API.
              </p>
              {certificates.isFetching && <output>Buscando certificados no Windows…</output>}
              {certificates.isError && (
                <p role="alert">Não foi possível consultar o Windows. Tente atualizar a lista.</p>
              )}
              {certificates.isSuccess && !certificates.isFetching && !installed.length && (
                <output>Nenhum certificado válido encontrado para este CPF.</output>
              )}
              <a
                href="https://validcertificadora.com.br/pages/certificado-em-nuvem"
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                Instalar VIDaaS Connect
              </a>
            </>
          )}
          {provider === "serpro" && (
            <p>
              Abra o Assinador SERPRO. O aplicativo recebe apenas o hash; guarde o PDF e o arquivo
              .p7s juntos. O PDF isolado não contém a assinatura.
            </p>
          )}
          {provider !== "serpro" && provider !== "externalPdf" && (
            <Field label="Perfil PAdES">
              <Select
                value={profile}
                onChange={(e) =>
                  setProfile(e.target.value === "pades-etsi" ? "pades-etsi" : "pbad-pades")
                }
                disabled={busy}
              >
                <option value="pbad-pades">PBAD-PAdES (padrão)</option>
                <option value="pades-etsi">
                  ETSI CAdES detached (compatibilidade em validação)
                </option>
              </Select>
            </Field>
          )}
          {kind === "consultation" && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={aiDisclosed}
                disabled={busy}
                onChange={(e) => setAiDisclosed(e.target.checked)}
              />
              <span>Houve auxílio de IA na redação; revisei e aprovo o conteúdo clínico.</span>
            </label>
          )}
          {!status.data?.bound && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={confirmBinding}
                disabled={busy}
                onChange={(event) => setConfirmBinding(event.target.checked)}
              />
              <span>
                Conferi titular, CPF e CRM. Autorizo vincular o certificado verificado ao meu
                perfil.
              </span>
            </label>
          )}
          <Button
            disabled={
              (!status.data?.bound && !confirmBinding) ||
              cancel.isPending ||
              busy ||
              (provider === "windows" && !selectedFingerprint) ||
              (requiresCpf && cpf.replace(/\D/gu, "").length !== 11)
            }
            onClick={() => task.mutate("prepare")}
          >
            Preparar assinatura
          </Button>
        </>
      )}
      {state.stage === "prepared" && (
        <>
          {
            <a
              className="underline"
              href={
                getActiveApiBaseUrl() + "/api/vidaas/attempts/" + state.id + "/preview?view=inline"
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              Abrir PDF exato para revisão (nova aba)
            </a>
          }
          <a
            className="underline"
            href={getActiveApiBaseUrl() + "/api/vidaas/attempts/" + state.id + "/preview"}
            download
          >
            Baixar PDF exato para revisão
          </a>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={(e) => setReviewed(e.target.checked)}
            />
            <span>
              Conferi todas as páginas, o paciente, os dados clínicos e a versão; autorizo a
              assinatura deste arquivo.
              {remote &&
                " Se o provedor mostrar um QR, a autorização no celular conclui a assinatura e salva o PDF."}
            </span>
          </label>
          {provider === "windows" && (
            <p>
              Se o VIDaaS Connect pedir autorização, confirme no celular. O Pluma verifica e salva o
              PDF automaticamente. Não feche esta tela durante a assinatura.
            </p>
          )}
          {provider === "a1" && (
            <Field label="Arquivo do certificado A1 (.p12 ou .pfx)">
              <FileInput
                accept=".p12,.pfx,application/x-pkcs12"
                disabled={busy}
                fileName={a1File?.name ?? null}
                onChange={(e) => setA1File(e.target.files?.[0] ?? null)}
              />
              <p className="text-xs text-clinical-muted">
                O arquivo e a senha são usados apenas para esta assinatura no computador local.
              </p>
            </Field>
          )}
          {(provider === "a1" || provider === "pkcs11") && (
            <Field label={provider === "a1" ? "Senha do certificado A1" : "PIN do token A3"}>
              <input
                type="password"
                autoComplete="off"
                maxLength={256}
                className="rounded border border-clinical-border p-2"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
              />
            </Field>
          )}
          {provider === "externalPdf" && (
            <>
              <p>
                Assine o PDF baixado sem editar, imprimir em PDF ou converter. O resultado só será
                aceito se o original for preservado e a assinatura ICP-Brasil puder ser verificada.
                Não envie prontuários a um serviço externo sem autorização adequada.
              </p>
              <Field label="Importar PDF assinado">
                <FileInput
                  accept="application/pdf,.pdf"
                  disabled={busy}
                  fileName={importFile?.name ?? null}
                  onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
                />
              </Field>
              <Button
                disabled={!reviewed || !importFile || busy}
                onClick={() => task.mutate("import")}
              >
                Verificar e arquivar PDF
              </Button>
            </>
          )}
          {provider !== "externalPdf" && (
            <Button
              disabled={
                !reviewed ||
                busy ||
                ((provider === "a1" || provider === "pkcs11") && !password) ||
                (provider === "a1" && (!a1File || !a1File.size || a1File.size > 1024 * 1024))
              }
              onClick={() => task.mutate(remote ? "begin" : "local")}
            >
              {remote
                ? provider === "vidaas"
                  ? "Solicitar autorização VIDaaS"
                  : provider === "safeid"
                    ? "Solicitar autorização SafeID"
                    : "Solicitar autorização Bird ID"
                : provider === "windows"
                  ? "Assinar e salvar com certificado do Windows"
                  : "Assinar com certificado local"}
            </Button>
          )}
        </>
      )}
      {state.stage === "authorized" && state.authorization.kind === "redirect" && (
        <>
          <a
            className="underline"
            href={state.authorization.authorizationUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Abrir autorização oficial do certificado
          </a>
          <p>
            Autorize no provedor e cole o identificador de credencial retornado pelo callback
            cadastrado. Não informe senha ou PIN.
          </p>
          <Field label="Identificador de credencial">
            <input
              className="rounded border border-clinical-border p-2"
              type="password"
              autoComplete="off"
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
            />
          </Field>
          <Button
            disabled={
              !/^(?:[A-Za-z0-9_-]{1,200}|[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{1,200})$/u.test(
                credential.trim(),
              ) || busy
            }
            onClick={() => task.mutate("finish")}
          >
            Assinar e arquivar PDF
          </Button>
        </>
      )}
      {state.stage === "authorized" && state.authorization.kind === "qr" && (
        <>
          {!authorizationPoll.error &&
            (!authorizationPoll.data || authorizationPoll.data.status === "pending") && (
              <>
                <SigningQr payload={state.authorization.payload} />
                <output>Aguardando autorização no aplicativo do certificado.</output>
              </>
            )}
          {qrApproved && !task.error && (
            <output>Autorização recebida. Verificando e arquivando o PDF revisado.</output>
          )}
          {(authorizationPoll.error || authorizationPoll.data?.status === "denied") && (
            <>
              <p role="alert">Autorização recusada, expirada ou indisponível.</p>
              <Button
                variant="secondary"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate()}
              >
                Reiniciar
              </Button>
            </>
          )}
        </>
      )}
      {(state.stage === "prepared" || state.stage === "authorized") && (
        <>
          <p className="text-xs text-clinical-muted">
            Expira às {new Date(state.expiresAt).toLocaleTimeString("pt-BR")}.
          </p>
          <Button variant="secondary" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            Cancelar
          </Button>
        </>
      )}
      {state.stage === "complete" && (
        <>
          <p className="flex items-center gap-2">
            <CheckmarkDraw size={22} />
            <span>
              {state.detachedSignatureDocumentId
                ? "PDF e assinatura destacada verificados e arquivados. Entregue os dois arquivos juntos."
                : "PDF assinado, verificado e arquivado com a evidência de validação."}
            </span>
          </p>
          <SignedPdfActions
            documentId={state.documentId}
            sha256={state.sha256}
            detachedSignatureDocumentId={state.detachedSignatureDocumentId}
            detachedSignature={state.detachedSignature}
            patientId={patientId}
            sourceHead={state.sourceHead}
          />
          <p className="break-all text-xs">SHA-256: {state.sha256}</p>
        </>
      )}
      {busy && (
        <LoadingNotice kind="process" size={20} className="text-sm text-clinical-text">
          {state.stage === "prepared" && provider === "windows"
            ? "Aguardando o certificado do Windows. Se o VIDaaS pedir, confirme no celular."
            : "Processando assinatura…"}
        </LoadingNotice>
      )}
      {cancel.error && <p role="alert">{cancel.error.message}</p>}
      {task.error && (
        <div role="alert">
          <p>{task.error.message}</p>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (state.stage === "prepared" || state.stage === "authorized") cancel.mutate();
              else task.reset();
            }}
          >
            Reiniciar
          </Button>
        </div>
      )}
      {state.stage === "new" && kind === "prescription" && hasExternalRxProvider && sourceHead ? (
        <ExternalPrescriptionProviderPanel
          key={sourceHead}
          expectedSourceHead={sourceHead}
          prescriptionId={sourceId}
          patientId={patientId}
          revision={updatedAt}
        />
      ) : null}
    </section>
  );
}

function SigningQr({ payload }: { payload: string }) {
  const qr = qrMatrixToSvgPath(encodeQrMatrix(payload));
  return (
    <div className="grid justify-items-center gap-2 rounded-lg border border-clinical-border p-3">
      <div className="max-w-full rounded-lg bg-white p-2 text-black">
        {/* eslint-disable jsx-a11y/prefer-tag-over-role -- Inline QR geometry needs an accessible image label. */}
        <svg
          role="img"
          aria-label="QR Code de autorização do certificado"
          viewBox={`0 0 ${qr.size} ${qr.size}`}
          shapeRendering="crispEdges"
          className="size-48 max-w-full"
        >
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.path} fill="#000" />
        </svg>
      </div>
      <p className="text-center">Escaneie com o aplicativo do seu certificado digital.</p>
    </div>
  );
}
