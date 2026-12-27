import { inactivityWarningDelayMs } from "@pluma/client-runtime/session-lock";
import { unconfirmedWriteReconnectNotice } from "@pluma/client-runtime/connection";
import { withAsyncCleanup } from "../lib/async-cleanup";
import type { Role } from "@pluma/contracts/permissions";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  ArcRings,
  Avatar,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  PerformanceModeProvider,
  PlumaMark,
  ToastProvider,
  TooltipProvider,
  usePerformanceMode,
  useToast,
} from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Calculator,
  KeyRound,
  LayoutDashboard,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  ChevronsUpDown,
  ChevronDown,
  Gauge,
  Settings,
  Users,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { WebSocketProvider } from "../features/websocket";
import {
  clearPrivateClientState,
  pausePrivateAccess,
  resumePrivateAccess,
  useAccessScope,
} from "../lib/access-scope";
import {
  clearVaultLockError,
  getVaultLockError,
  recordVaultLockError,
  subscribeVaultLockError,
} from "../lib/vault-lock-feedback";
import { getSession, lockSession, queryKeys } from "../lib/api";
import { nativeVault } from "../lib/api/native-vault";
import { nativeKeys, vaultStatusKey } from "../lib/native-private-state";
import { resolveLoadState } from "../lib/load-state";
import { DesktopRemoteBadge, DesktopWindowStrip } from "./desktop-window-chrome";
import {
  clearPendingLockError,
  lockErrorMessage,
  runLockAction,
  subscribeLockErrors,
} from "./lock-feedback";
import { HeaderStatusBar } from "./header-status-bar";
import { Button } from "./ui/primitives";
import {
  canSeeTarget,
  CommandPalette,
  navigationGroups,
  quickCreate,
  targetHref,
  useCommandPaletteShortcut,
} from "./command-palette";
import { useDialogFocus } from "./use-dialog-focus";
import { VaultAccessGate } from "./vault-access-gate";
import { webPendingWrites } from "../lib/pending-writes";

function UnconfirmedWriteBanner() {
  const access = useAccessScope();
  const notice = useSyncExternalStore(
    webPendingWrites.subscribe,
    webPendingWrites.current,
    () => null,
  );
  if (
    !notice ||
    !access.identity ||
    (notice.identity !== null && notice.identity !== access.identity)
  ) {
    return null;
  }
  return (
    <div
      role="alert"
      className="no-print mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-clinical-warning/40 bg-clinical-warning-surface px-3 py-2 text-sm text-clinical-warning-ink"
    >
      <span>{unconfirmedWriteReconnectNotice}</span>
      <Button size="sm" variant="secondary" onClick={() => webPendingWrites.clear()}>
        Entendi, conferir prontuário
      </Button>
    </div>
  );
}

const clinicalShellVariant = { kind: "clinical" } satisfies AppShellVariant;

const publicPaths = new Set(["/login", "/setup", "/pairing"]);
const searchShortcut = "Ctrl+K";
const lockShortcut = "Ctrl+L";

function routeStageKey(pathname: string) {
  return pathname === "/settings/trash" ? "/settings" : pathname;
}

