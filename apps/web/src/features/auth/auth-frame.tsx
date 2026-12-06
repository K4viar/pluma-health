import { PlumaMark } from "@medsuite/ui";
import { Panel } from "../../components/ui/primitives";

export function AuthFrame({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-clinical-bg p-4 text-clinical-text">
      <div className="w-full max-w-md">
        <div className="mb-4 flex items-center justify-between px-0.5">
          <div className="flex items-center gap-2.5">
            <span className="grid size-7 place-items-center rounded-md bg-clinical-primary text-clinical-primary-foreground">
              <PlumaMark size={18} />
            </span>
            <span className="font-serif text-[18px] leading-none font-medium tracking-[-0.025em] text-clinical-text">
              Pluma Health
            </span>
          </div>
          <span className="font-mono text-[10px] tracking-[0.12em] text-clinical-muted uppercase">
            PEP Local
          </span>
        </div>
        <Panel className="p-6 sm:p-7">
          <div className="mb-6 flex items-start gap-3.5 border-b border-clinical-border pb-5">
            <span className="inline-grid size-10 shrink-0 place-items-center rounded-md border border-clinical-border bg-clinical-surface-subtle text-clinical-primary">
              {icon}
            </span>
            <div className="min-w-0">
              <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text">
                {title}
              </h1>
              <p className="mt-1 text-xs text-clinical-muted">
                Pluma Health · Prontuário local criptografado
              </p>
            </div>
          </div>
          {children}
        </Panel>
      </div>
    </main>
  );
}
