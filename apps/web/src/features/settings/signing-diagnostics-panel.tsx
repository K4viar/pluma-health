import { useQuery } from "@tanstack/react-query";
import {
  clinicalSigningStatus,
  clinicalSigningCertificates,
} from "@medsuite/contracts/patient-document";
import { requestSigning } from "../vidaas-signing-panel";
import { Button } from "../../components/ui/primitives";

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
  if (!status.data)
    return (
      <p>
        {status.isError
          ? "Não foi possível consultar os métodos de assinatura."
          : "Consultando métodos disponíveis…"}
      </p>
    );
  const providers = [
    {
      name: "VIDaaS",
      ready: status.data.available,
      detail: "Canal e configuração de autorização do operador.",
    },
    {
      name: "Bird ID",
      ready: status.data.birdid,
      detail: "Cadastro próprio da aplicação e callback HTTPS.",
    },
    {
      name: "SafeID",
      ready: status.data.safeid,
      detail: "Cadastro próprio da aplicação e callback HTTPS.",
    },
    {
      name: "A1 local",
      ready: status.data.a1,
      detail: "Selecione o arquivo .p12/.pfx ao assinar; requer OpenSSL no computador.",
    },
    {
      name: "A3 local",
      ready: status.data.pkcs11,
      detail: "Middleware PKCS#11, token e certificado configurados no host.",
    },
    {
      name: "Certificados do Windows",
      ready: status.data.windows,
      detail: "Certificados RSA instalados na conta do sistema.",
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
      <ul className="grid gap-2">
        {providers.map((provider) => (
          <li key={provider.name} className="rounded border border-clinical-border p-2">
            <div className="flex flex-wrap justify-between gap-1">
              <strong>{provider.name}</strong>
              <span>{provider.ready ? "Configurado / elegível" : "Indisponível"}</span>
            </div>
            <p className="text-clinical-muted">{provider.detail}</p>
          </li>
        ))}
      </ul>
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
