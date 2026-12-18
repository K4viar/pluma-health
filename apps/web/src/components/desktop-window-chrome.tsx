import { PlumaMark } from "@pluma/ui";
import type { MouseEvent } from "react";

interface DesktopWindowBridge {
  readonly platform: string;
  readonly chrome: "overlay" | "inset";
  readonly isRemote: boolean;
  readonly openMenu: (position?: { readonly x?: number; readonly y?: number }) => Promise<void>;
}

declare global {
  interface Window {
    plumaWindow?: DesktopWindowBridge;
  }
}

export function getDesktopWindow(): DesktopWindowBridge | undefined {
  return typeof window !== "undefined" ? window.plumaWindow : undefined;
}

function openDesktopMenuFromElement(event: MouseEvent<HTMLElement>): void {
  const bridge = getDesktopWindow();
  if (!bridge) return;
  const rect = event.currentTarget.getBoundingClientRect();
  void bridge.openMenu({ x: rect.left, y: rect.bottom + 4 });
}

export function DesktopMenuTrigger({
  compact = false,
  className = "",
}: {
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const bridge = getDesktopWindow();
  if (bridge?.chrome !== "overlay") return null;
  return (
    <button
      type="button"
      aria-label="Menu do aplicativo"
      title="Menu do Pluma Health (Alt)"
      onClick={openDesktopMenuFromElement}
      className={`desktop-no-drag grid size-7 shrink-0 cursor-pointer place-items-center rounded-md border border-clinical-border bg-clinical-surface transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-clinical-primary ${className}`}
    >
      <PlumaMark size={compact ? 18 : 20} />
    </button>
  );
}

export function DesktopRemoteBadge() {
  const bridge = getDesktopWindow();
  if (!bridge?.isRemote) return null;
  return (
    <span className="shrink-0 rounded border border-clinical-border bg-clinical-surface-subtle px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium tracking-[0.06em] text-clinical-muted uppercase">
      Remoto
    </span>
  );
}

export function DesktopWindowStrip() {
  const bridge = getDesktopWindow();
  if (!bridge) return null;
  return (
    <div className="desktop-drag desktop-strip no-print fixed inset-x-0 top-0 z-20 flex h-11 items-center gap-2">
      <DesktopMenuTrigger compact />
      <DesktopRemoteBadge />
    </div>
  );
}

export function DesktopResizeEdge() {
  const bridge = getDesktopWindow();
  if (!bridge) return null;
  return <div aria-hidden="true" className="desktop-resize-top no-print" />;
}