function SessionLayout() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const isPublic = publicPaths.has(pathname);
  const isMedCalcRoute = pathname === "/calculators" || pathname.startsWith("/calculators/");
  const isPrintRoute = pathname.startsWith("/print/");
  const sessionQuery = useQuery({ queryKey: queryKeys.session, queryFn: getSession });

  useEffect(() => {
    if (sessionQuery.data && !sessionQuery.data.authenticated) {
      clearPendingLockError();
    }
  }, [sessionQuery.data]);

  if (
    resolveLoadState({ isError: sessionQuery.isError, isPending: sessionQuery.isLoading }) ===
    "error"
  ) {
    return (
      <output
        className="flex min-h-screen flex-col items-center justify-center gap-3 px-4 text-center text-sm text-clinical-muted"
        aria-live="polite"
      >
        <DesktopWindowStrip />
        <span role="alert">
          Não foi possível verificar o acesso. Você não foi desconectado — tente reconectar.
        </span>
        <Button variant="secondary" onClick={() => void sessionQuery.refetch()}>
          Reconectar
        </Button>
      </output>
    );
  }

  if (sessionQuery.isLoading) {
    return (
      <output
        className="flex min-h-screen flex-col items-center justify-center gap-3 text-sm text-clinical-muted"
        aria-live="polite"
      >
        <DesktopWindowStrip />
        <ArcRings animation="work" size={28} decorative className="text-clinical-primary" />
        <span>Abrindo o Pluma Health...</span>
      </output>
    );
  }

  if (!sessionQuery.data?.authenticated && !isPublic) {
    return <Navigate to="/login" replace />;
  }

  if (sessionQuery.data?.authenticated && isPublic) {
    return <Navigate to="/" replace />;
  }

  const session = sessionQuery.data;
  if (!session) {
    return (
      <output
        className="flex min-h-screen flex-col items-center justify-center gap-3 text-sm text-clinical-muted"
        aria-live="polite"
      >
        <DesktopWindowStrip />
        <ArcRings animation="work" size={28} decorative className="text-clinical-primary" />
        <span>Abrindo o Pluma Health...</span>
      </output>
    );
  }

  if (isPublic) {
    return <Outlet />;
  }

  const role = session.user?.role ?? "viewer";
  return (
    <WebSocketProvider authenticated={session.authenticated}>
      <PerformanceModeProvider>
        <ToastProvider>
          <TooltipProvider>
            {isMedCalcRoute ? (
              <MedCalcLayout role={role} />
            ) : isPrintRoute ? (
              <PrintLayout />
            ) : (
              <Shell userName={session.user?.name ?? "Usuário"} role={role} />
            )}
          </TooltipProvider>
        </ToastProvider>
      </PerformanceModeProvider>
    </WebSocketProvider>
  );
}

export function AppShell(props: AppShellProps) {
  return (
    <PerformanceModeProvider>
      <ToastProvider>
        <TooltipProvider>
          <Shell {...props} />
        </TooltipProvider>
      </ToastProvider>
    </PerformanceModeProvider>
  );
}

/**
 * Session lock shared by the clinical shell and the MedCalc/print headers:
 * same mutation, same Ctrl+L, same inactivity auto-lock, so the reverse
 * state never disappears by route.
 */
