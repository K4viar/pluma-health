import { classifyOriginProvider } from "@pluma/client-runtime/connection";
import { DotCircle, Popover, WaveBars } from "@pluma/ui";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  HelpCircle,
  LockKeyhole,
  Mic,
  QrCode,
  RefreshCw,
  Settings,
  ShieldCheck,
  Wifi,
  WifiOff,
} from "lucide-react";
import { useState } from "react";
import { ConnectPhoneModal } from "../features/settings/connect-qr-card";
import { useWebSocketStatus } from "../features/websocket";
import { useActiveEncounterQuery } from "../lib/active-encounter-sync";
import { useAccessScope } from "../lib/access-scope";
import { Badge, Button } from "./ui/primitives";

const pillBase =
  "btn-tactile btn-surface-press relative inline-flex min-h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md border px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary disabled:pointer-events-none disabled:opacity-50 md:min-h-7 md:px-2";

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

function originProviderLabel(origin: string): string {
  const provider = classifyOriginProvider(origin);
  if (provider === "tailscale") return "Tailscale";
  if (provider === "lan") return "Rede local (LAN)";
  if (provider === "manual") return "HTTPS remoto";
  return "Somente este computador";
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

type MicrophoneVisualState = "recording" | "transitioning" | "connected" | "mode" | "idle";

function useMicrophoneState(onMicrophoneRoute: boolean, enabled = true) {
  const access = useAccessScope();
  const activeQuery = useActiveEncounterQuery(enabled && !access.blocked);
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

  return { visualState, mic, focused, recorderLabel };
}

type StatusTone = "connected" | "pending" | "offline" | "recording";

function aggregateTone(connection: ConnectionTone, micState: MicrophoneVisualState): StatusTone {
  if (connection === "offline") return "offline";
  if (micState === "recording") return "recording";
  if (connection === "pending" || micState === "transitioning") return "pending";
  return "connected";
}

function ConnectionStatusSection({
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
  const routeLabel = origin ? originProviderLabel(origin) : null;
  const loopbackOnly = routeLabel === "Somente este computador";

  return (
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
            {tone !== "connected" ? (
              <p className="text-xs text-clinical-muted">
                {tone === "pending"
                  ? "Estabelecendo canal em tempo real com o servidor..."
                  : "Sem comunicação em tempo real com o servidor."}
              </p>
            ) : null}
          </div>
        </div>
        {tone === "connected" ? (
          <span className="text-xs text-clinical-muted">{statusLabel}</span>
        ) : (
          <Badge tone={tone === "pending" ? "amber" : "red"}>{statusLabel}</Badge>
        )}
      </div>

      <div className="grid gap-1.5 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-2.5 text-xs">
        {origin ? (
          <div className="grid gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-clinical-muted">Servidor</span>
              {routeLabel ? (
                <span
                  className={
                    loopbackOnly ? "font-medium text-clinical-warning-ink" : "text-clinical-text"
                  }
                >
                  {routeLabel}
                </span>
              ) : null}
            </div>
            <p className="truncate font-mono text-[11px] text-clinical-muted">{origin}</p>
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-clinical-muted">Cofre criptografado</span>
          <span className="inline-flex items-center gap-1 text-clinical-text">
            <ShieldCheck size={13} aria-hidden="true" className="text-clinical-muted" />
            Destrancado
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
          <Button type="button" size="sm" variant="secondary" data-popover-close onClick={onOpenQr}>
            <QrCode size={14} aria-hidden="true" />
            {canMintToken ? "Conectar celular (QR)" : "Abrir QR de acesso"}
          </Button>
          <Link
            to="/settings"
            search={{ section: "access" }}
            data-popover-close
            className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-clinical-primary hover:bg-clinical-surface-subtle focus-visible:outline-2"
          >
            <Settings size={13} aria-hidden="true" />
            Configurações e acesso local
          </Link>
        </div>
      ) : null}
    </div>
  );
}

function MicrophoneStatusSection({
  onMicrophoneRoute,
  canMintToken,
  onOpenQr,
}: {
  onMicrophoneRoute: boolean;
  canMintToken: boolean;
  onOpenQr: () => void;
}) {
  const navigate = useNavigate();
  const { visualState, mic, focused, recorderLabel } = useMicrophoneState(onMicrophoneRoute);

  const pillConfig = {
    recording: {
      badgeText: "Gravando ao vivo",
      badgeTone: "red" as const,
      description: `Captação ativa pelo ${recorderLabel}${mic ? ` na consulta de ${mic.patientName}` : ""}.`,
    },
    transitioning: {
      badgeText: mic?.recordingPhase === "stopping" ? "Salvando áudio" : "Preparando microfone",
      badgeTone: "amber" as const,
      description:
        mic?.recordingPhase === "stopping"
          ? "Finalizando o envio de áudio e salvando a transcrição."
          : "Inicializando a captação de áudio na consulta aberta.",
    },
    connected: {
      badgeText:
        (mic?.connectedMicrophones ?? 0) > 1
          ? `${mic?.connectedMicrophones} celulares prontos`
          : "Celular conectado",
      badgeTone: null,
      description: mic ? `Pronto para gravar em ${mic.patientName}.` : null,
    },
    mode: {
      badgeText: "Modo Microfone aberto",
      badgeTone: null,
      description: focused
        ? `Pronto para captar áudio na consulta de ${focused.patientName}.`
        : "Aguardando uma consulta em andamento para sincronizar.",
    },
    idle: {
      badgeText: "Nenhum celular conectado como microfone",
      badgeTone: null,
      description: focused ? `Consulta aberta: ${focused.patientName}.` : null,
    },
  }[visualState];

  const targetEncounter = mic ?? focused;

  return (
    <div
      className="grid gap-3 p-3.5 text-sm"
      data-testid="header-microphone-popover"
      data-mic-state={visualState}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="flex items-center gap-2 font-semibold text-clinical-text">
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
          ) : null}
          Microfone da consulta
        </p>
        {pillConfig.badgeTone ? (
          <Badge tone={pillConfig.badgeTone}>{pillConfig.badgeText}</Badge>
        ) : (
          <span className="text-right text-xs text-clinical-muted">{pillConfig.badgeText}</span>
        )}
      </div>

      {pillConfig.description ? (
        <p className="text-xs text-clinical-muted">{pillConfig.description}</p>
      ) : null}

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
  );
}

