import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ocrReportText } from "@pluma/client-runtime/lab-review";
import { DropdownMenu, DropdownMenuItem } from "@pluma/ui";
import { Ellipsis } from "lucide-react";
import { clinicalApi } from "../../lib/api/client";
import { readKnowledgeFile, ScannedKnowledgePdf } from "../../lib/knowledge-import";
import { readNativeOcr, useNativeExecution } from "../../lib/native-execution";
import { readDeviceOcr, supportsDeviceOcr } from "../../lib/device-ocr";
import { readOcrUpload } from "../../lib/ocr-upload";
import { useAbortableRequest } from "../../lib/use-abortable-request";
import type { KnowledgeDocument, LibraryScope } from "@pluma/contracts/clinical/library";
import {
  Button,
  EmptyState,
  Field,
  FileInput,
  Input,
  LoadingNotice,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import {
  createLibraryKnowledge,
  deleteLibraryKnowledge,
  listLibraryKnowledge,
  searchLibraryKnowledge,
} from "../../lib/api/library";
import {
  LibraryCard,
  LibraryDialog,
  LibraryError,
  LibraryRemoveDialog,
  ScopeField,
  type LibrarySectionProps,
  useLibraryAccess,
  useLibraryKey,
  useLibraryWrite,
} from "./library-controls";
import { CardsSkeleton, RowsSkeleton } from "../ui-feedback";

export function KnowledgeSection({ createOpen, closeCreate }: LibrarySectionProps) {
  const { canWrite, canManage } = useLibraryAccess();
  const key = useLibraryKey();
  const [adding, setAdding] = useState(false);
  const [remove, setRemove] = useState<Omit<KnowledgeDocument, "contentText">>();
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const rows = useQuery({ queryKey: [...key, "knowledge"], queryFn: listLibraryKnowledge });
  const results = useQuery({
    queryKey: [...key, "knowledge", "search", submitted],
    queryFn: () => searchLibraryKnowledge(submitted),
    enabled: submitted !== "",
    placeholderData: (previous, previousQuery) =>
      submitted !== "" && previousQuery?.queryKey[1] === key[1] ? previous : undefined,
  });
  return (
    <section className="grid gap-4">
      <SectionHeader
        title="Bases de conhecimento"
        action={
          canWrite ? (
            <Button onClick={() => setAdding(true)}>Adicionar base de conhecimento</Button>
          ) : undefined
        }
      />
      {/* No bases yet: the empty state below is the only call to action. */}
      {rows.data?.length === 0 ? null : (
        <LibraryCard>
          <h3 className="font-semibold">Testar busca local</h3>
          <form
            className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              const term = query.trim();
              if (term === submitted) void results.refetch();
              else setSubmitted(term);
            }}
          >
            <Field label="Termo de busca">
              <Input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                required
                maxLength={1000}
              />
            </Field>
            <Button disabled={!query.trim() || results.isFetching}>Buscar na base</Button>
          </form>
          <LibraryError
            error={results.error}
            message="Não foi possível buscar na base de conhecimento."
            onRetry={() => void results.refetch()}
          />
          {results.isFetching && !results.data ? (
            <RowsSkeleton label="Buscando na base" rows={2} />
          ) : null}
          {results.isFetching && results.data ? (
            <output className="text-xs text-clinical-muted">Atualizando resultados…</output>
          ) : null}
          {!results.isFetching && results.data?.length === 0 ? (
            <EmptyState>
              <p>Nenhum trecho encontrado para “{submitted}”.</p>
              <Button
                variant="secondary"
                onClick={() => {
                  setQuery("");
                  setSubmitted("");
                }}
              >
                Limpar busca
              </Button>
            </EmptyState>
          ) : null}
          {results.data?.length ? (
            <ol className="grid gap-3">
              {results.data.map((hit) => (
                <li
                  key={hit.documentId}
                  className="grid gap-1 rounded-lg bg-clinical-surface-subtle p-3"
                >
                  <p className="font-medium">{hit.title}</p>
                  <p className="text-xs text-clinical-muted">{hit.sourceReference}</p>
                  <blockquote className="whitespace-pre-wrap break-words text-sm">
                    {hit.excerpt}
                  </blockquote>
                </li>
              ))}
            </ol>
          ) : null}
        </LibraryCard>
      )}
      <LibraryError
        error={rows.error}
        message="Não foi possível carregar as fontes de conhecimento."
        onRetry={() => void rows.refetch()}
      />
      {rows.isPending ? <CardsSkeleton label="Carregando fontes" /> : null}
      {!rows.isPending && rows.data?.length === 0 ? (
        <EmptyState>
          <p>Nenhuma fonte adicionada.</p>
          {canWrite ? (
            <Button variant="secondary" onClick={() => setAdding(true)}>
              Adicionar primeira fonte
            </Button>
          ) : null}
        </EmptyState>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2">
        {rows.data?.map((item) => (
          <LibraryCard key={item.id}>
            <p className="text-xs text-clinical-muted">
              {[item.category, item.scope === "organization" ? "Clínica" : "Pessoal"]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <h3 className="font-semibold">{item.title}</h3>
            <p className="break-words text-sm text-clinical-muted">
              {item.sourceReference || item.fileName}
            </p>
            {canManage(item) ? (
              <div className="flex">
                {/* No viewer destination exists for a knowledge source
                    (the list payload omits content), so the card is not
                    clickable; the one destructive action lives in the
                    overflow menu like every other library card (D-13). */}
                <DropdownMenu
                  label={`Mais ações da fonte ${item.title}`}
                  align="start"
                  trigger={<Ellipsis size={19} aria-hidden="true" />}
                  triggerClassName="grid size-10 place-items-center border border-clinical-border-strong bg-clinical-surface hover:bg-clinical-surface-subtle lg:size-8"
                >
                  <DropdownMenuItem onClick={() => setRemove(item)}>Remover fonte</DropdownMenuItem>
                </DropdownMenu>
              </div>
            ) : null}
          </LibraryCard>
        ))}
      </div>
      {canWrite && (adding || createOpen) ? (
        <KnowledgeEditor
          onClose={() => {
            setAdding(false);
            closeCreate();
          }}
        />
      ) : null}
      {remove ? (
        <LibraryRemoveDialog
          name={remove.title}
          action="Remover fonte"
          onClose={() => setRemove(undefined)}
          onConfirm={() => deleteLibraryKnowledge(remove.id)}
        />
      ) : null}
    </section>
  );
}

function KnowledgeEditor({ onClose }: { onClose: () => void }) {
  const write = useLibraryWrite();
  const request = useAbortableRequest();
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Protocolo");
  const [sourceReference, setSourceReference] = useState("");
  const [contentText, setContentText] = useState("");
  const [attachment, setAttachment] = useState<{ fileName: string; mimeType: string }>();
  const [scope, setScope] = useState<LibraryScope>("organization");
  const [fileError, setFileError] = useState<Error>();
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState("");
  const [scan, setScan] = useState<File>();
  const { status: nativeExecution } = useNativeExecution();
  const upload = async (file: File, recognize: false | "server" | "device" | "native" = false) => {
    const signal = request.start();
    setFileError(undefined);
    if (!recognize) setScan(undefined);
    setReading(true);
    setProgress(
      recognize === "device" || recognize === "native"
        ? "Reconhecendo o texto neste dispositivo…"
        : recognize
          ? "Reconhecendo o texto no computador da clínica…"
          : "",
    );
    const work = async () => {
      const result = recognize
        ? {
            fileName: file.name,
            mimeType: "application/pdf",
            contentText: ocrReportText(
              recognize === "native"
                ? await readNativeOcr(await readOcrUpload(file, signal), signal)
                : recognize === "device"
                  ? await readDeviceOcr(file, "application/pdf", signal, (page, total) =>
                      setProgress(`Reconhecendo página ${page} de ${total}…`),
                    )
                  : await clinicalApi.extractOcr(await readOcrUpload(file, signal), signal),
            ),
          }
        : await readKnowledgeFile(file, signal, (page, total) => {
            if (!signal.aborted) setProgress(`Extraindo página ${page} de ${total}…`);
          });
      if (signal.aborted) return;
      setAttachment({ fileName: result.fileName, mimeType: result.mimeType });
      setTitle((current) => current || file.name.replace(/\.[^.]+$/u, "").slice(0, 200));
      setContentText(result.contentText);
      setProgress(
        `${result.contentText.length.toLocaleString("pt-BR")} caracteres importados. Revise o texto antes de salvar.`,
      );
      setScan(undefined);
    };
    return work()
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setProgress("");
        if (error instanceof ScannedKnowledgePdf) setScan(file);
        setFileError(error instanceof Error ? error : new Error("Não foi possível ler o arquivo."));
      })
      .finally(() => {
        if (!signal.aborted) setReading(false);
      });
  };
  return (
    <LibraryDialog
      title="Adicionar base de conhecimento"
      onClose={onClose}
      busy={reading || write.isPending}
      dirty={Boolean(
        title ||
        sourceReference ||
        contentText ||
        attachment ||
        scan ||
        category !== "Protocolo" ||
        scope !== "organization",
      )}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (reading) return;
          const data = {
            title: title.trim(),
            category: category.trim(),
            sourceReference: sourceReference.trim(),
            contentText: contentText.trim(),
            scope,
            ...(attachment ?? { fileName: "Texto inserido", mimeType: "text/plain" }),
          };
          write.mutate({ run: () => createLibraryKnowledge(data), complete: onClose });
        }}
      >
        <Field label="Título">
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={200}
            required
          />
        </Field>
        <Field label="Categoria">
          <Input
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            maxLength={120}
          />
        </Field>
        <Field label="Referência bibliográfica">
          <Input
            value={sourceReference}
            onChange={(event) => setSourceReference(event.target.value)}
            maxLength={300}
          />
        </Field>
        <Field label="Arquivo local (PDF, TXT, MD ou CSV)">
          <FileInput
            accept=".pdf,.txt,.md,.csv"
            disabled={reading || write.isPending}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void upload(file);
            }}
          />
        </Field>
        <p className="text-sm text-clinical-muted">
          Extração local de até 2 MB e 500 mil caracteres. PDFs com texto podem ter até 200 páginas.
          O OCR reconhece até 10 páginas digitalizadas, no destino escolhido abaixo.
        </p>
        {reading && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              request.cancel();
              setReading(false);
              setProgress("Leitura cancelada. O texto anterior foi mantido.");
            }}
          >
            Cancelar leitura
          </Button>
        )}
        {scan && !reading && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={() => void upload(scan, "server")}>
              Enviar para OCR no servidor da clínica
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!supportsDeviceOcr()}
              onClick={() => void upload(scan, "device")}
            >
              Usar OCR neste dispositivo
            </Button>
            {nativeExecution.data?.enabled && nativeExecution.data.capabilities.ocr && (
              <Button type="button" variant="secondary" onClick={() => void upload(scan, "native")}>
                Usar OCR nativo neste computador
              </Button>
            )}
          </div>
        )}
        {progress ? (
          reading ? (
            <LoadingNotice kind="read" size={22} className="text-sm text-clinical-text">
              {progress}
            </LoadingNotice>
          ) : (
            <output className="text-sm text-clinical-muted">{progress}</output>
          )
        ) : null}
        <Field label="Texto da fonte">
          <Textarea
            rows={8}
            value={contentText}
            disabled={reading || write.isPending}
            onChange={(event) => setContentText(event.target.value)}
            maxLength={500000}
            required
          />
        </Field>
        <ScopeField value={scope} onChange={setScope} />
        <LibraryError error={fileError ?? write.error} />
        <Button
          className="justify-self-end"
          disabled={reading || write.isPending || !title.trim() || !contentText.trim()}
        >
          Salvar fonte
        </Button>
      </form>
    </LibraryDialog>
  );
}
