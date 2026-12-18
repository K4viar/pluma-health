import { PlumaMark } from "@pluma/ui";
import { DesktopWindowStrip } from "../../components/desktop-window-chrome";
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
    <main className="flex min-h-dvh items-center justify-center bg-clinical-bg px-4 py-12 text-clinical-text">
      <DesktopWindowStrip />
      <div className="w-full max-w-md">
        <div className="mb-3 flex items-center justify-between px-0.5">
          <div className="flex items-center gap-2">
            <span className="grid size-7 place-items-center rounded-md border border-clinical-border bg-clinical-surface">
              <PlumaMark size={21} />
            </span>
            <span className="font-serif text-[18px] leading-none font-medium tracking-[-0.025em] text-clinical-text">
              Pluma Health
            </span>
          </div>
          <span className="font-mono text-[10px] tracking-[0.12em] text-clinical-muted uppercase">
            Cofre Local
          </span>
        </div>
        <Panel className="p-4 sm:p-5">
          <div className="mb-4 flex items-start gap-3 border-b border-clinical-border pb-3.5">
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
