import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  clinicalSigningStatus,
  clinicalSigningCertificates,
  clinicalSigningSmokeOutput,
  localSigningResponseTimeoutSeconds,
} from "@pluma/contracts/patient-document";
import { requestSigning } from "../vidaas-signing-panel";
import { fileToBase64 } from "../patient-detail/helpers";
import { Button, Field, FileInput, Input, Select } from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";

export function SigningDiagnosticsPanel() {
  const status = useQuery({
    queryKey: ["signing-diagnostics"],
    queryFn: () => requestSigning(clinicalSigningStatus, "api/vidaas/status", "$get"),
    retry: false,
    staleTime: 0,
  });
  const certs = useQuery({
    queryKey: ["signing-diagnostics-certificates"],
    queryFn: () =>
      requestSigning(clinicalSigningCertificates, "api/vidaas/certificates", "$post", { json: {} }),
    enabled: status.data?.windows === true && status.data?.bound === true,
    retry: false,
  });
  const [method, setMethod] = useState<"windows" | "a1" | "pkcs11" | "">("");
  const [cpf, setCpf] = useState("");
  const [fingerprint, setFingerprint] = useState("");
  const [password, setPassword] = useState("");
  const [pfx, setPfx] = useState<File | null>(null);
  const selected =
    method ||
    (status.data?.windows
      ? "windows"
      : status.data?.a1
        ? "a1"
        : status.data?.pkcs11
          ? "pkcs11"
          : "");
  const testCerts = useQuery({
    queryKey: ["signing-smoke-certificates", status.data?.bound ? "bound" : cpf],
    queryFn: () =>
      requestSigning(clinicalSigningCertificates, "api/vidaas/certificates", "$post", {
        json: status.data?.bound ? {} : { cpf },
      }),
    enabled:
      selected === "windows" &&
      Boolean(status.data?.windows) &&
      (status.data?.bound === true || /^\d{11}$/u.test(cpf)),
    retry: false,
  });
  const smoke = useMutation({
    mutationFn: async () => {
      const payload =
        selected === "windows"
          ? { provider: selected, reviewed: true, fingerprint }
          : selected === "a1" && pfx
            ? {
                provider: selected,
                reviewed: true,
                password,
                pkcs12Base64: await fileToBase64(pfx),
              }
            : { provider: selected, reviewed: true, password };
      const result = await requestSigning(
        clinicalSigningSmokeOutput,
        "api/vidaas/smoke-local",
        "$post",
        {
          json: { ...(status.data?.bound ? {} : { cpf }), method: payload },
          timeoutMs: localSigningResponseTimeoutSeconds * 1000,
        },
      );
      const bytes = Uint8Array.from(atob(result.pdfBase64), (c) => c.charCodeAt(0));
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      if (
        Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
          "",
        ) !== result.sha256
      )
        throw new Error("Integridade do PDF inválida.");
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "pluma-teste-assinatura.pdf";
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    onSettled: () => {
      setPassword("");
      setPfx(null);
    },
    gcTime: 0,
  });
  if (!status.data)
    return status.isError ? (
      <ErrorNotice
        error={status.error}
        message="Não foi possível consultar os métodos de assinatura."
        onRetry={() => void status.refetch()}
      />
    ) : (
      <RowsSkeleton label="Consultando métodos de assinatura disponíveis" rows={3} />
    );
  const providers = [
    {
      name: "VIDaaS (nuvem opcional)",
      ready: status.data.available,
      detail: "Canal e configuração de autorização do operador.",
    },
    {
      name: "Bird ID (nuvem opcional)",
      ready: status.data.birdid,
      detail: "Cadastro próprio da aplicação e callback HTTPS.",
    },
    {
      name: "SafeID (nuvem opcional)",
      ready: status.data.safeid,
      detail: "Cadastro próprio da aplicação e callback HTTPS.",
    },
    {
      name: "A1 local",
      ready: status.data.a1,
      detail: "Selecione o arquivo .p12/.pfx ao assinar; usa o Windows nativo ou OpenSSL no host.",
    },
    {
      name: "A3 local",
      ready: status.data.pkcs11,
      detail: "Middleware PKCS#11, token e certificado configurados no host.",
    },
    {
      name: "VIDaaS do CFM / Certificados do Windows",
      ready: status.data.windows,
      detail:
        "Pareie o VIDaaS Connect gratuito ou utilize outro certificado RSA instalado na conta do sistema.",
    },
    {
      name: "Assinar fora e reimportar",
      ready: status.data.externalPdf,
      detail: "Use um assinador compatível. O arquivo será verificado antes de arquivar.",
    },
    {
      name: "SERPRO",
      ready: status.data.serpro,
      detail: "Assinador local; disponibilidade real depende do middleware.",
    },
  ];
  return (
    <div className="grid gap-2" data-testid="signing-diagnostics">
      <ol className="list-decimal space-y-1 pl-5">
        <li>Preencha seu CRM no perfil e obtenha um certificado em seu nome.</li>
        <li>
          Windows: instale o certificado pelo fornecedor. A1: selecione seu arquivo .p12/.pfx ao
          assinar. A3: instale o middleware e conecte o token.
        </li>
        <li>
          Na primeira assinatura, informe seu CPF, confira o PDF e autorize. Não envie senhas ou
          PINs ao suporte.
        </li>
      </ol>
      <p>
        {status.data.bound
          ? "Identidade do certificado vinculada ao cadastro."
          : "Identidade ainda não vinculada; a primeira assinatura verificada cria o vínculo."}
      </p>
      <p className="text-clinical-muted">
        O certificado confirma o CPF do titular. O CRM informado no perfil não é validado pelo CFM
        neste aplicativo.
      </p>
      {providers.every((provider) => !provider.ready) && (
        <p className="text-clinical-warning-ink">
          Nenhum método de assinatura está disponível neste host ainda. Veja os métodos abaixo e o
          que falta configurar em cada um.
        </p>
      )}
      <ul className="grid gap-2">
        {providers
          .filter((provider) => provider.ready)
          .map((provider) => (
            <li key={provider.name} className="rounded border border-clinical-border p-2">
              <div className="flex flex-wrap justify-between gap-1">
                <strong>{provider.name}</strong>
                <span>
                  {provider.ready
                    ? "Disponível / elegível"
                    : provider.name.includes("opcional")
                      ? "Opcional — não configurado"
                      : "Não disponível neste host"}
                </span>
              </div>
              <p className="text-clinical-muted">{provider.detail}</p>
            </li>
          ))}
      </ul>
      {providers.some((provider) => !provider.ready) && (
        <details className="grid gap-2">
          <summary className="min-h-10 cursor-pointer py-2 font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary">
            Outros métodos não disponíveis ou opcionais (
            {providers.filter((provider) => !provider.ready).length})
          </summary>
          <ul className="mt-2 grid gap-2">
            {providers
              .filter((provider) => !provider.ready)
              .map((provider) => (
                <li key={provider.name} className="rounded border border-clinical-border p-2">
                  <div className="flex flex-wrap justify-between gap-1">
                    <strong>{provider.name}</strong>
                    <span>
                      {provider.name.includes("opcional")
                        ? "Opcional — não configurado"
                        : "Não disponível neste host"}
                    </span>
                  </div>
                  <p className="text-clinical-muted">{provider.detail}</p>
                </li>
              ))}
          </ul>
        </details>
      )}
      {certs.data && (
        <div>
          <p className="font-medium">Certificados Windows detectados</p>
          {certs.data.certificates.length === 0 ? (
            <p>Nenhum certificado elegível detectado.</p>
          ) : (
            <ul>
              {certs.data.certificates.map((cert) => (
                <li className="break-words py-1" key={cert.fingerprint}>
                  {cert.subject} · Vence em {new Date(cert.expiresAt).toLocaleDateString("pt-BR")}{" "}
                  {Date.parse(cert.expiresAt) - certs.dataUpdatedAt <= 30 * 86400000
                    ? "(renove em breve)"
                    : ""}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {certs.isError && <p>Não foi possível enumerar o repositório de certificados do Windows.</p>}
      <p>
        Configuração não significa certificado válido. A cadeia, identidade, validade e revogação
        são verificadas a cada assinatura.
      </p>
      {selected && (
        <fieldset className="grid gap-2 rounded border border-clinical-border p-3">
          <legend className="font-semibold">Testar assinatura (documento fictício)</legend>
          <p>
            Sem dados de pacientes. Autorize a assinatura de teste e valide o PDF baixado em
            validar.iti.gov.br.
          </p>
          <Field label="Método">
            <Select
              value={selected}
              disabled={smoke.isPending}
              onChange={(e) => {
                const value = e.target.value;
                if (value === "windows" || value === "a1" || value === "pkcs11") setMethod(value);
                setPassword("");
                setFingerprint("");
                setPfx(null);
              }}
            >
              {status.data.windows && <option value="windows">VIDaaS Connect / Windows</option>}
              {status.data.a1 && <option value="a1">A1 (.pfx / .p12)</option>}
              {status.data.pkcs11 && <option value="pkcs11">A3 (PKCS#11)</option>}
            </Select>
          </Field>
          {!status.data.bound && (
            <Field label="CPF do titular">
              <Input
                inputMode="numeric"
                maxLength={11}
                placeholder="Somente números"
                value={cpf}
                disabled={smoke.isPending}
                onChange={(e) => {
                  setCpf(e.target.value.replace(/\D/gu, ""));
                  setFingerprint("");
                }}
              />
            </Field>
          )}
          {selected === "windows" ? (
            <div className="grid gap-1">
              <Field label="Certificado">
                <Select
                  value={fingerprint}
                  disabled={smoke.isPending}
                  onChange={(e) => setFingerprint(e.target.value)}
                >
                  <option value="">Selecione</option>
                  {testCerts.data?.certificates.map((cert) => (
                    <option key={cert.fingerprint} value={cert.fingerprint}>
                      {cert.subject}
                    </option>
                  ))}
                </Select>
              </Field>
              <ErrorNotice
                error={testCerts.error}
                message="Não foi possível consultar os certificados deste computador."
                onRetry={() => void testCerts.refetch()}
              />
            </div>
          ) : (
            <>
              {selected === "a1" && (
                <Field label="Certificado">
                  <FileInput
                    accept=".pfx,.p12"
                    disabled={smoke.isPending}
                    fileName={pfx?.name ?? null}
                    onChange={(e) => setPfx(e.target.files?.[0] ?? null)}
                  />
                </Field>
              )}
              <Field label="Senha / PIN">
                <Input
                  type="password"
                  autoComplete="off"
                  value={password}
                  disabled={smoke.isPending}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
            </>
          )}
          <Button
            type="button"
            disabled={
              smoke.isPending ||
              (!status.data.bound && cpf.length !== 11) ||
              (selected === "windows"
                ? !fingerprint
                : !password || (selected === "a1" && (!pfx || pfx.size > 1048576)))
            }
            onClick={() => smoke.mutate()}
          >
            {smoke.isPending ? "Aguardando assinatura…" : "Autorizar teste e baixar PDF"}
          </Button>
          {smoke.isSuccess && (
            <output>
              PDF de teste assinado e verificado localmente. Confira também no VALIDAR.
            </output>
          )}
          <ErrorNotice
            error={smoke.error}
            message="Não foi possível concluir a operação de assinatura."
          />
        </fieldset>
      )}
      <Button
        variant="secondary"
        disabled={status.isFetching || certs.isFetching}
        onClick={() => {
          void status.refetch();
          if (status.data.windows && status.data.bound) void certs.refetch();
        }}
      >
        Atualizar diagnóstico
      </Button>
    </div>
  );
}
