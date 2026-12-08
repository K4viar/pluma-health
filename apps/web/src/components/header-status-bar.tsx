import { classifyOriginProvider } from "@medsuite/client-runtime/connection";
import type {
  AiServiceConnectionState,
  AiServiceStatusItem,
} from "@medsuite/contracts/ai/provider-config";
import { DotCircle, Popover, WaveBars } from "@medsuite/ui";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  HelpCircle,
  LockKeyhole,
  Mic,
  MicOff,
  QrCode,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useAssistantDock } from "../features/assistant/assistant-dock-context";
import { ConnectPhoneModal } from "../features/settings/connect-qr-card";
import { useWebSocketStatus } from "../features/websocket";
import { useActiveEncounterQuery } from "../lib/active-encounter-sync";
import { useAccessScope } from "../lib/access-scope";
import { getAiServicesStatus, queryKeys } from "../lib/api";
import { Badge, Button } from "./ui/primitives";

const pillBase =
  "btn-tactile btn-surface-press relative inline-flex min-h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary disabled:pointer-events-none disabled:opacity-50 md:min-h-7 md:px-2";

function webSocketStatusLabel(status: string): string {
  return (
    {
      connected: "Conectado",
      connecting: "Conectando",
      reconnecting: "Reconectando",
      disconnected: "Desconectado",
      open: "Conectado",
      closed: "Desconectado",
      idle: "Aguardando",
      resolving: "Localizando servidor",
      offline: "Sem conexão",
      "auth-error": "Sessão inválida",
      "server-error": "Servidor indisponível",
      disabled: "Desativado",
    }[status] ?? "Estado desconhecido"
  );
}

function originProviderLabel(origin: string): { label: string; tone: "green" | "blue" | "slate" } {
  const provider = classifyOriginProvider(origin);
  if (provider === "tailscale") return { label: "Tailscale", tone: "green" };
  if (provider === "lan") return { label: "Rede local (LAN)", tone: "blue" };
  if (provider === "manual") return { label: "HTTPS remoto", tone: "green" };
  return { label: "Local neste PC", tone: "slate" };
}

function currentBrowserOrigin(): string {
  return typeof window !== "undefined" ? window.location.origin : "";
}

type ConnectionTone = "connected" | "pending" | "offline";

function connectionTone(status: string, nativeMode: boolean): ConnectionTone {
  if (nativeMode || status === "connected" || status === "open") return "connected";
  if (
    status === "connecting" ||
    status === "reconnecting" ||
    status === "resolving" ||
    status === "idle"
  )
    return "pending";
  return "offline";
}

