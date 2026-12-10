import { useMutation } from "@tanstack/react-query";
import { Button } from "../components/ui/primitives";
import { clientRuntime } from "../connection/runtime";
import { getActiveApiBaseUrl } from "../lib/api/client";

function sha256Hex(buffer: ArrayBuffer) {
  return crypto.subtle
    .digest("SHA-256", buffer)
    .then((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    );
}

export function SignedPdfActions({ documentId, sha256 }: { documentId: string; sha256: string }) {
  const base = getActiveApiBaseUrl();
  const path = "/api/patient-documents/" + encodeURIComponent(documentId) + "/file";
  const share = useMutation({
    mutationFn: async () => {
      const epoch = clientRuntime.http.accessEpoch();
      const isCurrent = () =>
        epoch !== null &&
        epoch === clientRuntime.http.accessEpoch() &&
        base === getActiveApiBaseUrl();
      if (!isCurrent()) throw new Error("O acesso ao prontuário mudou.");
      const response = await clientRuntime.http.fetch(base + path + "?view=signed", {
        credentials: "include",
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok || response.headers.get("Content-Type") !== "application/pdf")
        throw new Error("Não foi possível abrir o PDF assinado. Tente baixá-lo.");
      const bytes = await response.arrayBuffer();
      if ((await sha256Hex(bytes)) !== sha256 || !isCurrent())
        throw new Error("Não foi possível confirmar a integridade ou o acesso ao PDF.");
      return {
        file: new File([bytes], "documento-assinado.pdf", {
          type: "application/pdf",
        }),
        epoch,
      };
    },
    gcTime: 0,
  });
  const file =
    share.data?.epoch === clientRuntime.http.accessEpoch() ? share.data?.file : undefined;
  const canPrepareShare =
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function" &&
    typeof crypto.subtle !== "undefined";
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <a className="underline" href={base + path}>
          Baixar PDF
        </a>
        <a
          className="underline"
          href={base + path + "?view=signed"}
          target="_blank"
          rel="noreferrer"
        >
          Imprimir cópia em papel (sem validade digital)
        </a>
        {canPrepareShare &&
          (file && navigator.canShare({ files: [file] }) ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                if (
                  share.data?.epoch !== clientRuntime.http.accessEpoch() ||
                  base !== getActiveApiBaseUrl()
                ) {
                  share.reset();
                  return;
                }
                void navigator
                  .share({ files: [file] })
                  .catch(() => undefined)
                  .finally(() => share.reset());
              }}
            >
              Compartilhar PDF assinado
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              disabled={share.isPending || Boolean(file)}
              onClick={() => share.mutate()}
            >
              {share.isPending ? "Preparando…" : "Preparar para compartilhar"}
            </Button>
          ))}
      </div>
      <p className="text-xs text-clinical-muted">
        Envie o PDF original para preservar a assinatura digital. A impressão não conserva a
        assinatura criptográfica.
      </p>
      {share.error && <p role="alert">{share.error.message}</p>}
      {(!canPrepareShare || (file && !navigator.canShare({ files: [file] }))) && (
        <p className="text-xs text-clinical-muted">
          Para compartilhar, envie o PDF baixado sem convertê-lo ou reimprimi-lo.
        </p>
      )}
    </div>
  );
}
