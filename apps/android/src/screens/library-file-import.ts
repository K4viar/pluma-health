import { ocrReportText } from "@pluma/client-runtime/lab-review";
import { useState } from "react";
import type { Hub } from "../hub";
import { chooseKnowledgeFile } from "../patient-files";
import { useFileRead } from "../use-file-read";

type Chosen = NonNullable<Awaited<ReturnType<typeof chooseKnowledgeFile>>>;
type TextFile = { fileName: string; mimeType: string; contentText: string };

export function useLibraryFileImport(hub: Hub, loaded: (file: TextFile) => void) {
  const request = useFileRead();
  const [busy, setBusy] = useState<"picker" | "ocr">();
  const [scan, setScan] = useState<Extract<Chosen, { contentBase64: string }>>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function read(recognize = false) {
    const signal = request.start();
    setBusy(recognize ? "ocr" : "picker");
    setMessage("");
    setError("");
    if (!recognize) setScan(undefined);
    const work = async () => {
      if (recognize && scan) {
        const report = await hub.clinical.extractOcr(
          {
            mediaType: scan.mimeType,
            contentBase64: scan.contentBase64,
          },
          signal,
        );
        if (signal.aborted) return;
        loaded({
          fileName: scan.fileName,
          mimeType: scan.mimeType,
          contentText: ocrReportText(report),
        });
        setScan(undefined);
        return;
      }
      const file = await chooseKnowledgeFile(hub);
      if (signal.aborted) return;
      if (!file) setMessage("Seleção cancelada. O texto atual foi mantido.");
      else if ("contentBase64" in file) {
        setScan(file);
        setMessage("O PDF não contém texto selecionável. Use o OCR local para extrair o texto.");
      } else loaded(file);
    };
    return work()
      .catch((cause: unknown) => {
        if (!signal.aborted)
          setError(cause instanceof Error ? cause.message : "Não foi possível ler o arquivo.");
      })
      .finally(() => {
        if (!signal.aborted) setBusy(undefined);
      });
  }
  return {
    busy,
    scan,
    message,
    error,
    read,
    cancel: () => {
      request.cancel();
      setBusy(undefined);
      setMessage("Leitura cancelada. O texto atual foi mantido.");
    },
  };
}