function ConnectionStatusControl({
  nativeMode,
  inactivityMinutes,
  canMintToken,
  onOpenQr,
}: {
  nativeMode: boolean;
  inactivityMinutes: number | null;
  canMintToken: boolean;
  onOpenQr: () => void;
}) {
  const ws = useWebSocketStatus();
  const statusLabel = nativeMode ? "Cofre aberto" : webSocketStatusLabel(ws.status);
  const tone = connectionTone(ws.status, nativeMode);
  const origin = currentBrowserOrigin();
  const routeMeta = origin ? originProviderLabel(origin) : null;

  const pillToneClass = {
    connected:
      "border-clinical-success/25 bg-clinical-success-surface/75 text-clinical-success-ink hover:bg-clinical-success-surface",
    pending:
      "border-clinical-warning/35 bg-clinical-warning-surface text-clinical-warning-ink hover:brightness-95",
    offline:
      "border-clinical-danger/35 bg-clinical-danger-surface text-clinical-danger-ink hover:brightness-95",
  }[tone];

  const dotClass = {
    connected: "bg-clinical-success",
    pending: "bg-clinical-warning",
    offline: "bg-clinical-danger",
  }[tone];

  return (
    <Popover
      label={`Conexão: ${statusLabel}`}
      title={`Conexão em tempo real: ${statusLabel}. Clique para ver detalhes do servidor.`}
      testId="header-connection-status"
      align="end"
      className="w-[min(20rem,calc(100vw-1.5rem))] p-0 max-sm:fixed max-sm:inset-x-3 max-sm:top-11 max-sm:w-auto"
      triggerClassName={`${pillBase} ${pillToneClass}`}
      trigger={
        <span className="inline-flex items-center gap-1.5" data-connection-state={tone}>
          {tone === "pending" ? (
            <DotCircle
              animation="ping"
              size={15}
              decorative
              className="shrink-0 text-clinical-warning"
            />
          ) : (
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dotClass}`} />
          )}
          <span className="hidden sm:inline">{statusLabel}</span>
        </span>
      }
    >
      <div className="grid gap-3 p-3.5 text-sm">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            {tone === "offline" ? (
              <WifiOff size={16} className="shrink-0 text-clinical-danger" aria-hidden="true" />
            ) : tone === "pending" ? (
              <DotCircle
                animation="ping"
                size={18}
                decorative
                className="shrink-0 text-clinical-warning"
              />
            ) : (
              <Wifi size={16} className="shrink-0 text-clinical-success" aria-hidden="true" />
            )}
            <div>
              <p className="font-semibold text-clinical-text">Conexão em tempo real</p>
              <p className="text-xs text-clinical-muted">
                {tone === "connected"
                  ? "Sincronização ativa com o servidor principal."
                  : tone === "pending"
                    ? "Estabelecendo canal em tempo real com o servidor..."
                    : "Sem comunicação em tempo real com o servidor."}
              </p>
            </div>
          </div>
          <Badge tone={tone === "connected" ? "green" : tone === "pending" ? "amber" : "red"}>
            {statusLabel}
          </Badge>
        </div>

        <div className="grid gap-1.5 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-2.5 text-xs">
          {origin ? (
            <div className="grid gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-clinical-muted">Servidor</span>
                {routeMeta ? <Badge tone={routeMeta.tone}>{routeMeta.label}</Badge> : null}
              </div>
              <p className="truncate font-mono text-[11px] text-clinical-muted">{origin}</p>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-clinical-muted">Cofre criptografado</span>
            <span className="inline-flex items-center gap-1 font-medium text-clinical-success-ink">
              <ShieldCheck size={13} aria-hidden="true" />
              Desbloqueado
            </span>
          </div>
          {inactivityMinutes ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-clinical-muted">Bloqueio automático</span>
              <span className="text-clinical-text">Após {inactivityMinutes} min inativo</span>
            </div>
          ) : null}
        </div>

        {!nativeMode ? (
          <div className="grid gap-1.5">
            {tone !== "connected" ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-popover-close
                onClick={() => void ws.renewSession(async () => {})}
              >
                <RefreshCw size={14} aria-hidden="true" />
                Reconectar agora
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-popover-close
              onClick={onOpenQr}
            >
              <QrCode size={14} aria-hidden="true" />
              {canMintToken ? "Conectar celular (QR)" : "Abrir QR de acesso"}
            </Button>
            <Link
              to="/settings"
              data-popover-close
              className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-clinical-primary hover:bg-clinical-surface-subtle focus-visible:outline-2"
            >
              <Settings size={13} aria-hidden="true" />
              Configurações e acesso local
            </Link>
          </div>
        ) : null}
      </div>
    </Popover>
  );
}

type MicrophoneVisualState = "recording" | "transitioning" | "connected" | "mode" | "idle";

function MicrophoneStatusControl({
  onMicrophoneRoute,
  canMintToken,
  onOpenQr,
}: {
  onMicrophoneRoute: boolean;
  canMintToken: boolean;
  onOpenQr: () => void;
}) {
  const navigate = useNavigate();
  const access = useAccessScope();
  const activeQuery = useActiveEncounterQuery(!access.blocked);
  const mic = activeQuery.data?.microphone ?? null;
  const focused = activeQuery.data?.focused ?? activeQuery.data?.inProgress[0] ?? null;

  const visualState: MicrophoneVisualState = mic?.recording
    ? "recording"
    : mic?.recordingPhase === "starting" || mic?.recordingPhase === "stopping"
      ? "transitioning"
      : (mic?.connectedMicrophones ?? 0) > 0
        ? "connected"
        : onMicrophoneRoute
          ? "mode"
          : "idle";

  const recorderLabel =
    mic?.recorderDevice === "mobile"
      ? "celular"
      : mic?.recorderDevice === "desktop"
        ? "computador"
        : "dispositivo conectado";

  const pillConfig = {
    recording: {
      label: "Gravando",
      badgeText: "Gravando ao vivo",
      badgeTone: "red" as const,
      pillClass:
        "border-clinical-danger/40 bg-clinical-danger-surface text-clinical-danger-ink hover:brightness-95",
      dotClass: "",
      title: `Gravando pelo ${recorderLabel}${mic ? ` · ${mic.patientName}` : ""}`,
      description: `Captação ativa pelo ${recorderLabel}${mic ? ` na consulta de ${mic.patientName}` : ""}.`,
    },
    transitioning: {
      label: mic?.recordingPhase === "stopping" ? "Salvando" : "Preparando",
      badgeText: mic?.recordingPhase === "stopping" ? "Salvando áudio" : "Preparando microfone",
      badgeTone: "amber" as const,
      pillClass:
        "border-clinical-warning/40 bg-clinical-warning-surface text-clinical-warning-ink hover:brightness-95",
      dotClass: "",
      title:
        mic?.recordingPhase === "stopping"
          ? "Finalizando gravação e salvando transcrição"
          : "Preparando microfone e transcrição",
      description:
        mic?.recordingPhase === "stopping"
          ? "Finalizando o envio de áudio e salvando a transcrição."
          : "Inicializando a captação de áudio na consulta aberta.",
    },
    connected: {
      label: "Mic pronto",
      badgeText:
        (mic?.connectedMicrophones ?? 0) > 1
          ? `${mic?.connectedMicrophones} celulares prontos`
          : "Celular conectado",
      badgeTone: "green" as const,
      pillClass:
        "border-clinical-success/35 bg-clinical-success-surface/85 text-clinical-success-ink hover:bg-clinical-success-surface",
      dotClass: "bg-clinical-success",
      title: `Celular conectado como microfone${mic ? ` · ${mic.patientName}` : ""}`,
      description: `Microfone remoto sincronizado e pronto para gravar${mic ? ` em ${mic.patientName}` : ""}.`,
    },
    mode: {
      label: "Modo mic",
      badgeText: "Modo Microfone aberto",
      badgeTone: "blue" as const,
      pillClass:
        "border-clinical-primary/35 bg-clinical-primary/10 text-clinical-primary hover:bg-clinical-primary/15",
      dotClass: "bg-clinical-primary",
      title: "Este dispositivo está na tela da Função Microfone",
      description: focused
        ? `Pronto para captar áudio na consulta de ${focused.patientName}.`
        : "Aguardando uma consulta em andamento para sincronizar.",
    },
    idle: {
      label: "Sem mic remoto",
      badgeText: "Nenhum celular conectado como microfone",
      badgeTone: "slate" as const,
      pillClass:
        "border-clinical-border bg-clinical-surface-subtle/80 text-clinical-muted hover:bg-clinical-surface-subtle hover:text-clinical-text",
      dotClass: "",
      title:
        "Nenhum microfone conectado ou gravando. Clique para conectar celular ou abrir Função Microfone.",
      description: focused
        ? `Nenhum celular conectado. Consulta aberta: ${focused.patientName}.`
        : "Nenhum celular conectado e nenhuma consulta aberta no momento.",
    },
  }[visualState];

  const targetEncounter = mic ?? focused;

  return (
    <Popover
      label={`Função Microfone: ${pillConfig.label}`}
      title={pillConfig.title}
      testId="header-microphone-status"
      align="end"
      className="w-[min(21rem,calc(100vw-1.5rem))] p-0 max-sm:fixed max-sm:inset-x-3 max-sm:top-11 max-sm:w-auto"
      triggerClassName={`${pillBase} ${pillConfig.pillClass}`}
      trigger={
        <span className="inline-flex items-center gap-1.5" data-mic-state={visualState}>
          {visualState === "idle" ? (
            <MicOff size={15} aria-hidden="true" />
          ) : visualState === "connected" ? (
            <Smartphone size={14} aria-hidden="true" />
          ) : (
            <Mic size={15} aria-hidden="true" />
          )}
          {visualState === "recording" || visualState === "transitioning" ? (
            <WaveBars
              animation={
                visualState === "recording"
                  ? "think"
                  : mic?.recordingPhase === "stopping"
                    ? "upload"
                    : "ping"
              }
              size={18}
              decorative
              className={
                visualState === "recording" ? "text-clinical-danger" : "text-clinical-warning"
              }
            />
          ) : pillConfig.dotClass ? (
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full max-sm:absolute max-sm:top-1.5 max-sm:right-1.5 ${pillConfig.dotClass}`}
            />
          ) : null}
          <span className="hidden sm:inline">{pillConfig.label}</span>
        </span>
      }
    >
      <div className="grid gap-3 p-3.5 text-sm" data-testid="header-microphone-popover">
        <div className="flex items-start justify-between gap-2">
          <p className="font-semibold text-clinical-text">Microfone da consulta</p>
          <Badge tone={pillConfig.badgeTone}>{pillConfig.badgeText}</Badge>
        </div>

        <p className="text-xs text-clinical-muted">{pillConfig.description}</p>

        {targetEncounter ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-clinical-border bg-clinical-surface-subtle px-2.5 py-2 text-xs">
            <div className="min-w-0">
              <p className="text-[11px] text-clinical-muted">Consulta vinculada</p>
              <p className="truncate font-semibold text-clinical-text">
                {targetEncounter.patientName}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-popover-close
              onClick={() =>
                void navigate({
                  to: "/patients/$patientId",
                  params: { patientId: targetEncounter.patientId },
                  search: { tab: "consulta", encounterId: targetEncounter.encounterId },
                })
              }
            >
              Abrir consulta
            </Button>
          </div>
        ) : null}

        <div className="grid gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={onMicrophoneRoute ? "secondary" : "primary"}
            data-popover-close
            data-testid="header-open-microphone-mode"
            onClick={() => void navigate({ to: "/microphone" })}
          >
            <Mic size={14} aria-hidden="true" />
            {onMicrophoneRoute
              ? "Tela da Função Microfone ativa"
              : "Usar este aparelho como microfone"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            data-popover-close
            data-testid="header-connect-phone-qr"
            onClick={onOpenQr}
          >
            <QrCode size={14} aria-hidden="true" />
            {canMintToken ? "Conectar celular via QR Code" : "Mostrar QR de acesso"}
          </Button>
        </div>
      </div>
    </Popover>
  );
}

