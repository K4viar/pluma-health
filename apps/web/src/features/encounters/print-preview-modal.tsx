import type { ReactNode } from "react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { Printer, Share2 } from "lucide-react";
import { Button, Field, LoadingNotice, Select } from "../../components/ui/primitives";
import { getAppSettings, queryKeys } from "../../lib/api";
import { listLetterheads } from "../../lib/api/encounter-documents";
import type { Patient } from "../patient-detail/types";
import { PrintLetterhead, PrintPatientHeader, PrintSignature } from "../print-page";
import { ShareSignedDocumentsDialog, type ShareableSignedDocument } from "./patient-document-share";

export interface PrintPreviewItem {
  id: string;
  title: string;
  body: ReactNode;
  shareable?: ShareableSignedDocument | undefined;
}

export function PrintPreviewModal({
  patient,
  items,
  close,
}: {
  patient: Patient;
  items: readonly PrintPreviewItem[];
  close: () => void;
}) {
  const [selected, setSelected] = useState(() => new Set(items.map(({ id }) => id)));
  const [choice, setChoice] = useState<string | undefined>();
  const [sharing, setSharing] = useState(false);
  const letterheads = useQuery({
    queryKey: queryKeys.letterheads,
    queryFn: listLetterheads,
  });
  const appSettings = useQuery({ queryKey: queryKeys.appSettings, queryFn: getAppSettings });
  const options = letterheads.data?.letterheads ?? [];
  const letterheadId = choice ?? options.find((item) => item.isDefault)?.id ?? "";
  const letterhead = options.find(({ id }) => id === letterheadId);
  const printable = items.filter(({ id }) => selected.has(id));
  const shareableSelected = printable.flatMap((item) => (item.shareable ? [item.shareable] : []));

  return createPortal(
    <dialog
      id="encounter-print-preview"
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      onCancel={close}
      aria-labelledby="encounter-print-title"
      className="m-auto max-h-[94dvh] w-[min(96vw,76rem)] overflow-auto rounded-xl border border-clinical-border bg-clinical-surface p-0 text-clinical-text shadow-xl backdrop:bg-black/60"
    >
      <style>{`
        @media print {
          @page { size: A4; margin: 0; }
          body:has(#encounter-print-preview[open]) > :not(#encounter-print-preview) { display: none !important; }
          #encounter-print-preview[open] {
            position: static; display: block; margin: 0; padding: 0; overflow: visible;
            width: 100%; max-width: none; max-height: none; border: 0; box-shadow: none;
          }
          #encounter-print-preview::backdrop { display: none; }
          #encounter-print-preview article { width: 100%; box-shadow: none; }
          #encounter-print-preview article + article { break-before: page; }
          #encounter-print-preview .print-documents { display: block; padding: 0; background: white; }
        }
      `}</style>
      <header className="no-print flex flex-wrap items-center gap-2 border-b border-clinical-border p-4">
        <h2 id="encounter-print-title" className="mr-auto text-lg font-semibold">
          Prévia de impressão
        </h2>
        <Button variant="secondary" onClick={close}>
          Fechar
        </Button>
        {shareableSelected.length > 0 ? (
          <Button
            variant="secondary"
            data-testid="print-modal-share-patient"
            onClick={() => setSharing(true)}
          >
            <Share2 size={16} /> Compartilhar com paciente
          </Button>
        ) : null}
        <Button
          disabled={
            !printable.length ||
            letterheads.isPending ||
            Boolean(letterheadId && !letterhead) ||
            (!letterhead && appSettings.isPending)
          }
          onClick={() => window.print()}
        >
          <Printer size={16} /> Imprimir cópia em papel (sem validade digital)
        </Button>
      </header>
      <div className="grid items-start lg:grid-cols-[17rem_minmax(0,1fr)] print:block">
        <aside className="no-print grid gap-4 border-b border-clinical-border p-4 lg:border-r lg:border-b-0">
          <p className="text-sm text-clinical-muted">
            A prévia usa os documentos salvos no prontuário.
          </p>
          <fieldset className="grid gap-2">
            <legend className="font-semibold">Documentos</legend>
            <div className="flex flex-wrap gap-1">
              <Button
                variant="ghost"
                onClick={() => setSelected(new Set(items.map(({ id }) => id)))}
              >
                Selecionar todos
              </Button>
              <Button variant="ghost" onClick={() => setSelected(new Set())}>
                Limpar
              </Button>
            </div>
            {items.map(({ id, title }) => (
              <label key={id} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={selected.has(id)}
                  onChange={(event) => {
                    const next = new Set(selected);
                    if (event.target.checked) next.add(id);
                    else next.delete(id);
                    setSelected(next);
                  }}
                />
                {title}
              </label>
            ))}
          </fieldset>
          <Field label="Timbrado">
            <Select value={letterheadId} onChange={(event) => setChoice(event.target.value)}>
              <option value="">Sem timbrado</option>
              {options.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          {letterheads.isPending && (
            <LoadingNotice kind="load" className="text-sm text-clinical-muted">
              Carregando timbrados...
            </LoadingNotice>
          )}
          {letterheads.error && (
            <p role="alert" className="text-sm">
              {letterheads.error.message}
            </p>
          )}
        </aside>
        <section
          aria-label="Prévia A4"
          className="print-documents grid min-w-0 gap-4 bg-clinical-surface-subtle p-3 sm:p-5"
        >
          {!printable.length && (
            <p className="no-print text-sm text-clinical-muted">
              Selecione um documento para ver a impressão.
            </p>
          )}
          {printable.map(({ id, body }) => (
            <article
              key={id}
              className="print-surface [--clinical-text:var(--clinical-print-text)] [--clinical-muted:#475569] [--clinical-surface-subtle:#f1f5f9] [--clinical-primary:#115e59] [--clinical-border-strong:#94a3b8] mx-auto w-full max-w-[210mm] min-h-[min(297mm,120vw)] overflow-hidden break-words shadow-md"
              style={{ padding: `clamp(12px, 5vw, ${letterhead?.marginMm ?? 16}mm)` }}
            >
              <PrintLetterhead
                letterhead={letterhead}
                {...(appSettings.data && { fallback: appSettings.data })}
              />
              <PrintPatientHeader patient={patient} />
              <p className="hidden print:block text-xs">
                Cópia em papel sem validade digital ICP-Brasil.
              </p>
              {body}
              <PrintSignature footer={letterhead?.footerText ?? appSettings.data?.documentFooter} />
            </article>
          ))}
        </section>
      </div>
      {sharing && shareableSelected.length > 0 ? (
        <ShareSignedDocumentsDialog
          patientName={patient.fullName}
          documents={shareableSelected}
          onClose={() => setSharing(false)}
          onPrint={() => {
            setSharing(false);
            window.print();
          }}
        />
      ) : null}
    </dialog>,
    document.body,
  );
}
