import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { Printer, Share2 } from "lucide-react";
import { Button } from "../../components/ui/primitives";
import { listPatientDocuments } from "../../lib/api";
import { getDocumentOutput } from "../../lib/api/documents";
import { getActiveApiBaseUrl } from "../../lib/api/client";
import { clientRuntime } from "../../connection/runtime";
import { useAbortableRequest } from "../../lib/use-abortable-request";
import { hasSourceArchive, matchesPaperOutput } from "@pluma/client-runtime/document-handover";
import type { Patient } from "../patient-detail/types";
import {
  ShareSignedDocumentsContent,
  type ShareableSignedDocument,
} from "./patient-document-share";

type PaperOutput = Exclude<Awaited<ReturnType<typeof getDocumentOutput>>, { status: "blocked" }>;

async function checkedPaperOutputs(
  selectedPapers: readonly ShareableSignedDocument[],
  patientId: string,
  signal: AbortSignal,
) {
  const epoch = clientRuntime.http.accessEpoch();
  const base = getActiveApiBaseUrl();
  const results = await Promise.all(
    selectedPapers.map(async (doc) => {
      const output = await getDocumentOutput({
        kind: doc.kind,
        sourceId: doc.id,
        patientId: doc.patientId,
        expectedSourceHead: doc.sourceHead,
      });
      if (output.status !== "paper" || !matchesPaperOutput(doc, output))
        throw new Error(
          "Uma emissão mudou ou não pode ser impressa. Revise o documento novamente.",
        );
      return output;
    }),
  );
  // Read after all model checks: an exact signed original takes precedence over regeneration.
  const { patientDocuments } = await listPatientDocuments(patientId);
  signal.throwIfAborted();
  if (epoch !== clientRuntime.http.accessEpoch() || base !== getActiveApiBaseUrl())
    throw new Error("O acesso ao prontuário mudou.");
  if (
    selectedPapers.some(
      (doc) => doc.patientId !== patientId || hasSourceArchive(doc, patientDocuments),
    )
  )
    throw new Error(
      "Há um arquivo já assinado ou a revisão pertence a outro paciente. Utilize o original no prontuário.",
    );
  return results;
}

// Only the synchronous print event paints an authorized patient-facing surface.
function printApprovedPaper(render: () => void, clear: () => void) {
  try {
    flushSync(render);
    window.print();
  } finally {
    flushSync(clear);
  }
}

