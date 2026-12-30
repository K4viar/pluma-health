import type { DeliverableDocumentType } from "@pluma/contracts/clinical/document-delivery";
import { useToast } from "@pluma/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Circle } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button, EmptyState } from "../../components/ui/primitives";
import { queryKeys, recordDocumentDelivery } from "../../lib/api";
import { SectionAnchor } from "./section-anchor";

export function DocumentDeliveryToggle({
  documentType,
  documentId,
  deliveredAt,
  canWrite,
  onUpdated,
}: {
  documentType: DeliverableDocumentType;
  documentId: string;
  deliveredAt?: string | null | undefined;
  canWrite: boolean;
  onUpdated: () => Promise<unknown> | void;
}) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const delivered = Boolean(deliveredAt);
  const mutation = useMutation({
    mutationFn: (nextDelivered: boolean) =>
      recordDocumentDelivery({ documentType, documentId, delivered: nextDelivered }),
    onSuccess: async (result) => {
      toast({
        title: result.deliveredAt
          ? "Documento marcado como entregue."
          : "Marcação de entrega removida.",
        tone: "success",
      });
      await Promise.all([
        Promise.resolve(onUpdated()),
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
      ]);
    },
    onError: (error) => {
      toast({
        title: error instanceof Error ? error.message : "Não foi possível atualizar a entrega.",
        tone: "danger",
      });
    },
  });

  if (!canWrite) {
    if (!deliveredAt) return null;
    return (
      <span className="no-print inline-flex items-center gap-1 text-xs font-medium text-clinical-success-ink">
        <CheckCircle2 size={14} aria-hidden="true" />
        Entregue em {new Date(deliveredAt).toLocaleDateString("pt-BR")}
      </span>
    );
  }

  return (
    <Button
      type="button"
      size="sm"
      variant={delivered ? "secondary" : "ghost"}
      className="no-print"
      disabled={mutation.isPending}
      aria-pressed={delivered}
      title={
        deliveredAt
          ? `Entregue em ${new Date(deliveredAt).toLocaleString("pt-BR")}`
          : "Registrar entrega ao paciente"
      }
      onClick={() => mutation.mutate(!delivered)}
    >
      {delivered ? (
        <CheckCircle2 size={14} aria-hidden="true" className="text-clinical-success-ink" />
      ) : (
        <Circle size={14} aria-hidden="true" />
      )}
      {delivered ? "Entregue" : "Marcar como entregue"}
    </Button>
  );
}

type RecordItem = {
  id: string;
  title: string;
  subtitle: string;
  body: ReactNode;
};

export function RecordList({
  id,
  title,
  empty,
  items,
}: {
  id?: string | undefined;
  title: string;
  empty: string;
  items: RecordItem[];
}) {
  // Compact rows: the initially most recent record starts expanded by ID (so a
  // newly arriving first record does not collapse it), and collapsed bodies
  // stay mounted while hidden so in-progress correction drafts survive toggling.
  const [defaultExpandedId, setDefaultExpandedId] = useState<string | null>(
    () => items[0]?.id ?? null,
  );
  const [expandedById, setExpandedById] = useState<Readonly<Record<string, boolean>>>({});
  if (defaultExpandedId === null && items[0]) {
    setDefaultExpandedId(items[0].id);
  }
  const activeDefaultId = defaultExpandedId ?? items[0]?.id ?? null;
  const toggle = (itemId: string, currentlyExpanded: boolean) =>
    setExpandedById((previous) => ({ ...previous, [itemId]: !currentlyExpanded }));

  return (
    <SectionAnchor id={id} className="mt-4 border-t border-clinical-border pt-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-clinical-text">{title}</h3>
        {items.length > 0 ? (
          <span className="text-xs tabular-nums text-clinical-muted">
            {items.length} {items.length === 1 ? "registro" : "registros"}
          </span>
        ) : null}
      </div>
      {items.length > 0 ? (
        <div className="grid gap-2">
          {items.map((item) => {
            const expanded = expandedById[item.id] ?? item.id === activeDefaultId;
            return (
              <article
                key={item.id}
                className="rounded-md border border-clinical-border bg-clinical-surface-subtle"
              >
                <div className="relative flex min-h-11 items-center justify-between gap-3 rounded-md px-3 py-2 transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-clinical-primary">
                  <div className="min-w-0">
                    <h4 className="break-words text-sm font-semibold text-clinical-text [overflow-wrap:anywhere]">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggle(item.id, expanded)}
                        className="cursor-pointer text-left focus:outline-none after:absolute after:inset-0 after:rounded-md after:content-['']"
                      >
                        {item.title}
                      </button>
                    </h4>
                    <p className="text-xs text-clinical-muted">{item.subtitle}</p>
                  </div>
                  <ChevronDown
                    size={18}
                    aria-hidden="true"
                    className={`shrink-0 text-clinical-muted transition-transform duration-[var(--motion-duration-fast)] ${expanded ? "rotate-180" : ""}`}
                  />
                </div>
                <div
                  hidden={!expanded}
                  className="break-words px-3 pb-3 text-sm text-clinical-text [overflow-wrap:anywhere]"
                >
                  {item.body}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState>{empty}</EmptyState>
      )}
    </SectionAnchor>
  );
}