type AiOverallState = "ready" | "partial" | "offline" | "unconfigured";

const serviceStateMeta: Record<
  AiServiceConnectionState,
  { label: string; dotClass: string; textClass: string }
> = {
  connected: {
    label: "Conectado",
    dotClass: "bg-clinical-success",
    textClass: "text-clinical-success-ink",
  },
  configured: {
    label: "Cloud ZDR",
    dotClass: "bg-clinical-info",
    textClass: "text-clinical-info-ink",
  },
  disconnected: {
    label: "Offline",
    dotClass: "bg-clinical-danger",
    textClass: "text-clinical-danger-ink",
  },
  unconfigured: {
    label: "Sem provedor",
    dotClass: "bg-clinical-muted/40",
    textClass: "text-clinical-muted",
  },
};

function summarizeAiState(services: readonly AiServiceStatusItem[] | undefined): {
  overall: AiOverallState;
  activeCount: number;
  disconnectedCount: number;
  totalCount: number;
} {
  if (!services?.length) {
    return { overall: "unconfigured", activeCount: 0, disconnectedCount: 0, totalCount: 0 };
  }
  const activeCount = services.filter(
    (item) => item.state === "connected" || item.state === "configured",
  ).length;
  const disconnectedCount = services.filter((item) => item.state === "disconnected").length;
  if (disconnectedCount > 0 && activeCount === 0) {
    return { overall: "offline", activeCount, disconnectedCount, totalCount: services.length };
  }
  if (disconnectedCount > 0) {
    return { overall: "partial", activeCount, disconnectedCount, totalCount: services.length };
  }
  if (activeCount > 0) {
    return { overall: "ready", activeCount, disconnectedCount, totalCount: services.length };
  }
  return { overall: "unconfigured", activeCount, disconnectedCount, totalCount: services.length };
}

