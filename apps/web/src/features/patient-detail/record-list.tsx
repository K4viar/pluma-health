import type { ReactNode } from "react";
import { EmptyState } from "../../components/ui/primitives";
import { SectionAnchor } from "./section-anchor";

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
  return (
    <SectionAnchor id={id} className="mt-4 border-t border-clinical-border pt-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-clinical-text">{title}</h3>
        <span className="text-xs tabular-nums text-clinical-muted">
          {items.length} {items.length === 1 ? "registro" : "registros"}
        </span>
      </div>
      {items.length > 0 ? (
        <div className="grid gap-3">
          {items.map((item) => (
            <article
              key={item.id}
              className="rounded-md border border-clinical-border bg-clinical-surface-subtle p-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h4 className="break-words text-sm font-semibold text-clinical-text [overflow-wrap:anywhere]">
                    {item.title}
                  </h4>
                  <p className="text-xs text-clinical-muted">{item.subtitle}</p>
                </div>
              </div>
              <div className="mt-2 break-words text-sm text-clinical-text [overflow-wrap:anywhere]">
                {item.body}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState>{empty}</EmptyState>
      )}
    </SectionAnchor>
  );
}
