import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { requestJson, type RpcMethod, type RpcRequestInput } from "@medsuite/client-runtime/rpc";
import { TransportError } from "@medsuite/contracts/errors";
import {
  clinicalSigningStatus,
  clinicalSigningPrepared,
  clinicalSigningAuthorization,
  clinicalSigningCompleted,
  clinicalSigningCertificates,
  clinicalSigningHash,
  clinicalSigningProvider,
  type ClinicalSigningProvider,
  type SigningSourceKind,
} from "@medsuite/contracts/patient-document";
import { clientRuntime } from "../connection/runtime";
import { getActiveApiBaseUrl } from "../lib/api/client";
import { queryKeys } from "../lib/api";
import { Button, Field, LoadingNotice, Select } from "../components/ui/primitives";
import { signSerproHash } from "./serpro-local-signer";
import { fileToBase64 } from "./patient-detail/helpers";

async function request<S extends Schema.Decoder<unknown>>(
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
  | { stage: "prepared"; id: string; expiresAt: string }
  | { stage: "authorized"; id: string; expiresAt: string; url: string }
  | { stage: "complete"; documentId: string; sha256: string; detachedSignatureDocumentId?: string };
export function VidaasSigningPanel({
  kind,
  sourceId,
  updatedAt,
  patientId,
}: {
  kind: SigningSourceKind;
  sourceId: string;
  updatedAt: string;
  patientId: string;
}) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<State>({ stage: "new" });
  const [externalPdf, setExternalPdf] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const [credential, setCredential] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<ClinicalSigningProvider | null>(null);
  const [cpf, setCpf] = useState("");
  const [fingerprint, setFingerprint] = useState("");

  const status = useQuery({
    queryKey: [...queryKeys.patientDocuments(patientId), "vidaas-status", sourceId],
    queryFn: () => request(clinicalSigningStatus, "api/vidaas/status", "$get"),
    retry: false,
    staleTime: 0,
  });
  const provider =
    selectedProvider ??
    (status.data?.windows ? "windows" : status.data?.serpro ? "serpro" : "vidaas");
  const certificates = useQuery({
    queryKey: [...queryKeys.patientDocuments(patientId), "signing-certificates"],
    queryFn: () => request(clinicalSigningCertificates, "api/vidaas/certificates", "$get"),
    enabled: provider === "windows" && Boolean(status.data?.windows),
    retry: false,
  });
  const task = useMutation({
    mutationFn: async (
      action: "prepare" | "begin" | "finish" | "cancel" | "local",
    ): Promise<State> => {
      if (action === "prepare") {
        if (externalPdf && !file) throw new Error("Selecione o PDF externo.");
        if (file && file.size > 9 * 1024 * 1024)
          throw new Error("Selecione um PDF estático de até 9 MiB.");
        const result = await request(clinicalSigningPrepared, "api/vidaas/prepare", "$post", {
          json: {
            provider,
            ...(provider !== "vidaas" && !status.data?.bound
              ? { cpf: cpf.replace(/\D/gu, "") }
              : {}),
            kind,
            sourceId,
            expectedUpdatedAt: updatedAt,
            ...(externalPdf && file ? { pdfBase64: await fileToBase64(file) } : {}),
          },
        });
        return { stage: "prepared", id: result.attemptId, expiresAt: result.expiresAt };
      }
      if (state.stage === "new" || state.stage === "complete")
        throw new Error("Operação indisponível.");
      const path = "api/vidaas/attempts/:id";
      if (action === "cancel") {
        await request(Schema.Struct({ cancelled: Schema.Boolean }), path, "$delete", {
          param: { id: state.id },
        });
        return { stage: "new" };
      }
      if (action === "local" && state.stage === "prepared" && reviewed && provider !== "vidaas") {
        let input: RpcRequestInput;
        if (provider === "windows")
          input = {
            param: { id: state.id },
            json: { provider: "windows", reviewed: true, fingerprint },
          };
        else {
          const algorithm = /Linux/u.test(navigator.userAgent) ? "sha512" : "sha256";
          const hash = await request(clinicalSigningHash, path + "/serpro-hash", "$post", {
            param: { id: state.id },
            json: { reviewed: true, algorithm },
          });
          const cmsBase64 = await signSerproHash(hash.digest, algorithm);
          input = { param: { id: state.id }, json: { provider: "serpro", cmsBase64 } };
        }
        const result = await request(
          clinicalSigningCompleted,
          path + "/finish-local",
          "$post",
          input,
        );
        return { stage: "complete", ...result };
      }
      if (action === "begin" && state.stage === "prepared" && reviewed) {
        const result = await request(clinicalSigningAuthorization, path + "/begin", "$post", {
          param: { id: state.id },
          json: { reviewed: true },
        });
        return {
          stage: "authorized",
          id: state.id,
          expiresAt: state.expiresAt,
          url: result.authorizationUrl,
        };
      }
      if (action === "finish" && state.stage === "authorized") {
        const result = await request(clinicalSigningCompleted, path + "/finish", "$post", {
          param: { id: state.id },
          json: { credentialId: credential.trim() },
        });
        return { stage: "complete", ...result };
      }
      throw new Error("Operação indisponível.");
    },
    onSuccess: async (next) => {
      setState(next);
      setCredential("");
      setFile(null);
      setReviewed(false);
      if (next.stage === "complete")
        await queryClient.invalidateQueries({ queryKey: queryKeys.patientDocuments(patientId) });
    },
    onError: () => {
      setCredential("");
    },
  });
  if (!status.data?.available && !status.data?.windows && !status.data?.serpro) return null;
  return (
    <section className="no-print my-3 grid gap-3 rounded-lg border border-clinical-border p-3 text-sm text-clinical-text">
      <h3 className="font-semibold">Assinatura digital · ICP-Brasil</h3>
      {state.stage === "new" && (
        <>
          <p>
            O PDF é gerado a partir da versão aprovada do prontuário. Revise todas as páginas antes
            de autorizar. Apenas o resumo criptográfico é enviado ao provedor.
          </p>
          <Field label="Método de assinatura">
            <Select
              value={provider}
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
              {status.data?.serpro && (
                <option value="serpro">Assinador SERPRO — PDF + assinatura .p7s</option>
              )}
              {status.data?.available && <option value="vidaas">VIDaaS em nuvem — PDF</option>}
            </Select>
          </Field>
          {provider !== "vidaas" && !status.data?.bound && (
            <Field label="Seu CPF (primeira assinatura)">
              <input
                className="rounded border border-clinical-border p-2"
                inputMode="numeric"
                autoComplete="off"
                value={cpf}
                onChange={(e) => setCpf(e.target.value)}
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
                <Select value={fingerprint} onChange={(e) => setFingerprint(e.target.value)}>
                  <option value="">Selecione</option>
                  {certificates.data?.certificates.map((cert) => (
                    <option key={cert.fingerprint} value={cert.fingerprint}>
                      {cert.subject} · {new Date(cert.expiresAt).toLocaleDateString("pt-BR")}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button variant="secondary" onClick={() => void certificates.refetch()}>
                Atualizar certificados
              </Button>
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
          {externalPdf && (
            <Field label="PDF externo final">
              <input
                type="file"
                accept="application/pdf,.pdf"
                disabled={task.isPending}
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </Field>
          )}
          <Button
            disabled={
              (externalPdf && !file) ||
              task.isPending ||
              (provider === "windows" && !fingerprint) ||
              (provider !== "vidaas" &&
                !status.data?.bound &&
                cpf.replace(/\D/gu, "").length !== 11)
            }
            onClick={() => task.mutate("prepare")}
          >
            Preparar assinatura
          </Button>
        </>
      )}
      {state.stage === "prepared" && (
        <>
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
            </span>
          </label>
          <Button
            disabled={!reviewed || task.isPending}
            onClick={() => task.mutate(provider === "vidaas" ? "begin" : "local")}
          >
            {provider === "vidaas"
              ? "Solicitar autorização VIDaaS"
              : "Assinar com certificado local"}
          </Button>
        </>
      )}
      {state.stage === "authorized" && (
        <>
          <a className="underline" href={state.url} target="_blank" rel="noopener noreferrer">
            Abrir autorização oficial VIDaaS
          </a>
          <p>
            Autorize no VIDaaS e cole o identificador de credencial retornado pelo callback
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
            disabled={!/^[A-Za-z0-9_-]{1,200}$/u.test(credential.trim()) || task.isPending}
            onClick={() => task.mutate("finish")}
          >
            Assinar e arquivar PDF
          </Button>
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
          <a
            className="underline"
            href={getActiveApiBaseUrl() + "/api/patient-documents/" + state.documentId + "/file"}
          >
            Baixar PDF
          </a>
          {state.detachedSignatureDocumentId && (
            <a
              className="underline"
              href={
                getActiveApiBaseUrl() +
                "/api/patient-documents/" +
                state.detachedSignatureDocumentId +
                "/file"
              }
            >
              Baixar assinatura .p7s
            </a>
          )}
          <p className="break-all text-xs">SHA-256: {state.sha256}</p>
        </>
      )}
      {task.isPending && (
        <LoadingNotice kind="process" size={20} className="text-sm text-clinical-text">
          Processando assinatura…
        </LoadingNotice>
      )}
      {task.error && (
        <div role="alert">
          <p>{task.error.message}</p>
          <Button
            variant="secondary"
            disabled={task.isPending}
            onClick={() => {
              if (state.stage === "prepared" || state.stage === "authorized") {
                void request(
                  Schema.Struct({ cancelled: Schema.Boolean }),
                  "api/vidaas/attempts/:id",
                  "$delete",
                  { param: { id: state.id } },
                ).catch(() => undefined);
              }
              setState({ stage: "new" });
              setReviewed(false);
              setFile(null);
              task.reset();
            }}
          >
            Reiniciar
          </Button>
        </div>
      )}
    </section>
  );
}