function AiServicesHeaderControl() {
  const navigate = useNavigate();
  const { state, toggle } = useAssistantDock();
  const access = useAccessScope();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const panelId = useId();
  const [hoverOpen, setHoverOpen] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const open = hoverOpen || pinnedOpen;

  const statusQuery = useQuery({
    queryKey: queryKeys.aiServicesStatus,
    queryFn: getAiServicesStatus,
    enabled: !access.blocked,
    staleTime: 30_000,
    retry: false,
  });

  const cancelCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeAll = useCallback(() => {
    cancelCloseTimer();
    setHoverOpen(false);
    setPinnedOpen(false);
  }, [cancelCloseTimer]);

  useEffect(() => () => cancelCloseTimer(), [cancelCloseTimer]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapperRef.current?.contains(event.target)) {
        closeAll();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeAll();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, closeAll]);

  const services = statusQuery.data?.services;
  const summary = summarizeAiState(services);
  const dockOpen = state.mode === "open";

  const triggerToneClass = dockOpen
    ? "border-clinical-primary/40 bg-clinical-primary/12 text-clinical-primary hover:bg-clinical-primary/16"
    : summary.overall === "offline"
      ? "border-clinical-danger/35 bg-clinical-danger-surface/60 text-clinical-danger-ink hover:bg-clinical-danger-surface"
      : summary.overall === "partial"
        ? "border-clinical-warning/35 bg-clinical-warning-surface/70 text-clinical-warning-ink hover:bg-clinical-warning-surface"
        : "border-clinical-border bg-clinical-surface text-clinical-text hover:bg-clinical-surface-subtle";

  const dotClass =
    summary.overall === "ready"
      ? "bg-clinical-success"
      : summary.overall === "partial"
        ? "bg-clinical-warning"
        : summary.overall === "offline"
          ? "bg-clinical-danger"
          : "bg-clinical-muted/50";

  const summaryBadgeText =
    summary.activeCount > 0
      ? `${summary.activeCount}/${summary.totalCount} ativos`
      : summary.disconnectedCount > 0
        ? `${summary.disconnectedCount} offline`
        : "Nenhum ativo";

  const summaryBadgeTone: "green" | "amber" | "red" | "slate" =
    summary.overall === "ready"
      ? "green"
      : summary.overall === "partial"
        ? "amber"
        : summary.overall === "offline"
          ? "red"
          : "slate";

  const handleMouseEnter = () => {
    cancelCloseTimer();
    setHoverOpen(true);
    if (statusQuery.isStale && !statusQuery.isFetching) {
      void statusQuery.refetch();
    }
  };

  const handleMouseLeave = () => {
    cancelCloseTimer();
    if (pinnedOpen) return;
    closeTimerRef.current = window.setTimeout(() => {
      setHoverOpen(false);
    }, 180);
  };

  return (
    <div
      ref={wrapperRef}
      className="relative"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        type="button"
        data-testid="header-assistant-status"
        data-ai-state={summary.overall}
        aria-label="Serviços de IA"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          cancelCloseTimer();
          setPinnedOpen((current) => {
            const next = !current;
            setHoverOpen(next);
            if (next && statusQuery.isStale && !statusQuery.isFetching) {
              void statusQuery.refetch();
            }
            return next;
          });
        }}
        className={`${pillBase} size-8 px-0 md:size-7 md:px-0 ${triggerToneClass}`}
      >
        <Sparkles size={15} aria-hidden="true" />
        <span
          aria-hidden="true"
          className={`absolute top-1 right-1 size-1.5 rounded-full ${dotClass}`}
        />
      </button>

      {open ? (
        <div className="absolute top-full right-0 z-30 pt-1.5 max-sm:fixed max-sm:inset-x-3 max-sm:top-11 max-sm:right-3 max-sm:pt-0">
          <section
            id={panelId}
            aria-label="Serviços de IA"
            data-testid="header-ai-services-popover"
            className="app-popover origin-top-right w-[min(22.5rem,calc(100vw-1.5rem))] overflow-hidden rounded-lg border border-clinical-border bg-clinical-surface-elevated text-clinical-text shadow-md max-sm:w-auto"
          >
            <div className="flex items-center justify-between gap-2 border-b border-clinical-border px-3 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <p className="text-xs font-semibold text-clinical-text">Serviços de IA</p>
                <Badge tone={summaryBadgeTone}>{summaryBadgeText}</Badge>
              </div>
              <button
                type="button"
                aria-label="Atualizar status dos provedores de IA"
                title="Verificar provedores agora"
                disabled={statusQuery.isFetching}
                onClick={() => void statusQuery.refetch()}
                className="inline-flex size-6 items-center justify-center rounded-md text-clinical-muted transition-colors hover:bg-clinical-surface-subtle hover:text-clinical-text focus-visible:outline-2 focus-visible:outline-clinical-primary disabled:opacity-50"
              >
                {statusQuery.isFetching ? (
                  <DotCircle
                    animation="ping"
                    size={16}
                    decorative
                    className="text-clinical-primary"
                  />
                ) : (
                  <RefreshCw size={13} aria-hidden="true" />
                )}
              </button>
            </div>

            {statusQuery.isError ? (
              <p className="px-3 py-2.5 text-xs text-clinical-danger-ink" role="alert">
                Não foi possível consultar os provedores de IA.
              </p>
            ) : !services ? (
              <p className="flex items-center gap-2 px-3 py-2.5 text-xs text-clinical-muted">
                <DotCircle
                  animation="ping"
                  size={16}
                  decorative
                  className="text-clinical-primary"
                />
                <span>Verificando provedores configurados...</span>
              </p>
            ) : (
              <ul className="max-h-[min(28rem,72dvh)] divide-y divide-clinical-border/60 overflow-y-auto">
                {services.map((item) => {
                  const meta = serviceStateMeta[item.state];
                  return (
                    <li
                      key={item.id}
                      data-testid={`ai-service-row-${item.id}`}
                      data-service-state={item.state}
                      className="flex items-center justify-between gap-2.5 px-3 py-1.5"
                    >
                      <div className="min-w-0 leading-tight">
                        <p className="truncate text-xs font-medium leading-snug text-clinical-text">
                          {item.label}
                        </p>
                        <p className="truncate text-[11px] leading-snug text-clinical-muted">
                          {item.providerLabel}
                          {item.detail ? ` · ${item.detail}` : ""}
                        </p>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1.5 text-[11px] font-medium ${meta.textClass}`}
                      >
                        <span
                          aria-hidden="true"
                          className={`size-1.5 shrink-0 rounded-full ${meta.dotClass}`}
                        />
                        {meta.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="flex items-center justify-between gap-2 border-t border-clinical-border bg-clinical-surface-subtle/50 px-2.5 py-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  closeAll();
                  toggle();
                }}
              >
                <Sparkles size={13} aria-hidden="true" />
                {dockOpen ? "Fechar Assistente" : "Assistente Clínico"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  closeAll();
                  void navigate({ to: "/settings", search: { section: "ai" } });
                }}
              >
                <Settings size={13} aria-hidden="true" />
                Configurar IA
              </Button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

export function HeaderStatusBar({
  clinical,
  nativeActions,
  headerSlots,
  canUseAssistant,
  canMintToken,
  helpOpen,
  inactivityMinutes,
  lockingSession,
  onShowHelp,
  onLockSession,
}: {
  clinical: boolean;
  nativeActions?: React.ReactNode;
  headerSlots?: React.ReactNode;
  canUseAssistant: boolean;
  canMintToken: boolean;
  helpOpen: boolean;
  inactivityMinutes: number | null;
  lockingSession: boolean;
  onShowHelp: () => void;
  onLockSession: () => void;
}) {
  const location = useLocation();
  const [connectQrOpen, setConnectQrOpen] = useState(false);

  const sessionLockTitle = inactivityMinutes
    ? `Sessão ativa · Bloquear sessão (Ctrl+L) · Auto-bloqueio em ${inactivityMinutes} min`
    : "Sessão ativa · Bloquear sessão (Ctrl+L)";

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 lg:gap-1.5" data-testid="header-status-bar">
        <ConnectionStatusControl
          nativeMode={!clinical}
          inactivityMinutes={inactivityMinutes}
          canMintToken={canMintToken}
          onOpenQr={() => setConnectQrOpen(true)}
        />

        {clinical ? (
          <>
            {headerSlots}
            {canUseAssistant ? (
              <MicrophoneStatusControl
                onMicrophoneRoute={location.pathname === "/microphone"}
                canMintToken={canMintToken}
                onOpenQr={() => setConnectQrOpen(true)}
              />
            ) : null}
            {canUseAssistant ? <AiServicesHeaderControl /> : null}
            <span
              aria-hidden="true"
              className="mx-0.5 hidden h-5 w-px bg-clinical-border sm:block"
            />
            <button
              type="button"
              aria-label="Ajuda"
              aria-pressed={helpOpen}
              title="Ajuda rápida e atalhos"
              onClick={onShowHelp}
              className={`${pillBase} size-8 px-0 md:size-7 md:px-0 ${
                helpOpen
                  ? "border-clinical-primary/35 bg-clinical-primary/10 text-clinical-primary"
                  : "border-transparent text-clinical-muted hover:bg-clinical-surface-subtle hover:text-clinical-text"
              }`}
            >
              <HelpCircle size={15} aria-hidden="true" />
            </button>
          </>
        ) : (
          nativeActions
        )}

        <button
          type="button"
          aria-label="Bloquear sessão"
          title={sessionLockTitle}
          onClick={onLockSession}
          disabled={lockingSession}
          data-testid="header-lock-session"
          className={`${pillBase} border-clinical-border bg-clinical-surface text-clinical-text hover:bg-clinical-surface-subtle`}
        >
          <LockKeyhole size={14} aria-hidden="true" />
          <span className="hidden lg:inline">{lockingSession ? "Bloqueando…" : "Bloquear"}</span>
        </button>
      </div>

      {clinical ? (
        <ConnectPhoneModal
          open={connectQrOpen}
          canMintToken={canMintToken}
          onClose={() => setConnectQrOpen(false)}
        />
      ) : null}
    </>
  );
}
