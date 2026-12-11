import { Skeleton } from "@pluma/ui";
import { Panel } from "./ui/primitives";

export function PageSkeleton() {
  return (
    <div className="grid gap-5">
      <output className="absolute" aria-label="Carregando tela">
        <span className="sr-only">Carregando tela...</span>
      </output>
      <Skeleton className="h-7 w-40" />
      <div className="flex gap-2">
        <Skeleton className="h-9 w-36" />
        <Skeleton className="h-9 w-24" />
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Panel className="grid gap-3">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-24 w-full" />
        </Panel>
        <Panel className="grid gap-3">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-24 w-full" />
        </Panel>
      </div>
    </div>
  );
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="divide-y divide-clinical-border">
      <output className="absolute" aria-label="Carregando lista">
        <span className="sr-only">Carregando lista...</span>
      </output>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="grid gap-2 py-3">
          <Skeleton className="h-4 w-48 max-w-full" />
          <Skeleton className="h-3 w-28" />
        </div>
      ))}
    </div>
  );
}