function useSessionLock(variant: AppShellVariant) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();
  const access = useAccessScope();
  const vaultStatusQuery = useQuery({
    queryKey: vaultStatusKey(access),
    queryFn: ({ signal }) => nativeVault.status(signal),
    enabled: variant.kind === "clinical",
    retry: false,
    staleTime: 10_000,
  });
  const inactivityMinutes =
    vaultStatusQuery.data && "inactivityTimeoutMinutes" in vaultStatusQuery.data
      ? vaultStatusQuery.data.inactivityTimeoutMinutes
      : null;

  useEffect(
    () =>
      subscribeLockErrors((kind) => {
        toast({ title: lockErrorMessage(kind), tone: "danger" });
      }),
    [toast],
  );

  const { mutate: lockCurrentSession, isPending: lockingSession } = useMutation({
    mutationFn: async () => {
      const sessionKey = queryKeys.session;
      const action = variant.kind === "native" ? variant.signOut : lockSession;
      let locked = false;
      flushSync(() => {
        pausePrivateAccess();
      });
      await withAsyncCleanup(
        async () => {
          await queryClient.cancelQueries({ queryKey: ["session"] });
          await clearPrivateClientState(queryClient);
          await runLockAction("session", action);
          locked = true;
          queryClient.setQueryData(sessionKey, { authenticated: false, user: null });
          queryClient.setQueriesData(
            { queryKey: ["session"] },
            { authenticated: false, user: null },
          );
          if (variant.kind !== "native") {
            await navigate({ to: "/login", replace: true });
          }
        },
        async () => {
          resumePrivateAccess();
          if (variant.kind !== "native") {
            await queryClient.invalidateQueries({ queryKey: ["session"] });
            if (locked) {
              await queryClient.invalidateQueries({ queryKey: queryKeys.authProfiles });
            }
          }
        },
      );
    },
  });
  const triggerSessionLock = useCallback(() => {
    if (!lockingSession) lockCurrentSession();
  }, [lockingSession, lockCurrentSession]);

  useEffect(() => {
    if (variant.kind !== "clinical") return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "l"
      ) {
        event.preventDefault();
        triggerSessionLock();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [variant.kind, triggerSessionLock]);

  useEffect(() => {
    if (variant.kind !== "clinical" || !inactivityMinutes) return undefined;
    const timeoutMs = inactivityMinutes * 60_000;
    const warningDelayMs = inactivityWarningDelayMs(inactivityMinutes);
    let dismissWarning: (() => void) | undefined;
    let warningTimer: number | undefined;
    let timer: number;
    const clearWarning = () => {
      dismissWarning?.();
      dismissWarning = undefined;
    };
    function schedule() {
      timer = window.setTimeout(() => {
        clearWarning();
        triggerSessionLock();
      }, timeoutMs);
      if (warningDelayMs !== null) {
        warningTimer = window.setTimeout(() => {
          // Non-interruptive: a persistent toast (role=status, no focus
          // steal) one minute before the lock. Any activity — including
          // the action itself — extends the session and removes it.
          dismissWarning = toast({
            title: "A sessão será bloqueada em 1 minuto",
            description:
              "Bloqueio automático por inatividade. Qualquer atividade mantém a sessão aberta.",
            tone: "warning",
            persistent: true,
            action: { label: "Manter sessão ativa", onClick: reset },
          });
        }, warningDelayMs);
      }
    }
    function reset() {
      window.clearTimeout(timer);
      if (warningTimer !== undefined) window.clearTimeout(warningTimer);
      clearWarning();
      schedule();
    }
    schedule();
    const events: ReadonlyArray<keyof WindowEventMap> = [
      "pointerdown",
      "keydown",
      "mousemove",
      "scroll",
      "touchstart",
    ];
    for (const name of events) window.addEventListener(name, reset, { passive: true });
    return () => {
      window.clearTimeout(timer);
      if (warningTimer !== undefined) window.clearTimeout(warningTimer);
      clearWarning();
      for (const name of events) window.removeEventListener(name, reset);
    };
  }, [variant.kind, inactivityMinutes, triggerSessionLock, toast]);

  return { triggerSessionLock, lockingSession, inactivityMinutes, vaultStatusQuery };
}

