import type { ReactNode } from "react";
import { Printer } from "lucide-react";
import { Button, EmptyState } from "../../components/ui/primitives";

type RecordItem = {
  id: string;
  title: string;
  subtitle: string;
  body: ReactNode;
  printHref?: string;
  onPrint?: () => void;
};

const printLabel = "Abrir documento e opções de entrega";

export function RecordList({
  title,
  empty,
  items,
}: {
  title: string;
  empty: string;
  items: RecordItem[];
}) {
  return (
    <div className="mt-5">
      <h3 className="mb-2 text-sm font-semibold uppercase text-clinical-muted">{title}</h3>
      {items.length > 0 ? (
        <div className="grid gap-3">
          {items.map((item) => (
            <article
              key={item.id}
              className="rounded-md border border-clinical-border bg-clinical-surface-subtle p-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h4 className="font-medium text-clinical-text">{item.title}</h4>
                  <p className="text-xs text-clinical-muted">{item.subtitle}</p>
                </div>
                {item.printHref ? (
                  <a
                    className="no-print inline-flex size-9 shrink-0 items-center justify-center rounded-md text-clinical-text transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary active:scale-[0.98] md:size-8"
                    href={item.printHref}
                    target="_blank"
                    rel="noreferrer"
                    title={printLabel}
                    aria-label={printLabel}
                  >
                    <Printer size={15} />
                  </a>
                ) : item.onPrint ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="no-print"
                    onClick={item.onPrint}
                    title={printLabel}
                    aria-label={printLabel}
                  >
                    <Printer size={15} />
                  </Button>
                ) : null}
              </div>
              <div className="mt-2 text-sm text-clinical-text">{item.body}</div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState>{empty}</EmptyState>
      )}
    </div>
  );
}
