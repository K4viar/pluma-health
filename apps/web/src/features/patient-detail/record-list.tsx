import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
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
  // Compact rows: the most recent record starts expanded, older ones stay
  // as a single clickable line until opened (UI guide rule #8).
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const toggle = (itemId: string) =>
    setToggled((previous) => {
      const next = new Set(previous);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });

  return (
    <SectionAnchor id={id} className="mt-4 border-t border-clinical-border pt-3">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-clinical-text">{title}</h3>
        <span className="text-xs tabular-nums text-clinical-muted">
          {items.length} {items.length === 1 ? "registro" : "registros"}
        </span>
      </div>
      {items.length > 0 ? (
        <div className="grid gap-2">
          {items.map((item, index) => {
            const expanded = toggled.has(item.id) ? index !== 0 : index === 0;
            return (
              <article
                key={item.id}
                className="rounded-md border border-clinical-border bg-clinical-surface-subtle"
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => toggle(item.id)}
                  className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-clinical-primary"
                >
                  <span className="min-w-0">
                    <span className="block break-words text-sm font-semibold text-clinical-text [overflow-wrap:anywhere]">
                      {item.title}
                    </span>
                    <span className="block text-xs text-clinical-muted">{item.subtitle}</span>
                  </span>
                  <ChevronDown
                    size={18}
                    aria-hidden="true"
                    className={`shrink-0 text-clinical-muted transition-transform duration-[var(--motion-duration-fast)] ${expanded ? "rotate-180" : ""}`}
                  />
                </button>
                {expanded ? (
                  <div className="break-words px-3 pb-3 text-sm text-clinical-text [overflow-wrap:anywhere]">
                    {item.body}
                  </div>
                ) : null}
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