function StatusDotControl({
  nativeMode,
  showMicrophone,
  onMicrophoneRoute,
  inactivityMinutes,
  canMintToken,
  onOpenQr,
}: {
  nativeMode: boolean;
  showMicrophone: boolean;
  onMicrophoneRoute: boolean;
  inactivityMinutes: number | null;
  canMintToken: boolean;
  onOpenQr: () => void;
}) {
  const ws = useWebSocketStatus();
  const { visualState: micVisualState, mic } = useMicrophoneState(
    onMicrophoneRoute,
    showMicrophone,
  );
  const connection = connectionTone(ws.status, nativeMode);
  const micState: MicrophoneVisualState = showMicrophone ? micVisualState : "idle";
  const tone = aggregateTone(connection, micState);
  const statusLabel =
    tone === "recording"
      ? "Gravando"
      : micState === "transitioning"
        ? mic?.recordingPhase === "stopping"
          ? "Salvando áudio"
          : "Preparando microfone"
        : nativeMode
          ? "Cofre aberto"
          : webSocketStatusLabel(ws.status);

  const triggerLabel =
    tone === "connected" && !nativeMode
      ? micState === "connected"
        ? "Microfone conectado"
        : "Dispositivos"
      : statusLabel;
  const dotClass = {
    connected: "bg-clinical-success",
    pending: "bg-clinical-warning",
    offline: "bg-clinical-danger",
    recording: "bg-clinical-danger",
  }[tone];

  return (
    <Popover
      label={triggerLabel === statusLabel ? statusLabel : `${triggerLabel} · ${statusLabel}`}
      title={`Estado: ${statusLabel}. Clique para ver detalhes de conexão, microfone e sessão.`}
      testId="header-status-dot"
      align="end"
      className="w-[min(22rem,calc(100vw-1.5rem))] p-0 max-sm:fixed max-sm:inset-x-3 max-sm:top-11 max-sm:w-auto"
      triggerClassName="flex min-h-9 min-w-9 cursor-pointer items-center justify-center rounded-md px-2 text-xs font-medium hover:bg-clinical-surface-subtle md:min-h-8"
      trigger={
        <span
          className="relative inline-flex items-center gap-2"
          data-connection-state={connection}
          data-mic-state={micState}
          data-status-tone={tone}
        >
          {tone === "recording" ? (
            <span
              aria-hidden="true"
              className="absolute size-2.5 motion-safe:animate-ping rounded-full bg-clinical-danger opacity-60"
            />
          ) : null}
          <span
            aria-hidden="true"
            className={`relative size-2.5 shrink-0 rounded-full ${dotClass}`}
          />
          <span className="hidden sm:inline md:hidden lg:inline">{triggerLabel}</span>
          {micState === "idle" ? (
            <Wifi size={15} className="sm:hidden" aria-hidden />
          ) : (
            <Mic size={15} className="sm:hidden" aria-hidden />
          )}
        </span>
      }
    >
      <ConnectionStatusSection
        nativeMode={nativeMode}
        inactivityMinutes={inactivityMinutes}
        canMintToken={canMintToken}
        onOpenQr={onOpenQr}
      />
      {showMicrophone ? (
        <>
          <div aria-hidden="true" className="border-t border-clinical-border" />
          <MicrophoneStatusSection
            onMicrophoneRoute={onMicrophoneRoute}
            canMintToken={canMintToken}
            onOpenQr={onOpenQr}
          />
        </>
      ) : null}
    </Popover>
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
        <StatusDotControl
          nativeMode={!clinical}
          showMicrophone={clinical && canUseAssistant}
          onMicrophoneRoute={location.pathname === "/microphone"}
          inactivityMinutes={inactivityMinutes}
          canMintToken={canMintToken}
          onOpenQr={() => setConnectQrOpen(true)}
        />

        {clinical ? (
          <>
            {headerSlots}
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
              className={`${pillBase} size-9 px-0 md:size-7 md:px-0 ${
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
          className={`${pillBase} min-w-9 border-clinical-border bg-clinical-surface text-clinical-text hover:bg-clinical-surface-subtle md:min-w-7`}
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
