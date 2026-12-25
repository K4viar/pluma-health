import { DropdownMenu, DropdownMenuItem } from "@pluma/ui";
import { snapshotIsDirty } from "../../components/modal-discard";
import { useQuery } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useRef, useState } from "react";
import type {
  CreateLetterheadInput,
  Letterhead,
} from "@pluma/contracts/clinical/encounter-documents";
import {
  Button,
  EmptyState,
  Field,
  FileInput,
  Input,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import {
  createLibraryLetterhead,
  deleteLibraryLetterhead,
  listLibraryLetterheads,
  updateLibraryLetterhead,
} from "../../lib/api/library";
import {
  LibraryCard,
  LibraryDialog,
  LibraryError,
  LibraryRemoveDialog,
  type LibrarySectionProps,
  useLibraryAccess,
  useLibraryKey,
  useLibraryWrite,
} from "./library-controls";
import { CardsSkeleton } from "../ui-feedback";

const emptyLetterhead: CreateLetterheadInput = {
  name: "",
  clinicName: "",
  physicianName: "",
  crmUf: "",
  clinicAddress: "",
  clinicPhone: "",
  headerSubtitle: "",
  footerText:
    "Assinatura simbólica do MVP. Este documento não usa ICP-Brasil e deve ser conferido pelo profissional.",
  logoDataUrl: null,
  accentColor: "#0f4c45",
  marginMm: 16,
  isDefault: false,
  sharedWithClinic: true,
};
const textFields = [
  { key: "name", label: "Nome do timbrado", maxLength: 160, required: true },
  { key: "clinicName", label: "Nome da clínica", maxLength: 200, required: true },
  { key: "headerSubtitle", label: "Subtítulo", maxLength: 300 },
  { key: "physicianName", label: "Nome do profissional", maxLength: 200 },
  { key: "crmUf", label: "CRM / UF", maxLength: 80 },
  { key: "clinicAddress", label: "Endereço", maxLength: 300 },
  { key: "clinicPhone", label: "Telefone", maxLength: 80 },
] as const;

export function LetterheadsSection({ createOpen, closeCreate }: LibrarySectionProps) {
  const { canWrite, canManage } = useLibraryAccess();
  const key = useLibraryKey();
  const write = useLibraryWrite();
  const [editor, setEditor] = useState<{ item?: Letterhead }>();
  const [remove, setRemove] = useState<Letterhead>();
  const rows = useQuery({ queryKey: [...key, "letterheads"], queryFn: listLibraryLetterheads });
  return (
    <section className="grid gap-4">
      <SectionHeader
        title="Timbrados"
        action={
          canWrite ? <Button onClick={() => setEditor({})}>Criar timbrado</Button> : undefined
        }
      />
      <LibraryError
        error={rows.error ?? write.error}
        message={
          rows.error ? "Não foi possível carregar a lista." : "Não foi possível salvar a alteração."
        }
        onRetry={rows.error ? () => void rows.refetch() : undefined}
      />
      {rows.isPending ? <CardsSkeleton label="Carregando timbrados" /> : null}
      {!rows.isPending && rows.data?.length === 0 ? (
        <EmptyState>
          <p>Nenhum timbrado cadastrado.</p>
          {canWrite ? (
            <Button variant="secondary" onClick={() => setEditor({})}>
              Criar primeiro timbrado
            </Button>
          ) : null}
        </EmptyState>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2">
        {rows.data?.map((item) => {
          const manage = canManage({
            ownerUserId: item.ownerUserId,
            scope: item.sharedWithClinic ? "organization" : "personal",
          });
          return (
            <LibraryCard key={item.id} onOpen={manage ? () => setEditor({ item }) : undefined}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">
                  {manage ? (
                    <button
                      type="button"
                      className="inline-flex min-h-10 items-center rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                      onClick={() => setEditor({ item })}
                    >
                      {item.name}
                    </button>
                  ) : (
                    item.name
                  )}
                </h3>
                <p className="text-xs text-clinical-muted">
                  {item.sharedWithClinic ? "Clínica" : "Pessoal"}
                  {item.isDefault ? " · Padrão" : ""}
                </p>
              </div>
              <p className="text-sm text-clinical-muted">
                {[item.clinicName, item.physicianName, item.crmUf].filter(Boolean).join(" · ")}
              </p>
              <details className="text-sm">
                <summary className="flex min-h-10 cursor-pointer items-center text-clinical-muted">
                  Ver prévia do timbrado
                </summary>
                <div className="mt-2">
                  <LetterheadPreview item={item} />
                </div>
              </details>
              {manage ? (
                <div className="flex flex-wrap gap-2">
                  <DropdownMenu
                    label={`Mais ações do timbrado ${item.name}`}
                    align="start"
                    trigger={<Ellipsis size={19} aria-hidden="true" />}
                    triggerClassName="grid size-10 place-items-center border border-clinical-border-strong bg-clinical-surface hover:bg-clinical-surface-subtle lg:size-8"
                  >
                    <DropdownMenuItem
                      disabled={write.isPending}
                      onClick={() =>
                        write.mutate({
                          run: () =>
                            updateLibraryLetterhead(item.id, { isDefault: !item.isDefault }),
                        })
                      }
                    >
                      {item.isDefault ? "Remover padrão" : "Definir como padrão"}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setRemove(item)}>
                      Remover timbrado
                    </DropdownMenuItem>
                  </DropdownMenu>
                </div>
              ) : null}
            </LibraryCard>
          );
        })}
      </div>
      {canWrite && (createOpen || editor) ? (
        <LetterheadEditor
          item={editor?.item}
          onClose={() => {
            setEditor(undefined);
            closeCreate();
          }}
        />
      ) : null}
      {remove ? (
        <LibraryRemoveDialog
          name={remove.name}
          action="Remover timbrado"
          onClose={() => setRemove(undefined)}
          onConfirm={() => deleteLibraryLetterhead(remove.id)}
        />
      ) : null}
    </section>
  );
}

function LetterheadPreview({ item }: { item: CreateLetterheadInput }) {
  return (
    <div
      className="grid min-h-36 min-w-0 content-between gap-5 rounded-md border border-clinical-border bg-clinical-surface text-clinical-text"
      style={{ padding: `${Math.max(8, Math.min(40, item.marginMm || 16))}px` }}
    >
      <header
        className="flex flex-wrap items-start gap-3 border-b-2 pb-2"
        style={{ borderColor: item.accentColor }}
      >
        {item.logoDataUrl ? (
          <img className="size-11 object-contain" src={item.logoDataUrl} alt="Logomarca" />
        ) : null}
        <div className="min-w-0 break-words">
          <p className="font-semibold">{item.clinicName || "Nome da clínica"}</p>
          {item.headerSubtitle ? <p className="text-xs">{item.headerSubtitle}</p> : null}
          <p className="text-xs">{[item.physicianName, item.crmUf].filter(Boolean).join(" · ")}</p>
        </div>
      </header>
      <footer className="grid gap-1 break-words border-t border-clinical-border pt-2 text-xs text-clinical-muted">
        <p>{[item.clinicAddress, item.clinicPhone].filter(Boolean).join(" · ")}</p>
        {item.footerText ? <p>{item.footerText}</p> : null}
      </footer>
    </div>
  );
}

function LetterheadEditor({
  item,
  onClose,
}: {
  item: Letterhead | undefined;
  onClose: () => void;
}) {
  const write = useLibraryWrite();
  const uploadRevision = useRef(0);
  const [data, setData] = useState<CreateLetterheadInput>(() => {
    if (!item) return emptyLetterhead;
    const {
      id: _id,
      ownerUserId: _owner,
      createdAt: _created,
      updatedAt: _updated,
      ...fields
    } = item;
    return fields;
  });
  const [initialData] = useState(data);
  const [fileError, setFileError] = useState<Error>();
  const [reading, setReading] = useState(false);
  const change = (patch: Partial<CreateLetterheadInput>) =>
    setData((previous) => ({ ...previous, ...patch }));
  const upload = (file?: File) => {
    const revision = ++uploadRevision.current;
    setReading(false);
    setFileError(undefined);
    if (!file) return;
    if (
      file.size > 1_500_000 ||
      !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)
    ) {
      setFileError(new Error("Use uma imagem PNG, JPEG, WebP ou GIF de até 1,5 MB."));
      return;
    }
    const reader = new FileReader();
    setReading(true);
    reader.onloadend = () => {
      if (revision !== uploadRevision.current) return;
      setReading(false);
      if (typeof reader.result === "string") change({ logoDataUrl: reader.result });
      else setFileError(new Error("Não foi possível ler a logomarca."));
    };
    reader.readAsDataURL(file);
  };
  return (
    <LibraryDialog
      title={item ? "Editar timbrado" : "Criar timbrado"}
      onClose={onClose}
      busy={write.isPending}
      dirty={snapshotIsDirty(initialData, data)}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (reading) return;
          const fields = { ...data, name: data.name.trim(), clinicName: data.clinicName.trim() };
          write.mutate({
            run: () =>
              item ? updateLibraryLetterhead(item.id, fields) : createLibraryLetterhead(fields),
            complete: onClose,
          });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {textFields.map(({ key, label, maxLength, ...options }) => (
            <Field key={key} label={label}>
              <Input
                {...options}
                value={data[key]}
                maxLength={maxLength}
                onChange={(event) => change({ [key]: event.target.value })}
              />
            </Field>
          ))}
          <Field label="Margem em mm">
            <Input
              type="number"
              required
              min={5}
              max={40}
              step={1}
              value={Number.isFinite(data.marginMm) ? data.marginMm : ""}
              onChange={(event) => change({ marginMm: event.target.valueAsNumber })}
            />
          </Field>
          <Field label="Cor de destaque">
            <Input
              type="color"
              value={data.accentColor}
              onChange={(event) => change({ accentColor: event.target.value })}
            />
          </Field>
          <Field label="Logomarca">
            <FileInput
              accept="image/png,image/jpeg,image/webp,image/gif"
              emptyLabel={data.logoDataUrl ? "Logomarca carregada" : "Nenhum arquivo selecionado"}
              onChange={(event) => upload(event.target.files?.[0])}
            />
          </Field>
        </div>
        {data.logoDataUrl ? (
          <Button
            type="button"
            className="justify-self-start"
            variant="secondary"
            onClick={() => {
              ++uploadRevision.current;
              setReading(false);
              change({ logoDataUrl: null });
            }}
          >
            Remover logomarca
          </Button>
        ) : null}
        <Field label="Rodapé">
          <Textarea
            value={data.footerText}
            maxLength={1000}
            onChange={(event) => change({ footerText: event.target.value })}
          />
        </Field>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={data.sharedWithClinic}
              onChange={(event) => change({ sharedWithClinic: event.target.checked })}
            />
            Compartilhar com a clínica
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={data.isDefault}
              onChange={(event) => change({ isDefault: event.target.checked })}
            />
            Definir como padrão
          </label>
        </div>
        <h3 className="font-semibold">Prévia do timbrado</h3>
        <LetterheadPreview item={data} />
        <LibraryError error={fileError ?? write.error} />
        <Button
          className="justify-self-end"
          disabled={reading || write.isPending || !data.name.trim() || !data.clinicName.trim()}
        >
          Salvar timbrado
        </Button>
      </form>
    </LibraryDialog>
  );
}