function Shell({ userName, role, variant = clinicalShellVariant }: AppShellProps) {
  const queryClient = useQueryClient();
  const pathname = useLocation({ select: (location) => location.pathname });
  const [collapsed, setCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const clinical = variant.kind === "clinical";
  useCommandPaletteShortcut(clinical ? pathname : null, role, openPalette);
  const [helpOpen, setHelpOpen] = useState(false);
  const showHelp = useCallback(() => setHelpOpen(true), []);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const { triggerSessionLock, lockingSession, inactivityMinutes, vaultStatusQuery } =
    useSessionLock(variant);

  const { toast } = useToast();
  const persistedVaultLockFailure = useSyncExternalStore(
    subscribeVaultLockError,
    getVaultLockError,
    () => null,
  );
  useEffect(() => {
    if (persistedVaultLockFailure?.source !== "shell") return;
    toast({
      title: "Não foi possível trancar o cofre. Ele continua aberto; tente novamente.",
      tone: "danger",
    });
    clearVaultLockError();
  }, [persistedVaultLockFailure, toast]);

  const lockVaultMutation = useMutation({
    mutationFn: async () => {
      clearVaultLockError();
      flushSync(() => {
        pausePrivateAccess();
      });
      await withAsyncCleanup(
        async () => {
          await queryClient.cancelQueries({ queryKey: ["session"] });
          await queryClient.cancelQueries({ queryKey: nativeKeys.status });
          await clearPrivateClientState(queryClient);
          try {
            await nativeVault.lock();
            clearVaultLockError();
          } catch (error) {
            recordVaultLockError(error, "shell");
            throw error;
          }
          queryClient.removeQueries({ queryKey: ["session"] });
        },
        async () => {
          await withAsyncCleanup(
            async () => {
              await queryClient.cancelQueries({ queryKey: nativeKeys.status });
              await queryClient.invalidateQueries({ queryKey: nativeKeys.status });
            },
            () => resumePrivateAccess(),
          );
        },
      );
    },
  });

  useEffect(() => {
    if (!mobileNavOpen) return undefined;
    const desktop = window.matchMedia("(min-width: 48rem)");
    const closeOnDesktop = () => {
      if (desktop.matches) setMobileNavOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [mobileNavOpen]);

  const canManageVault = variant.kind === "clinical" && roleHasPermission(role, "settings:manage");
  const canLockVault = canManageVault && vaultStatusQuery.data?.managed !== true;
  const canUseAssistant = clinical && roleHasPermission(role, "clinical:write");

  const contextLabel = [
    ...(clinical ? navigationGroups.flatMap((group) => group.links) : nativeLinks),
  ]
    .filter(({ to }) => to === pathname || (to !== "/" && pathname.startsWith(to + "/")))
    .toSorted((first, second) => second.to.length - first.to.length)[0]?.label;
  const lockVault = () => lockVaultMutation.mutate();
  const sidebar = (compact: boolean, onNavigate?: () => void) => (
    <SidebarContents
      role={role}
      userName={userName}
      native={!clinical}
      collapsed={compact}
      onNavigate={onNavigate}
      onLockVault={canLockVault ? lockVault : undefined}
      lockingVault={lockVaultMutation.isPending}
    />
  );

  return (
    <div className="min-h-screen bg-clinical-bg text-[length:var(--font-size-ui)] text-clinical-text">
      <aside
        className={`no-print fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-clinical-border bg-clinical-bg transition-[width] duration-[var(--motion-duration-normal)] ease-standard md:flex ${collapsed ? "w-14" : "w-56"}`}
      >
        <div
          className={`desktop-drag desktop-focus-dim flex h-11 shrink-0 items-center overflow-hidden border-b border-clinical-border ${collapsed ? "justify-center" : "gap-2 px-2.5"}`}
        >
          {collapsed ? null : (
            <>
              <Brand />
            </>
          )}
          <Button
            size="icon"
            variant="ghost"
            aria-label={collapsed ? "Expandir barra lateral" : "Recolher barra lateral"}
            title={collapsed ? "Expandir barra lateral" : "Recolher barra lateral"}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </Button>
        </div>
        {sidebar(collapsed)}
      </aside>

      <div
        className={`min-w-0 overflow-x-clip md:transition-[padding] md:duration-[var(--motion-duration-normal)] md:ease-standard ${collapsed ? "md:pl-14" : "md:pl-56"}`}
      >
        <header
          id="app-header"
          className="desktop-drag desktop-header-inset desktop-focus-dim no-print sticky top-0 z-10 flex h-11 items-center justify-between gap-2 border-b border-clinical-border bg-clinical-bg/92 px-[var(--layout-page-gutter)] backdrop-blur-sm md:gap-2.5"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <Button
              className="shrink-0 md:hidden"
              size="icon"
              variant="ghost"
              aria-controls={mobileNavOpen ? "mobile-navigation" : undefined}
              aria-expanded={mobileNavOpen}
              aria-label="Abrir navegação"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu size={18} />
            </Button>
            {clinical ? (
              <button
                type="button"
                className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-2 rounded-md border border-clinical-border bg-clinical-surface px-2.5 text-sm text-clinical-muted hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
                aria-keyshortcuts="Control+k"
                title={`Buscar (${searchShortcut})`}
                onClick={openPalette}
              >
                <Search size={15} aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">Buscar</span>
                <kbd className="hidden text-[10px] lg:inline">{searchShortcut}</kbd>
              </button>
            ) : null}
            <p className="truncate text-[length:var(--font-size-ui)] font-medium tracking-[-0.01em] text-clinical-muted">
              {contextLabel ?? "Pluma Health"}
            </p>
            <DesktopRemoteBadge />
          </div>

          <HeaderStatusBar
            clinical={clinical}
            nativeActions={variant.kind === "native" ? variant.actions : undefined}
            canUseAssistant={canUseAssistant}
            canMintToken={canManageVault}
            helpOpen={helpOpen}
            inactivityMinutes={inactivityMinutes}
            lockingSession={lockingSession}
            onShowHelp={showHelp}
            onLockSession={triggerSessionLock}
          />
        </header>
        <main className="px-[var(--layout-page-gutter)] py-2.5 md:py-3">
          <UnconfirmedWriteBanner />
          <div key={routeStageKey(pathname)} className="app-route-enter">
            <Outlet />
          </div>
        </main>
      </div>
      {mobileNavOpen ? (
        <MobileNavigation onClose={() => setMobileNavOpen(false)}>
          {sidebar(false, () => setMobileNavOpen(false))}
        </MobileNavigation>
      ) : null}
      {clinical && helpOpen ? <HelpDialog onClose={() => setHelpOpen(false)} /> : null}
      {clinical && paletteOpen ? (
        <CommandPalette role={role} onClose={() => setPaletteOpen(false)} />
      ) : null}
    </div>
  );
}

const nativeLinks = [
  { to: "/vault/patients", icon: Users, label: "Pacientes" },
  { to: "/calculators", icon: Calculator, label: "Calculadoras" },
  { to: "/vault/settings", icon: Settings, label: "Cofre" },
  { to: "/", icon: LayoutDashboard, label: "Painel clínico" },
];

function Brand() {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="grid size-7 shrink-0 place-items-center rounded-md border border-clinical-border bg-clinical-surface">
        <PlumaMark size={20} />
      </span>
      <span className="translate-y-[0.5px] truncate font-serif text-[17px] leading-none font-medium tracking-[-0.025em] text-clinical-text">
        Pluma Health
      </span>
    </div>
  );
}

function SidebarContents({
  role,
  userName,
  native,
  collapsed,
  onNavigate,
  onLockVault,
  lockingVault,
}: {
  role: Role;
  userName: string;
  native: boolean;
  collapsed: boolean;
  onNavigate?: (() => void) | undefined;
  onLockVault?: (() => void) | undefined;
  lockingVault: boolean;
}) {
  const navigate = useNavigate();
  const performance = usePerformanceMode();
  const items = quickCreate.filter((item) => canSeeTarget(role, item));
  const groups = (native ? [{ label: "Cofre", links: nativeLinks }] : navigationGroups)
    .map((group) => ({ ...group, links: group.links.filter((link) => canSeeTarget(role, link)) }))
    .filter((group) => group.links.length > 0);

  return (
    <>
      {native || !items.length ? null : (
        <div className={`grid shrink-0 gap-1.5 py-2 ${collapsed ? "px-1.5" : "px-2.5"}`}>
          {items.length ? (
            <DropdownMenu
              label="Novo"
              trigger={
                <>
                  <Plus size={17} aria-hidden="true" />
                  {collapsed ? null : (
                    <>
                      <span>Novo</span>
                      <ChevronDown
                        size={14}
                        className="ml-auto transition-transform duration-[var(--motion-duration-fast)] group-aria-expanded:rotate-180"
                        aria-hidden="true"
                      />
                    </>
                  )}
                </>
              }
              triggerClassName={`btn-primary btn-tactile flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-md text-[length:var(--font-size-ui)] font-medium lg:min-h-8 ${collapsed ? "justify-center" : "px-3"}`}
            >
              {items.map((item) => (
                <DropdownMenuItem
                  key={item.label}
                  onClick={() => {
                    onNavigate?.();
                    void navigate({ href: targetHref(item) });
                  }}
                >
                  <item.icon size={16} aria-hidden="true" /> {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenu>
          ) : null}
        </div>
      )}

      <nav
        className={`min-h-0 flex-1 space-y-2 overflow-x-hidden overflow-y-auto py-1 ${collapsed ? "px-1.5" : "px-2"}`}
        aria-label="Navegação principal"
      >
        {groups.map(({ label, links }) => (
          <div key={label || "principal"} className="grid gap-0.5">
            {label ? (
              collapsed ? (
                <span className="mx-2 mb-1 border-t border-clinical-border" />
              ) : (
                <p className="px-2 pt-1.5 pb-0.5 font-mono text-[10px] font-medium tracking-[0.12em] text-clinical-muted uppercase">
                  {label}
                </p>
              )
            ) : null}
            {links.map(({ to, label: labelLocal, icon: Icon }) => (
              <Link
                key={to}
                to={to}
                activeOptions={{ exact: to === "/", includeSearch: false }}
                aria-label={collapsed ? labelLocal : undefined}
                title={collapsed ? labelLocal : undefined}
                className={`flex min-h-10 items-center gap-2 rounded-md border border-transparent text-[length:var(--font-size-ui)] font-medium text-clinical-muted transition-[background-color,border-color,color,transform] duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle hover:text-clinical-text active:scale-[0.985] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-clinical-primary lg:min-h-8 [&.active]:border-clinical-border [&.active]:bg-clinical-surface [&.active]:text-clinical-primary [&.active]:soft-shadow ${collapsed ? "justify-center" : "px-2"}`}
                onClick={onNavigate}
              >
                <Icon size={15} aria-hidden="true" className="shrink-0" />
                {collapsed ? null : labelLocal}
              </Link>
            ))}
          </div>
        ))}
      </nav>

      <div
        className={`shrink-0 border-t border-clinical-border py-1.5 ${collapsed ? "px-1.5" : "px-2.5"}`}
      >
        <DropdownMenu
          label={`Opções de ${userName}`}
          labelTrigger={collapsed}
          side="top"
          triggerClassName={`flex min-h-11 w-full items-center gap-2 text-left hover:bg-clinical-surface-subtle ${collapsed ? "justify-center" : "p-1.5"}`}
          trigger={
            <>
              <Avatar name={userName} />
              {collapsed ? null : (
                <>
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-sm font-semibold">{userName}</span>
                    <span className="truncate text-xs text-clinical-muted">{roleLabel(role)}</span>
                  </span>
                  <ChevronsUpDown
                    aria-hidden="true"
                    size={15}
                    className="shrink-0 text-clinical-muted"
                  />
                </>
              )}
            </>
          }
        >
          <DropdownMenuItem onClick={() => performance.setEnabled(!performance.enabled)}>
            <Gauge size={16} aria-hidden="true" />{" "}
            {performance.enabled ? "Desativar modo performance" : "Ativar modo performance"}
          </DropdownMenuItem>
          {onLockVault ? <DropdownMenuSeparator /> : null}
          {onLockVault ? (
            <DropdownMenuItem disabled={lockingVault} onClick={onLockVault}>
              <KeyRound size={16} aria-hidden="true" />{" "}
              {lockingVault ? "Trancando cofre…" : "Trancar cofre"}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenu>
      </div>
    </>
  );
}

function MobileNavigation({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useDialogFocus(dialogRef, onClose, true, true);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeOnDesktop = () => {
      if (desktop.matches) onClose();
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [onClose]);
  return (
    <dialog
      ref={dialogRef}
      id="mobile-navigation"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="app-drawer app-drawer-left no-print inset-y-0 right-auto left-0 m-0 flex h-dvh max-h-none w-[min(88vw,320px)] flex-col border-0 border-r border-clinical-border bg-clinical-surface p-0 text-clinical-text shadow-xl backdrop:bg-clinical-bg/75 md:hidden"
    >
      <div className="desktop-drag flex h-11 shrink-0 items-center justify-between gap-3 border-b border-clinical-border px-3">
        <h2 id={titleId} className="sr-only" data-dialog-initial-focus tabIndex={-1}>
          Navegação
        </h2>
        <Brand />
        <Button size="icon" variant="ghost" aria-label="Fechar navegação" onClick={onClose}>
          <X size={20} />
        </Button>
      </div>
      {children}
    </dialog>
  );
}

function HelpDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useDialogFocus(dialogRef, onClose);

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="m-auto w-[calc(100%-2rem)] border border-clinical-border text-clinical-text backdrop:bg-clinical-bg/75 max-h-[calc(100dvh-2rem)] max-w-2xl overflow-auto overscroll-contain rounded-2xl bg-clinical-surface-elevated p-5 shadow-xl"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2
            id={titleId}
            className="text-lg font-semibold text-clinical-text"
            data-dialog-initial-focus
            tabIndex={-1}
          >
            Ajuda e atalhos
          </h2>
        </div>
        <Button variant="ghost" onClick={onClose}>
          Fechar
        </Button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <HelpGroup
          title="Atalhos"
          items={[
            `${lockShortcut} bloqueia a sessão atual`,
            "Ctrl+S salva a evolução ou documento adicional aberto",
            `${searchShortcut} abre a busca global, o comando rápido no prontuário ou a busca de calculadoras`,
            "Ctrl+Shift+K abre a busca global de pacientes e telas em qualquer página",
            "Esc fecha painéis abertos",
            "Alt+N abre a aba Consulta no prontuário",
            "Alt+P abre a aba Receitas",
            "Alt+E abre a aba Exames",
            "Alt+A abre a aba Atestados",
          ]}
        />

        <HelpGroup
          title="Macros e comandos"
          items={[
            "/ abre comandos rápidos e variáveis clínicas no editor",
            "; abre autocomplete de macros (personalizáveis em Macros)",
            ";id, ;motivo, ;ef e ;conduta são atalhos padrão",
          ]}
        />

        <HelpGroup
          title="Consulta"
          items={[
            "Modelos iniciam a nota clínica estruturada",
            "Tabelas têm barra contextual para editar linhas e colunas",
            "Use listas de tarefas e insira links pelo popover",
            "Microfone insere ditado quando disponível",
            "Estruturar a nota pede confirmação antes de alterar o texto",
            "Preferências do editor ajustam a leitura e o modo foco amplia a área de escrita",
            "Imprimir/PDF usa saída local do navegador",
          ]}
        />

        <HelpGroup
          title="Privacidade"
          items={[
            "Banco local permanece criptografado",
            `${lockShortcut} encerra sua sessão sem derrubar o cofre`,
            "Trancar o cofre fecha o banco local e apaga a chave da memória",
            "Auditoria registra ações principais",
          ]}
        />
      </div>
    </dialog>
  );
}

function roleLabel(role: Role): string {
  return {
    admin: "Administrador",
    clinician: "Médico/Clínico",
    viewer: "Somente leitura",
    reception: "Recepção",
  }[role];
}

function HelpGroup({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="rounded-md border border-clinical-border p-3">
      <h3 className="mb-2 text-sm font-semibold text-clinical-text">{title}</h3>
      <ul className="grid list-disc gap-1.5 pl-4 text-sm leading-relaxed text-clinical-muted">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

type AppShellVariant =
  { kind: "clinical" } | { kind: "native"; signOut: () => Promise<void>; actions: ReactNode };
type AppShellProps = {
  userName: string;
  role: Role;
  variant?: AppShellVariant;
};

export function RootLayout() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const access = useAccessScope();
  if (pathname === "/vault" || pathname.startsWith("/vault/")) return <Outlet />;
  return (
    <VaultAccessGate>
      <SessionLayout key={access.epoch} />
    </VaultAccessGate>
  );
}

function BackToChartLink() {
  return (
    <Link
      to="/"
      className="btn-tactile inline-flex min-h-9 items-center gap-2 rounded-md text-sm font-medium text-clinical-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
    >
      <span className="grid size-6 shrink-0 place-items-center rounded-sm border border-clinical-border bg-clinical-surface">
        <PlumaMark size={17} />
      </span>
      Voltar ao prontuário
    </Link>
  );
}

function MedCalcLayout({ role }: { role: Role }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  useCommandPaletteShortcut(pathname, role, openPalette);
  const { triggerSessionLock, lockingSession, inactivityMinutes } =
    useSessionLock(clinicalShellVariant);

  return (
    <div className="min-h-screen bg-clinical-bg text-[length:var(--font-size-ui)] text-clinical-text">
      <header className="desktop-drag desktop-header-inset desktop-focus-dim no-print sticky top-0 z-10 min-h-11 border-b border-clinical-border bg-clinical-bg/92 px-[var(--layout-page-gutter)] backdrop-blur-sm">
        <div className="mx-auto flex min-h-11 max-w-6xl flex-wrap items-center justify-between gap-2 py-1">
          <div className="flex min-w-0 items-center gap-2">
            <BackToChartLink />
            <DesktopRemoteBadge />
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Buscar"
              title={`Buscar (${searchShortcut})`}
              onClick={openPalette}
            >
              <Search size={17} />
            </Button>
            <HeaderStatusBar
              minimal
              clinical
              canUseAssistant={false}
              canMintToken={false}
              helpOpen={false}
              inactivityMinutes={inactivityMinutes}
              lockingSession={lockingSession}
              onShowHelp={() => undefined}
              onLockSession={triggerSessionLock}
            />
          </div>
        </div>
      </header>
      <main className="px-[var(--layout-page-gutter)] py-3 md:py-3.5">
        <UnconfirmedWriteBanner />
        <div key={routeStageKey(pathname)} className="app-route-enter">
          <Outlet />
        </div>
      </main>
      {paletteOpen ? <CommandPalette role={role} onClose={() => setPaletteOpen(false)} /> : null}
    </div>
  );
}

function PrintLayout() {
  const { triggerSessionLock, lockingSession, inactivityMinutes } =
    useSessionLock(clinicalShellVariant);
  return (
    <div className="min-h-screen bg-clinical-bg text-[length:var(--font-size-ui)] text-clinical-text">
      <header className="desktop-drag desktop-header-inset desktop-focus-dim no-print sticky top-0 z-10 min-h-11 border-b border-clinical-border bg-clinical-bg/92 px-[var(--layout-page-gutter)] backdrop-blur-sm">
        <div className="mx-auto flex min-h-11 max-w-6xl items-center justify-between gap-2 py-1">
          <div className="flex min-w-0 items-center gap-2">
            <BackToChartLink />
            <DesktopRemoteBadge />
          </div>
          <HeaderStatusBar
            minimal
            clinical
            canUseAssistant={false}
            canMintToken={false}
            helpOpen={false}
            inactivityMinutes={inactivityMinutes}
            lockingSession={lockingSession}
            onShowHelp={() => undefined}
            onLockSession={triggerSessionLock}
          />
        </div>
      </header>
      <main className="px-[var(--layout-page-gutter)] py-4 print:p-0">
        <UnconfirmedWriteBanner />
        <Outlet />
      </main>
    </div>
  );
}
