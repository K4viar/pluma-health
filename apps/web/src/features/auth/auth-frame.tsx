import { PlumaMark, StaggerItem } from "@pluma/ui";
import type { ReactNode } from "react";
import { DesktopWindowStrip } from "../../components/desktop-window-chrome";
import { Panel } from "../../components/ui/primitives";

/**
 * The one frame for vault gate, login, setup and pairing: same width and
 * header from the first gate screen to the login, brand stated once.
 */
export function AuthFrame({
  icon,
  title,
  subtitle,
  stagger = false,
  children,
}: {
  icon?: ReactNode;
  title: string;
  subtitle?: string;
  /** First-use presentation only (#22); login and work screens stay dry. */
  stagger?: boolean;
  children: ReactNode;
}) {
  const wrap = (index: number, node: ReactNode) =>
    stagger ? <StaggerItem index={index}>{node}</StaggerItem> : node;
  return (
    <main className="flex min-h-dvh items-center justify-center bg-clinical-bg px-4 py-12 text-clinical-text">
      <DesktopWindowStrip />
      <div className="w-full max-w-md">
        {wrap(
          0,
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
          </div>,
        )}
        {wrap(
          1,
          <Panel className="p-4 sm:p-5">
            <div className="mb-4 flex items-start gap-3 border-b border-clinical-border pb-3.5">
              {icon ? (
                <span className="inline-grid size-10 shrink-0 place-items-center rounded-md border border-clinical-border bg-clinical-surface-subtle text-clinical-primary">
                  {icon}
                </span>
              ) : null}
              <div className="min-w-0">
                <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text">
                  {title}
                </h1>
                {subtitle ? <p className="mt-1 text-sm text-clinical-muted">{subtitle}</p> : null}
              </div>
            </div>
            {children}
          </Panel>,
        )}
      </div>
    </main>
  );
}
