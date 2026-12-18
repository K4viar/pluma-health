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
import { listPatientDocuments, queryKeys } from "../lib/api";
import { activeSignedDocument } from "@pluma/client-runtime/operations";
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
  | { stage: "prepared"; id: string; expiresAt: string; generated: boolean }
  | {
      stage: "authorized";
      id: string;
      expiresAt: string;
      authorization: ClinicalSigningAuthorization;
    }
  | { stage: "complete"; documentId: string; sha256: string; detachedSignatureDocumentId?: string };
export function VidaasSigningPanel({
  kind,
  sourceId,
  updatedAt,
  patientId,
  letterheadId,
}: {
  kind: SigningSourceKind;
  sourceId: string;
  updatedAt: string;
  patientId: string;
  letterheadId?: string | undefined;
}) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<State>({ stage: "new" });
  const [externalPdf, setExternalPdf] = useState(false);
  const [aiDisclosed, setAiDisclosed] = useState(false);
  const [profile, setProfile] = useState<"pbad-pades" | "pades-etsi">("pbad-pades");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [file, setFile] = useState<File | null>(null);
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
    updatedAt,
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
      action: "prepare" | "begin" | "finish" | "cancel" | "local" | "import",
    ): Promise<State> => {
      if (action === "prepare") {
        if (externalPdf && !file) throw new Error("Selecione o PDF externo.");
        if (file && file.size > 9 * 1024 * 1024)
          throw new Error("Selecione um PDF estático de até 9 MiB.");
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
              ...(provider !== "serpro" && provider !== "externalPdf"
                ? { padesProfile: profile }
                : {}),
              ...(!externalPdf && aiDisclosed ? { aiAssistanceDisclosed: true } : {}),
              ...(letterheadId ? { letterheadId } : {}),
              ...(provider !== "externalPdf" && externalPdf && file
                ? { pdfBase64: await fileToBase64(file) }
                : {}),
            },
          },
        );
        setSelectedProvider(provider);
        if (provider === "windows") setFingerprint(selectedFingerprint);
        return {
          stage: "prepared",
          id: result.attemptId,
          expiresAt: result.expiresAt,
          generated: !externalPdf || provider === "externalPdf",
        };
      }
      if (state.stage === "new" || state.stage === "complete")
        throw new Error("Operação indisponível.");
      const path = "api/vidaas/attempts/:id";
      if (action === "cancel") {
        try {
          await requestSigning(Schema.Struct({ cancelled: Schema.Boolean }), path, "$delete", {
            param: { id: state.id },
          });
        } catch (error) {
          if (!(error instanceof TransportError && error.status === 404)) throw error;
        }
        return { stage: "new" };
      }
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
            json: { reviewed: true, pdfBase64: await fileToBase64(importFile) },
          },
        );
        return { stage: "complete", ...result };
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
            json: { provider: "windows", reviewed: true, fingerprint },
            timeoutMs: localSigningResponseTimeoutSeconds * 1000,
          };
        else if (provider === "a1") {
          if (!a1File || a1File.size > 1024 * 1024 || !a1File.size)
            throw new Error("Selecione um certificado .p12 ou .pfx de até 1 MiB.");
          input = {
            param: { id: state.id },
            json: { provider, reviewed: true, password, pkcs12Base64: await fileToBase64(a1File) },
          };
        } else if (provider === "pkcs11")
          input = { param: { id: state.id }, json: { provider, reviewed: true, password } };
        else {
          const algorithm = /Linux/u.test(navigator.userAgent) ? "sha512" : "sha256";
          const hash = await requestSigning(clinicalSigningHash, path + "/serpro-hash", "$post", {
            param: { id: state.id },
            json: { reviewed: true, algorithm },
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
        return { stage: "complete", ...result };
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
            },
          },
        );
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
        return { stage: "complete", ...result };
      }
      throw new Error("Operação indisponível.");
    },
    onSuccess: async (next) => {
      setState(next);
      await status.refetch();
      setCredential("");
      setPassword("");
      setA1File(null);
      setFile(null);
      setReviewed(false);
      setImportFile(null);
      if (next.stage === "complete")
        await queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) });
    },
    onError: () => {
      setCredential("");
      setPassword("");
      setA1File(null);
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
    if (!qrApproved || task.isPending || automaticAttempt.current === qrAttempt) return;
    automaticAttempt.current = qrAttempt;
    mutateSigning("finish");
  }, [qrAttempt, qrApproved, task.isPending, mutateSigning]);

  if (state.stage === "new" && archived?.signedPdf)
    return (
      <section className="no-print my-3 grid gap-2 text-sm">
        <h3 className="font-semibold">Documento assinado</h3>
        <SignedPdfActions
          documentId={archived.id}
          sha256={archived.signedPdf.sha256}
          detachedSignatureDocumentId={archived.signedPdf.detachedSignatureDocumentId}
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
              disabled={task.isPending}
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
          {provider !== "externalPdf" && kind !== "consultation" && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={externalPdf}
                disabled={task.isPending}
                onChange={(e) => {
                  setExternalPdf(e.target.checked);
                  setFile(null);
                }}
              />
              <span>Usar PDF externo (confira a equivalência com a versão aprovada).</span>
            </label>
          )}
          {provider !== "externalPdf" && externalPdf && (
            <Field label="PDF externo final">
              <FileInput
                accept="application/pdf,.pdf"
                disabled={task.isPending}
                fileName={file?.name ?? null}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </Field>
          )}
          {provider !== "serpro" && provider !== "externalPdf" && (
            <Field label="Perfil PAdES">
              <Select
                value={profile}
                onChange={(e) =>
                  setProfile(e.target.value === "pades-etsi" ? "pades-etsi" : "pbad-pades")
                }
                disabled={task.isPending}
              >
                <option value="pbad-pades">PBAD-PAdES (padrão)</option>
                <option value="pades-etsi">
                  ETSI CAdES detached (compatibilidade em validação)
                </option>
              </Select>
            </Field>
          )}
          {!externalPdf && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={aiDisclosed}
                disabled={task.isPending}
                onChange={(e) => setAiDisclosed(e.target.checked)}
              />
              <span>Houve auxílio de IA na redação; revisei e aprovo o conteúdo clínico.</span>
            </label>
          )}
          <Button
            disabled={
              (provider !== "externalPdf" && externalPdf && !file) ||
              task.isPending ||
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
          {state.generated && (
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
          )}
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
                disabled={task.isPending}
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
                disabled={task.isPending}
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
                  disabled={task.isPending}
                  fileName={importFile?.name ?? null}
                  onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
                />
              </Field>
              <Button
                disabled={!reviewed || !importFile || task.isPending}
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
                task.isPending ||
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
              ) || task.isPending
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
                disabled={task.isPending}
                onClick={() => task.mutate("cancel")}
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
          <Button
            variant="secondary"
            disabled={task.isPending}
            onClick={() => task.mutate("cancel")}
          >
            Cancelar
          </Button>
        </>
      )}
      {state.stage === "complete" && (
        <>
          <p>
            {state.detachedSignatureDocumentId
              ? "PDF e assinatura destacada verificados e arquivados. Entregue os dois arquivos juntos."
              : "PDF assinado, verificado e arquivado com a evidência de validação."}
          </p>
          <SignedPdfActions
            documentId={state.documentId}
            sha256={state.sha256}
            detachedSignatureDocumentId={state.detachedSignatureDocumentId}
          />
          <p className="break-all text-xs">SHA-256: {state.sha256}</p>
        </>
      )}
      {task.isPending && (
        <LoadingNotice kind="process" size={20} className="text-sm text-clinical-text">
          {state.stage === "prepared" && provider === "windows"
            ? "Aguardando o certificado do Windows. Se o VIDaaS pedir, confirme no celular."
            : "Processando assinatura…"}
        </LoadingNotice>
      )}
      {task.error && (
        <div role="alert">
          <p>{task.error.message}</p>
          <Button
            variant="secondary"
            disabled={task.isPending}
            onClick={() => {
              if (state.stage === "prepared" || state.stage === "authorized") task.mutate("cancel");
              else task.reset();
            }}
          >
            Reiniciar
          </Button>
        </div>
      )}
      {state.stage === "new" && kind === "prescription" && hasExternalRxProvider ? (
        <ExternalPrescriptionProviderPanel
          prescriptionId={sourceId}
          patientId={patientId}
          revision={updatedAt}
          requiresCpf={!status.data?.bound}
          onSigned={(signed) => setState({ stage: "complete", ...signed })}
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
