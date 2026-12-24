import { useMutation } from "@tanstack/react-query";
import type { DetachedSignatureArtifact } from "@pluma/contracts/patient-document";
import { Button } from "../components/ui/primitives";
import { clientRuntime } from "../connection/runtime";
import { getActiveApiBaseUrl } from "../lib/api/client";
import { useAbortableRequest } from "../lib/use-abortable-request";
import { useAccessScope } from "../lib/access-scope";

function sha256Hex(buffer: ArrayBuffer) {
  return crypto.subtle
    .digest("SHA-256", buffer)
    .then((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    );
}

type OriginalProps = {
  documentId: string;
  sha256: string;
  patientId?: string | undefined;
  sourceHead?: string | undefined;
  historical?: boolean | undefined;
  detachedSignatureDocumentId?: string | undefined;
  detachedSignature?: DetachedSignatureArtifact | undefined;
};
export function SignedPdfActions(props: OriginalProps) {
  const base = getActiveApiBaseUrl();
  const { epoch } = useAccessScope();
  // Remount on an artifact or access change, not only when the vault/session changes.
  const scope = JSON.stringify([
    base,
    epoch,
    props.patientId,
    props.sourceHead,
    props.documentId,
    props.sha256,
    props.historical,
    props.detachedSignatureDocumentId,
    props.detachedSignature,
  ]);
  return <OriginalActions key={scope} {...props} base={base} epoch={epoch} />;
}

function OriginalActions({
  documentId,
  sha256,
  detachedSignatureDocumentId,
  detachedSignature,
  historical,
  base,
  epoch,
}: OriginalProps & { base: string; epoch: number | null }) {
  const request = useAbortableRequest();
  const path = "/api/patient-documents/" + encodeURIComponent(documentId) + "/file?sha256=";
  const originalPath = path + encodeURIComponent(sha256);
  const pair =
    detachedSignatureDocumentId && detachedSignature?.id === detachedSignatureDocumentId
      ? detachedSignature
      : undefined;
  const signaturePath = pair
    ? path + encodeURIComponent(pair.sha256) + "&part=signature"
    : undefined;
  const historicalPair = Boolean(detachedSignatureDocumentId && !pair);
  const isCurrent = () =>
    epoch !== null && epoch === clientRuntime.http.accessEpoch() && base === getActiveApiBaseUrl();
  const share = useMutation({
    mutationFn: async () => {
      const signal = request.start();
      const read = async (
        url: string,
        hash: string,
        fileName: string,
        mime: string,
        size?: number,
      ) => {
        if (!isCurrent()) throw new Error("O acesso ao prontuário mudou.");
        const response = await clientRuntime.http.fetch(base + url, {
          credentials: "include",
          cache: "no-store",
          redirect: "error",
          signal,
        });
        if (!response.ok) throw new Error("Não foi possível abrir o arquivo original.");
        const media = response.headers.get("Content-Type");
        if (media !== mime && media !== "application/octet-stream")
          throw new Error("O formato do original não corresponde ao arquivo selecionado.");
        const bytes = await response.arrayBuffer();
        if ((size !== undefined && bytes.byteLength !== size) || (await sha256Hex(bytes)) !== hash)
          throw new Error("Não foi possível confirmar a integridade do arquivo original.");
        signal.throwIfAborted();
        if (!isCurrent()) throw new Error("O acesso ao prontuário mudou.");
        return new File([bytes], fileName, { type: mime });
      };
      if (historicalPair)
        throw new Error("O vínculo criptográfico do par histórico não está confirmado.");
      const pdf = await read(originalPath, sha256, "documento-assinado.pdf", "application/pdf");
      const files =
        pair && signaturePath
          ? [
              pdf,
              await read(
                signaturePath,
                pair.sha256,
                "documento-assinado.p7s",
                pair.mimeType,
                pair.sizeBytes,
              ),
            ]
          : [pdf];
      signal.throwIfAborted();
      if (!isCurrent()) throw new Error("O acesso ao prontuário mudou.");
      return { files, signal };
    },
    gcTime: 0,
  });
  const files = isCurrent() && !share.data?.signal.aborted ? share.data?.files : undefined;
  const canPrepareShare =
    !historicalPair &&
    !historical &&
    isCurrent() &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function" &&
    typeof crypto.subtle !== "undefined";
  if (!isCurrent()) return <p role="alert">O acesso ao prontuário mudou.</p>;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <a className="underline" href={base + originalPath}>
          {historical
            ? "Baixar PDF histórico"
            : detachedSignatureDocumentId
              ? "Baixar PDF (entregar junto com P7S)"
              : "Baixar PDF assinado"}
        </a>
        {signaturePath ? (
          <a className="underline" href={base + signaturePath}>
            Baixar assinatura P7S
          </a>
        ) : historicalPair ? (
          <a
            className="underline"
            href={
              base +
              "/api/patient-documents/" +
              encodeURIComponent(detachedSignatureDocumentId!) +
              "/file"
            }
          >
            Baixar P7S histórico
          </a>
        ) : (
          <a
            className="underline"
            href={base + originalPath + "&view=signed"}
            target="_blank"
            rel="noreferrer"
          >
            Imprimir cópia em papel (sem validade digital)
          </a>
        )}
        {canPrepareShare &&
          (files && navigator.canShare({ files }) ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                if (!isCurrent() || share.data?.signal.aborted) {
                  share.reset();
                  return;
                }
                void navigator
                  .share({ files })
                  .catch(() => undefined)
                  .finally(() => share.reset());
              }}
            >
              {pair ? "Compartilhar PDF + P7S" : "Compartilhar PDF assinado"}
            </Button>
          ) : (
            <Button
              type="button"
              variant="secondary"
              disabled={share.isPending || Boolean(files)}
              onClick={() => share.mutate()}
            >
              {share.isPending ? "Preparando…" : "Preparar para compartilhar"}
            </Button>
          ))}
      </div>
      {historical && (
        <p className="text-xs text-clinical-muted">
          Arquivo histórico. A equivalência com uma emissão revisada atual não está confirmada; não
          utilize como nova emissão.
        </p>
      )}
      <p className="text-xs text-clinical-muted">
        {historicalPair
          ? "Arquivo histórico: o vínculo criptográfico do PDF com o P7S não está confirmado. Não use como nova emissão."
          : pair
            ? "Assinatura destacada: entregue os dois arquivos originais juntos."
            : "Envie o PDF original para preservar a assinatura digital. A impressão não conserva a assinatura criptográfica."}
      </p>
      {share.error && <p role="alert">{share.error.message}</p>}
      {!historicalPair && (!canPrepareShare || (files && !navigator.canShare({ files }))) && (
        <p className="text-xs text-clinical-muted">
          {pair
            ? "Envie os dois arquivos baixados juntos, sem convertê-los."
            : "Para compartilhar, envie o PDF baixado sem convertê-lo ou reimprimi-lo."}
        </p>
      )}
    </div>
  );
}