export function PrintPreviewModal({
  patient,
  documents: candidates,
  close,
}: {
  patient: Patient;
  documents: readonly ShareableSignedDocument[];
  close: () => void;
}) {
  const papers = candidates.filter((doc) => doc.mode === "paper");
  const [selected, setSelected] = useState(() => new Set(papers.map(({ id }) => id)));
  const [sharing, setSharing] = useState(false);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const backToPreviewRef = useRef<HTMLButtonElement>(null);
  const returnShareFocus = useRef(false);
  useEffect(() => {
    if (sharing) {
      backToPreviewRef.current?.focus();
    } else if (returnShareFocus.current) {
      returnShareFocus.current = false;
      shareButtonRef.current?.focus();
    }
  }, [sharing]);
  const backToPreview = () => {
    returnShareFocus.current = true;
    setSharing(false);
  };
  const [preview, setPreview] = useState<readonly PaperOutput[]>([]);
  const [printing, setPrinting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useAbortableRequest();
  const selectedPapers = papers.filter(({ id }) => selected.has(id));
  const previewMatches =
    preview.length === selectedPapers.length &&
    preview.every((doc, index) => matchesPaperOutput(selectedPapers[index]!, doc));

  function prepare(print: boolean) {
    const signal = request.start();
    setBusy(true);
    setError("");
    setPreview([]);
    return checkedPaperOutputs(selectedPapers, patient.id, signal)
      .then((results) => {
        if (signal.aborted) return results;
        if (print) {
          printApprovedPaper(
            () => {
              setPreview(results);
              setPrinting(true);
            },
            () => setPrinting(false),
          );
        } else setPreview(results);
        return results;
      })
      .catch((cause: unknown) => {
        if (!signal.aborted)
          setError(
            cause instanceof Error ? cause.message : "Não foi possível confirmar as emissões.",
          );
      })
      .finally(() => {
        if (!signal.aborted) setBusy(false);
      });
  }

  return createPortal(
    <dialog
      id="encounter-print-preview"
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      onCancel={(event) => {
        // Esc leaves the delivery state first; only then closes the preview.
        if (sharing) {
          event.preventDefault();
          backToPreview();
        } else close();
      }}
      aria-labelledby="encounter-print-title"
      className="m-auto max-h-[94dvh] w-[min(96vw,76rem)] overflow-auto rounded-xl border border-clinical-border bg-clinical-surface p-0 text-clinical-text shadow-xl backdrop:bg-black/60"
    >
      <style>{`@media print {
        @page {size:A4;margin:12mm;}
        body:has(#encounter-print-preview[open]) > :not(#encounter-print-preview) {display:none !important;}
        #encounter-print-preview[open] {position:static;display:block;margin:0;padding:0;overflow:visible;width:100%;max-width:none;max-height:none;border:0;box-shadow:none;}
        #encounter-print-preview::backdrop {display:none;}
        #encounter-print-preview .paper-output:not([data-authorized-print="true"]) {display:none !important;}
        #encounter-print-preview article + article {break-before:page;}
      }`}</style>
      <header className="no-print flex flex-wrap items-center gap-2 border-b border-clinical-border p-4">
        <h2 id="encounter-print-title" className="mr-auto text-lg font-semibold">
          {sharing ? "Entregar documentos ao paciente" : "Prévia de impressão"}
        </h2>
        {sharing ? (
          <Button ref={backToPreviewRef} variant="secondary" onClick={backToPreview}>
            Voltar à prévia
          </Button>
        ) : null}
        <Button
          variant="secondary"
          onClick={() => {
            request.cancel();
            close();
          }}
        >
          Fechar
        </Button>
        {!sharing && candidates.length > 0 && (
          <Button
            ref={shareButtonRef}
            variant="secondary"
            data-testid="print-modal-share-patient"
            onClick={() => setSharing(true)}
            disabled={busy}
          >
            <Share2 size={16} /> Entregar ao paciente
          </Button>
        )}
        {!sharing && (
          <>
            <Button disabled={!selectedPapers.length || busy} onClick={() => void prepare(false)}>
              Conferir emissão em papel
            </Button>
            <Button
              data-testid="print-reviewed-paper"
              disabled={!selectedPapers.length || !previewMatches || busy}
              onClick={() => void prepare(true)}
            >
              <Printer size={16} /> Imprimir para assinatura manuscrita
            </Button>
          </>
        )}
      </header>
      {sharing && candidates.length > 0 ? (
        <div className="no-print grid gap-4 p-4" data-testid="share-signed-documents-dialog">
          <p className="text-sm">Paciente selecionado: {patient.fullName}</p>
          <ShareSignedDocumentsContent documents={candidates} />
        </div>
      ) : null}
      <div className={sharing ? "hidden" : "no-print grid gap-4 p-4"}>
        <p>
          Somente documentos revisados para papel podem ser impressos aqui; para entrega eletrônica,
          utilize o original assinado e verificado.
        </p>
        {papers.length > 0 ? (
          <fieldset className="grid gap-2">
            <legend>Documentos revisados para papel</legend>
            {papers.map(({ id, title }) => (
              <label key={id} className="flex gap-2">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={selected.has(id)}
                  onChange={(event) => {
                    const next = new Set(selected);
                    if (event.target.checked) next.add(id);
                    else next.delete(id);
                    setSelected(next);
                    setPreview([]);
                  }}
                />
                {title}
              </label>
            ))}
          </fieldset>
        ) : (
          <p>
            Nenhum documento revisado para papel.{" "}
            {candidates.length > 0
              ? "Os documentos deste atendimento ficaram no registro clínico interno; para imprimir, emita ou revise o documento escolhendo o destino em papel no formulário dele."
              : "Emita um documento escolhendo o destino em papel para ele aparecer aqui."}
          </p>
        )}
        {busy && <output>Conferindo as emissões no servidor…</output>}
        {error && <p role="alert">{error}</p>}
      </div>
      <section
        aria-label="Prévia A4"
        className={sharing ? "hidden" : "paper-output grid gap-4 p-4 print:p-0"}
        data-authorized-print={printing}
      >
        {previewMatches &&
          preview.map((doc) => (
            <article
              key={doc.sourceId}
              className="print-surface bg-white text-black p-4"
              style={doc.marginMm === undefined ? undefined : { padding: `${doc.marginMm}mm` }}
            >
              {doc.logoDataUrl && (
                <img
                  src={doc.logoDataUrl}
                  alt="Logo do timbrado aprovado"
                  className="max-h-20 max-w-full object-contain"
                />
              )}
              <h2 className="font-semibold">{doc.title}</h2>
              <pre className="whitespace-pre-wrap break-words font-sans text-sm">{doc.text}</pre>
            </article>
          ))}
      </section>
    </dialog>,
    document.body,
  );
}
