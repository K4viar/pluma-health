interface DesktopWindowBridge {
  readonly platform: string;
  readonly chrome: "overlay" | "inset";
  readonly isRemote: boolean;
  readonly openLocalDataCleanup?: () => Promise<void>;
}

declare global {
  interface Window {
    plumaWindow?: DesktopWindowBridge;
  }
}

export function getDesktopWindow(): DesktopWindowBridge | undefined {
  return typeof window !== "undefined" ? window.plumaWindow : undefined;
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
      <DesktopRemoteBadge />
    </div>
  );
}

export function DesktopResizeEdge() {
  const bridge = getDesktopWindow();
  if (!bridge) return null;
  return <div aria-hidden="true" className="desktop-resize-top no-print" />;
}
