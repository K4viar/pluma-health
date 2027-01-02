import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AppState,
  BackHandler,
  DeviceEventEmitter,
  Keyboard,
  NativeModules,
  StatusBar,
  StyleSheet,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import type { UserSession, PublicAuthProfile } from "@pluma/contracts/auth";
import type { VaultStatus } from "@pluma/contracts/vault";
import { PlumaEnvironmentResponseSchema } from "@pluma/contracts/environment";
import {
  classifyOriginProvider,
  createConnectionSupervisor,
  mobileConnectRoutes,
  parseCaptureLink,
  parseConnectLink,
  parseSavedRoutes,
  probeConnectRoutes,
  resolveConnectionProfile,
  serializeSavedRoutes,
  type CaptureLink,
  type ConnectionSupervisor,
  type RouteOrderPreference,
} from "@pluma/client-runtime/connection";
import { inactivityLockPhase, inactivityWarningMs } from "@pluma/client-runtime/session-lock";
import { TransportError } from "@pluma/contracts/errors";
import type { ConnectBundle, ConnectRoute } from "@pluma/contracts/pairing-token";
import { Login, Setup, Unlock, friendlyError, useSubmit } from "./auth";
import { makeHub, platform, savePlatformConnection, useSavedRoutesRaw } from "./hub";
import type { Hub } from "./hub";
import { NativeVaultHttpError } from "@pluma/client-runtime/rpc/native-vault";
import { MotionProvider } from "./motion";
import { ActivityIcon } from "./activity";
import { ThemeProvider, useTheme } from "./theme";
import { Action, AuthFrame, Banner, ClinicalVisibility, Field, Message } from "./ui";
import { Workspace } from "./workspace";
import { watchWorkspaceAccess } from "./workspace-access";
import { ScopedCapture } from "./scoped-capture";
import { requireDevicePermission } from "./device-permissions";

const qrScanner: { scan(): Promise<string | null> } = NativeModules.PlumaQrScanner;

type Gate =
  | { kind: "checking"; message?: string }
  | { kind: "offline"; message: string }
  | { kind: "uninitialized" | "restoring" | "setup" }
  | { kind: "locked"; status: Extract<VaultStatus, { state: "locked" }> }
  | { kind: "login"; profiles: readonly PublicAuthProfile[] }
  | { kind: "ready"; user: UserSession; timeout: number | null; vaultId: string };

async function revokeHubAccess(hub: Hub, scope: "session" | "vault") {
  try {
    if (scope === "vault") await hub.vault.lock();
    else await hub.vault.lockSession();
  } finally {
    platform.clearCookies();
  }
}

const IDENTITY_MISMATCH_MESSAGE =
  "Outro servidor Pluma Health respondeu neste endereço. Reconecte pelo QR Code da sua clínica.";

async function readGate(hub: Hub, expectedEnvironmentId: string): Promise<Gate> {
  const probed = await probeConnectRoutes(
    [{ url: hub.origin, provider: classifyOriginProvider(hub.origin) }],
    {
      fetch,
      requireHttps: true,
      expectedEnvironmentId: expectedEnvironmentId || undefined,
    },
  );
  if (!probed.active) {
    const mismatched =
      Boolean(expectedEnvironmentId) &&
      probed.results.some(
        (result) => result.environmentId && result.environmentId !== expectedEnvironmentId,
      );
    return {
      kind: "offline",
      message: mismatched
        ? IDENTITY_MISMATCH_MESSAGE
        : "O servidor não respondeu neste endereço. Verifique a conexão ou tente uma rota alternativa.",
    };
  }
  if (!expectedEnvironmentId && probed.environmentId) {
    saveConnection(hub.origin, loadSavedRoutes(), probed.environmentId);
  }
  const status = await hub.vault.status();
  if (status.managed && status.state !== "unlocked")
    return {
      kind: "offline",
      message:
        "O serviço está recuperando o cofre hospedado. Tente novamente ou contate o suporte.",
    };
  if (status.state === "uninitialized" || status.state === "restoring")
    return { kind: status.state };
  if (status.state === "locked") return { kind: "locked", status };
  const session = await hub.vault.session();
  if (session.authenticated)
    return {
      kind: "ready",
      user: session.user,
      timeout: status.inactivityTimeoutMinutes,
      vaultId: status.vaultId,
    };
  if ((await hub.vault.setupStatus()).needsSetup) return { kind: "setup" };
  const { profiles } = await hub.vault.profiles();
  return { kind: "login", profiles };
}

function inactivityExpired(gate: Gate, lastActive: number) {
  return (
    gate.kind === "ready" &&
    inactivityLockPhase({ timeoutMinutes: gate.timeout, lastActiveAt: lastActive, now: Date.now() })
      .phase === "expired"
  );
}

function loadSavedRoutes(): ConnectRoute[] {
  return parseSavedRoutes(platform.getSavedRoutes?.());
}

function loadEnvironmentId(): string {
  return platform.getEnvironmentId?.().trim() ?? "";
}

function saveConnection(origin: string, routes: readonly ConnectRoute[], environmentId: string) {
  savePlatformConnection(origin, serializeSavedRoutes(routes), environmentId.trim());
}

function loadRoutePreference(): RouteOrderPreference {
  const raw = platform.getRoutePreference?.();
  return raw === "lan-first" || raw === "tailscale-first" ? raw : "auto";
}

async function probeVerifiedFallback(
  candidates: readonly ConnectRoute[],
  preference: RouteOrderPreference,
  expectedEnvironmentId: string,
): Promise<ConnectRoute | null> {
  try {
    const probed = await probeConnectRoutes(candidates, {
      fetch,
      requireHttps: true,
      preference,
      expectedEnvironmentId,
    });
    return probed.active;
  } catch {
    return null;
  }
}

function hasEnvironmentMismatch(
  results: readonly { readonly environmentId?: string | undefined }[],
  expectedEnvironmentId: string | undefined,
): boolean {
  return (
    Boolean(expectedEnvironmentId) &&
    results.some((result) => result.environmentId && result.environmentId !== expectedEnvironmentId)
  );
}

async function probeAndConsumeBundle(url: string, token?: string): Promise<void> {
  // Probe status and consume the pairing token with credentials omitted so cookies
  // from a previous clinic are never sent before switching hubs (and stay intact on failure).
  const probeHub = makeHub(url, true);
  try {
    await probeHub.vault.status();
    if (token) {
      await probeHub.pairing.consumePairingToken({
        token,
        deviceName: "Pluma Health Android",
      });
    }
  } finally {
    probeHub.dispose();
  }
}

async function connectVerifiedHub(address: string): Promise<{ hub: Hub; environmentId: string }> {
  const probeHub = makeHub(address, true);
  try {
    const probed = await probeConnectRoutes(
      [{ url: probeHub.origin, provider: classifyOriginProvider(probeHub.origin) }],
      { fetch, requireHttps: true },
    );
    if (!probed.active || !probed.environmentId) {
      throw new Error(
        "Não foi possível confirmar a identidade do servidor Pluma Health neste endereço.",
      );
    }
    await probeHub.vault.status();
    return { hub: makeHub(probeHub.origin), environmentId: probed.environmentId };
  } finally {
    probeHub.dispose();
  }
}

function Access({
  hub,
  disconnect,
  switchOrigin,
  openCapture,
  lastActiveRef,
}: {
  hub: Hub;
  disconnect: () => void;
  switchOrigin: (nextOrigin: string, nextEnvironmentId?: string) => void;
  openCapture: () => void;
  lastActiveRef: React.RefObject<number>;
}) {
  const { colors } = useTheme();
  const [gate, setGate] = useState<Gate>({ kind: "checking" });
  const [connected, setConnected] = useState(false);
  const [visible, setVisible] = useState(false);
  const subscribeCapturing = useCallback(
    (onStoreChange: () => void) => hub.observeCapturing(() => onStoreChange()),
    [hub],
  );
  const getCapturing = useCallback(() => hub.isCapturing(), [hub]);
  const capturing = useSyncExternalStore(subscribeCapturing, getCapturing, getCapturing);
  const [lockWarning, setLockWarning] = useState(false);
  const [failoverGeneration, setFailoverGeneration] = useState(0);
  const latest = useRef(0);
  const current = useRef(gate);
  const supervisorRef = useRef<ConnectionSupervisor | null>(null);
  const lastFailoverGenerationRef = useRef(-1);
  const refresh = useCallback(async () => {
    const sequence = ++latest.current;
    let next: Gate;
    try {
      const expectedEnvironmentId = loadEnvironmentId();
      next = await readGate(hub, expectedEnvironmentId);
      if (sequence !== latest.current) return;
      if (hub.isCapturing()) {
        lastActiveRef.current = Date.now();
      }
      if (inactivityExpired(next, lastActiveRef.current)) {
        hub.invalidate();
        current.current = { kind: "checking" };
        setGate(current.current);
        await revokeHubAccess(hub, "session");
        next = await readGate(hub, expectedEnvironmentId);
      }
    } catch (error) {
      const unreachable =
        (error instanceof NativeVaultHttpError || error instanceof TransportError) &&
        (error.status === 0 ||
          error.status === 404 ||
          error.status === 502 ||
          error.status === 503 ||
          error.status === 504);
      next = {
        kind: "offline",
        message: unreachable
          ? "O servidor não respondeu neste endereço. Verifique a conexão ou tente uma rota alternativa."
          : friendlyError(error),
      };
    }
    if (sequence !== latest.current) return;
    const previous = current.current;
    if (
      previous.kind === "ready" &&
      (next.kind !== "ready" ||
        previous.user.id !== next.user.id ||
        previous.user.role !== next.user.role ||
        previous.vaultId !== next.vaultId)
    )
      hub.invalidate();
    hub.setTransferDeadline(
      next.kind === "ready" && next.timeout !== null
        ? lastActiveRef.current + next.timeout * 60000
        : 0,
    );
    current.current = next;
    if (next.kind === "ready") setFailoverGeneration((generation) => generation + 1);
    setLockWarning(
      next.kind === "ready" &&
        inactivityLockPhase({
          timeoutMinutes: next.timeout,
          lastActiveAt: lastActiveRef.current,
          now: Date.now(),
        }).phase === "warning",
    );
    setGate(next);
    setVisible(AppState.currentState === "active");
  }, [hub, lastActiveRef]);
  const lock = useCallback(async () => {
    ++latest.current;
    hub.invalidate();
    current.current = { kind: "checking" };
    setGate(current.current);
    try {
      await revokeHubAccess(hub, "session");
    } catch (error) {
      current.current = {
        kind: "offline",
        message: `Não foi possível confirmar o bloqueio da sessão no hub. ${friendlyError(error)}`,
      };
      setConnected(false);
      setGate(current.current);
      setVisible(AppState.currentState === "active");
      return;
    }
    await refresh();
  }, [hub, refresh]);
  const lockVault = useCallback(async () => {
    ++latest.current;
    hub.invalidate();
    current.current = {
      kind: "checking",
      message: "O servidor está verificando e fechando o cofre.",
    };
    setGate(current.current);
    try {
      await revokeHubAccess(hub, "vault");
    } catch (error) {
      current.current = {
        kind: "offline",
        message: `Não foi possível confirmar o bloqueio do cofre no hub. ${friendlyError(error)}`,
      };
      setConnected(false);
      setGate(current.current);
      setVisible(AppState.currentState === "active");
      return;
    }
    await refresh();
  }, [hub, refresh]);

  const invalidateRefresh = useCallback(() => {
    latest.current++;
  }, []);
  useEffect(() => {
    void refresh();
    return invalidateRefresh;
  }, [refresh, invalidateRefresh]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        ++latest.current;
        Keyboard.dismiss();
        setVisible(false);
        return;
      }
      const value = current.current;
      if (hub.isCapturing()) {
        lastActiveRef.current = Date.now();
      }
      if (value.kind === "setup" || value.kind === "uninitialized") {
        setVisible(true);
        return;
      }
      if (value.kind === "offline") {
        setFailoverGeneration((generation) => generation + 1);
      }
      void refresh();
    });
    return () => subscription.remove();
  }, [hub, lastActiveRef, refresh]);
  const timeout = gate.kind === "ready" ? gate.timeout : null;
  const wasCapturingRef = useRef(capturing);
  useEffect(() => {
    if (capturing || wasCapturingRef.current) {
      lastActiveRef.current = Date.now();
      if (timeout !== null) hub.setTransferDeadline(lastActiveRef.current + timeout * 60000);
      setLockWarning(false);
    }
    wasCapturingRef.current = capturing;
  }, [capturing, timeout, hub, lastActiveRef]);
  useEffect(() => {
    if (!visible || capturing || timeout === null || timeout <= 0) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (hub.isCapturing()) {
        lastActiveRef.current = Date.now();
        hub.setTransferDeadline(lastActiveRef.current + timeout * 60000);
        setLockWarning(false);
        return;
      }
      const { phase, remainingMs } = inactivityLockPhase({
        timeoutMinutes: timeout,
        lastActiveAt: lastActiveRef.current,
        now: Date.now(),
      });
      // Boolean only: schedule a single timer to the next phase boundary
      // instead of waking JS every second while the clinician is active.
      setLockWarning(phase === "warning");
      if (phase === "expired") {
        void lock();
        return;
      }
      if (remainingMs === null) return;
      const delay =
        phase === "warning" ? remainingMs : Math.max(0, remainingMs - inactivityWarningMs);
      timer = setTimeout(schedule, Math.min(delay + 250, 2_147_483_647));
    };
    schedule();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [capturing, timeout, visible, lock, lastActiveRef, hub]);
  const awaitingUnlock = gate.kind === "locked" || gate.kind === "restoring";
  useEffect(() => {
    if (!visible || !awaitingUnlock) return undefined;
    const timer = setInterval(() => void refresh(), 4000);
    return () => clearInterval(timer);
  }, [visible, awaitingUnlock, refresh]);
  const identity =
    gate.kind === "ready" ? gate.user.id + "/" + gate.user.role + "/" + gate.vaultId : null;
  // Keep the event supervisor alive while audio is actively recording in background
  // so vault/session revocations or server shutdowns stop capture immediately,
  // while avoiding any background connection when idle.
  const keepConnected = visible || capturing;
  useEffect(() => {
    if (!identity) return undefined;
    let cancelled = false;
    let stop: (() => void) | undefined;
    const access = watchWorkspaceAccess(hub, (reason, unconfirmed) => {
      if (current.current.kind !== "ready") return;
      ++latest.current;
      current.current =
        reason === "denied"
          ? { kind: "checking" }
          : {
              kind: "offline",
              message: unconfirmed
                ? "Conexão interrompida com alterações não confirmadas. A cópia temporária foi apagada por segurança. Ao reconectar, confira a última versão no cofre."
                : "A conexão com o hub foi interrompida.",
            };
      setConnected(false);
      setGate(current.current);
      if (reason === "denied") void refresh();
    });
    if (!keepConnected) return access.dispose;
    void (async () => {
      const environment = await hub.request("/api/environment", PlumaEnvironmentResponseSchema);
      if (cancelled) return;
      const expectedEnvironmentId = loadEnvironmentId();
      const verifiedEnvironmentId = environment.environment.environmentId;
      if (expectedEnvironmentId && verifiedEnvironmentId !== expectedEnvironmentId) {
        throw new Error(IDENTITY_MISMATCH_MESSAGE);
      }
      const httpsRoutes = mobileConnectRoutes(
        environment.endpoints.map((endpoint) => ({
          url: endpoint.httpBaseUrl,
          provider: endpoint.provider,
          label: endpoint.label,
        })),
      );
      if (httpsRoutes.length) {
        const existing = loadSavedRoutes().filter((route) =>
          httpsRoutes.some((endpoint) => endpoint.url === route.url),
        );
        saveConnection(
          hub.origin,
          [...existing, ...httpsRoutes],
          expectedEnvironmentId || verifiedEnvironmentId,
        );
      } else if (!expectedEnvironmentId) {
        saveConnection(hub.origin, loadSavedRoutes(), verifiedEnvironmentId);
      }
      const profile = resolveConnectionProfile({
        environment: environment.environment,
        endpoints: environment.endpoints,
        trustedOrigin: hub.origin,
      });
      if (!profile) throw new Error("O hub não anunciou uma conexão segura para este endereço.");
      const supervisor = createConnectionSupervisor({
        profile,
        http: hub.http,
        onEvent(event) {
          if (cancelled || current.current.kind !== "ready") return;
          if (
            event.type === "session.status" &&
            (!event.session.authenticated ||
              !event.session.user ||
              event.session.user.id !== current.current.user.id ||
              event.session.user.role !== current.current.user.role)
          )
            access.sessionChanged();
          if (
            event.type === "record.changed" ||
            event.type === "audit.appended" ||
            event.type === "encounter.focus.changed" ||
            event.type === "ai.settings.changed"
          )
            hub.notifyChange(event);
          if (
            event.type === "server.status" ||
            event.type === "server.status.changed" ||
            event.type === "vault.security.changed"
          )
            void refresh();
        },
        onStatus(status) {
          if (cancelled) return;
          setConnected(status === "connected");
          access.connectionChanged(status);
        },
      });
      supervisorRef.current = supervisor;
      stop = () => {
        if (supervisorRef.current === supervisor) supervisorRef.current = null;
        supervisor.stop();
      };
      supervisor.start();
    })().catch((error) => {
      if (cancelled) return;
      setConnected(false);
      hub.invalidate();
      current.current = { kind: "offline", message: friendlyError(error) };
      setGate(current.current);
    });
    return () => {
      cancelled = true;
      setConnected(false);
      access.dispose();
      stop?.();
    };
  }, [identity, keepConnected, hub, refresh]);
  useEffect(() => {
    if (!keepConnected) return undefined;
    const subscription = DeviceEventEmitter.addListener("plumaNetworkChanged", () => {
      if (current.current.kind === "ready") {
        supervisorRef.current?.probeNow();
      } else if (current.current.kind === "offline") {
        setFailoverGeneration((generation) => generation + 1);
        void refresh();
      }
    });
    return () => subscription.remove();
  }, [keepConnected, refresh]);
  const leave = () => {
    ++latest.current;
    hub.invalidate();
    current.current = { kind: "checking" };
    setGate(current.current);
    void hub.vault
      .signOut()
      .catch(() => undefined)
      .finally(disconnect);
  };
  const failover = useSubmit();
  const savedRoutesRaw = useSavedRoutesRaw();
  const fallbackRoutes = useMemo(
    () =>
      parseSavedRoutes(savedRoutesRaw).filter(
        (route) => route.url !== hub.origin && route.url.startsWith("https://"),
      ),
    [savedRoutesRaw, hub.origin],
  );
  useEffect(() => {
    if (!visible || gate.kind !== "offline") return undefined;
    if (lastFailoverGenerationRef.current === failoverGeneration) return undefined;
    const expectedEnvironmentId = loadEnvironmentId();
    if (!expectedEnvironmentId || !fallbackRoutes.length) return undefined;
    lastFailoverGenerationRef.current = failoverGeneration;
    let cancelled = false;
    void (async () => {
      const nextRoute = await probeVerifiedFallback(
        fallbackRoutes,
        loadRoutePreference(),
        expectedEnvironmentId,
      );
      if (!cancelled && current.current.kind === "offline" && nextRoute) {
        switchOrigin(nextRoute.url, expectedEnvironmentId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, gate.kind, failoverGeneration, fallbackRoutes, switchOrigin]);
  const props = { hub, refresh, disconnect: leave };
  let content;
  switch (gate.kind) {
    case "ready":
      content = (
        <Workspace
          key={identity}
          visible={visible}
          connected={connected}
          hub={hub}
          user={gate.user}
          onOpenCapture={openCapture}
          onLock={() => void lock()}
          onLockVault={() => void lockVault()}
          onDisconnect={leave}
        />
      );
      break;
    case "locked":
      content = <Unlock {...props} status={gate.status} />;
      break;
    case "login":
      content = <Login {...props} openCapture={openCapture} profiles={gate.profiles} />;
      break;
    case "setup":
    case "uninitialized":
      content = <Setup {...props} createVault={gate.kind === "uninitialized"} />;
      break;
    case "checking":
      content = (
        <AuthFrame
          icon="pluma"
          title="Pluma Health"
          subtitle="Prontuário local criptografado"
          origin={hub.origin}
        >
          <View accessible accessibilityLiveRegion="polite" style={styles.checkingRow}>
            <ActivityIcon kind="vault" size={24} color={colors.primary} />
            <Message muted>{gate.message ?? "Conectando ao hub da clínica…"}</Message>
          </View>
        </AuthFrame>
      );
      break;
    case "restoring":
    case "offline":
      content = (
        <AuthFrame
          icon={gate.kind === "offline" ? "wifi-off" : "database-backup"}
          title={gate.kind === "offline" ? "Conexão interrompida" : "Restaurando cofre"}
          origin={hub.origin}
        >
          <Banner tone={gate.kind === "offline" ? "danger" : "info"}>
            {gate.kind === "offline" ? gate.message : "Aguarde a conclusão da restauração no hub."}
          </Banner>
          {failover.error ? <Banner tone="warning">{failover.error}</Banner> : null}
          <Action fullWidth icon="rotate-ccw" label="Reconectar" onPress={() => void refresh()} />
          {gate.kind === "offline" && fallbackRoutes.length > 0 ? (
            <Action
              fullWidth
              variant="secondary"
              icon="link-2"
              label="Tentar rota alternativa (Tailscale / LAN)"
              loading={failover.pending}
              activity="ping"
              onPress={() =>
                void failover.run(async () => {
                  const expectedEnvironmentId = loadEnvironmentId();
                  const probed = await probeConnectRoutes(fallbackRoutes, {
                    fetch,
                    requireHttps: true,
                    preference: loadRoutePreference(),
                    expectedEnvironmentId: expectedEnvironmentId || undefined,
                  });
                  if (!probed.active) {
                    throw new Error(
                      hasEnvironmentMismatch(probed.results, expectedEnvironmentId || undefined)
                        ? IDENTITY_MISMATCH_MESSAGE
                        : "Nenhuma rota alternativa respondeu. Confira o Wi-Fi da clínica ou o Tailscale.",
                    );
                  }
                  switchOrigin(
                    probed.active.url,
                    expectedEnvironmentId || probed.environmentId || undefined,
                  );
                })
              }
            />
          ) : null}
          <Action
            fullWidth
            variant="secondary"
            icon="log-out"
            label="Trocar servidor"
            onPress={disconnect}
          />
        </AuthFrame>
      );
      break;
  }
  function recordActivity() {
    if (!visible) return;
    if (inactivityExpired(gate, lastActiveRef.current)) {
      void lock();
      return;
    }
    lastActiveRef.current = Date.now();
    if (timeout !== null) hub.setTransferDeadline(lastActiveRef.current + timeout * 60000);
    setLockWarning(false);
  }
  return (
    <View style={{ flex: 1 }} onTouchStart={recordActivity}>
      <View
        style={visible ? { flex: 1 } : [StyleSheet.absoluteFill, { opacity: 0 }]}
        pointerEvents={visible ? "auto" : "none"}
        importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      >
        <ClinicalVisibility.Provider value={visible}>{content}</ClinicalVisibility.Provider>
      </View>
      {visible && lockWarning && gate.kind === "ready" ? (
        <View style={styles.lockWarning}>
          <Banner tone="warning" title="A sessão será bloqueada em 1 minuto">
            <View style={styles.lockWarningCopy}>
              <Message>
                Bloqueio automático por inatividade. Qualquer toque mantém a sessão aberta.
              </Message>
              <Action variant="secondary" label="Manter sessão ativa" onPress={recordActivity} />
            </View>
          </Banner>
        </View>
      ) : null}
      {!visible && (
        <AuthFrame
          icon={capturing ? "mic" : "shield"}
          title="Pluma Health"
          subtitle="Prontuário local criptografado"
        >
          <View style={styles.checkingRow}>
            <ActivityIcon kind={capturing ? "wave" : "vault"} size={24} color={colors.primary} />
            <Message muted>
              {capturing ? "Gravação ativa em segundo plano." : "Conferindo o acesso à clínica…"}
            </Message>
          </View>
        </AuthFrame>
      )}
    </View>
  );
}

function HubEntry() {
  const [initialActivity] = useState(Date.now);
  const lastActiveRef = useRef(initialActivity);
  const [captureEntry, setCaptureEntry] = useState(false);
  const [address, setAddress] = useState(() => platform.getOrigin());
  const [hub, setHub] = useState<Hub | null>(() => {
    const saved = platform.getOrigin();
    if (!saved) return null;
    try {
      return makeHub(saved);
    } catch {
      return null;
    }
  });
  const submit = useSubmit();
  const [capture, setCapture] = useState<CaptureLink | null>(null);
  const [captureHub, setCaptureHub] = useState<Hub | null>(null);
  const [pendingConnect, setPendingConnect] = useState<ConnectBundle | null>(null);

  const connectWithBundle = useCallback(
    async (bundle: ConnectBundle) => {
      const probed = await probeConnectRoutes(bundle.endpoints, {
        fetch,
        requireHttps: true,
        expectedEnvironmentId: bundle.environmentId,
      });
      if (!probed.active || !probed.environmentId) {
        throw new Error(
          hasEnvironmentMismatch(probed.results, bundle.environmentId)
            ? "Outro servidor Pluma Health respondeu no endereço do QR Code. Gere um novo QR no servidor da sua clínica."
            : "Nenhum endereço do QR respondeu. Confira o Wi-Fi da clínica ou a conexão com o Tailscale.",
        );
      }
      await probeAndConsumeBundle(probed.active.url, bundle.token);
      hub?.dispose();
      platform.clearCookies();
      const next = makeHub(probed.active.url);
      saveConnection(next.origin, bundle.endpoints, probed.environmentId);
      setPendingConnect(null);
      setAddress(next.origin);
      setHub(next);
    },
    [hub],
  );

  const switchOrigin = useCallback((nextOrigin: string, nextEnvironmentId?: string) => {
    const next = makeHub(nextOrigin);
    setHub((previous) => {
      previous?.dispose();
      return next;
    });
    saveConnection(next.origin, loadSavedRoutes(), nextEnvironmentId ?? loadEnvironmentId());
    setAddress(next.origin);
  }, []);

  const stageLink = useCallback(
    (text: string, captureOnly = false) => {
      const incoming = parseCaptureLink(text);
      const bundle = captureOnly ? null : parseConnectLink(text);
      if (!incoming && !bundle) return false;
      const open = () => {
        hub?.invalidate();
        setAddress("");
        setCaptureHub(null);
        setCaptureEntry(false);
        setPendingConnect(bundle);
        setCapture(incoming);
      };
      const activeHub = captureHub ?? hub;
      if (activeHub) void activeHub.afterCapture(open);
      else open();
      return true;
    },
    [hub, captureHub],
  );

  useEffect(() => {
    if (submit.pending) return undefined;
    const receive = () => {
      const text = platform.takeCaptureLink();
      if (text) stageLink(text);
    };
    const subscription = DeviceEventEmitter.addListener("plumaCaptureLink", receive);
    receive();
    return () => subscription.remove();
  }, [stageLink, submit.pending]);
  useEffect(() => () => captureHub?.dispose(), [captureHub]);
  const closeCapture = useCallback(() => {
    setCapture(null);
    setCaptureHub(null);
  }, []);
  useEffect(() => {
    if ((!capture && !captureEntry && !pendingConnect) || captureHub) return undefined;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (submit.pending) return true;
      closeCapture();
      setCaptureEntry(false);
      setPendingConnect(null);
      return true;
    });
    return () => subscription.remove();
  }, [capture, captureEntry, pendingConnect, captureHub, closeCapture, submit.pending]);
  if (pendingConnect) {
    const displayOrigin = pendingConnect.endpoints[0]?.url;
    return (
      <AuthFrame
        icon="key-round"
        title="Conectar ao servidor"
        subtitle={
          pendingConnect.label
            ? `Confirme os endereços de ${pendingConnect.label} antes de conectar.`
            : "Confirme se estes endereços pertencem ao servidor da sua clínica."
        }
        {...(displayOrigin ? { origin: displayOrigin } : {})}
      >
        {pendingConnect.endpoints.slice(1).map((route) => (
          <Message key={route.url} muted>
            Endereço alternativo · {route.url}
          </Message>
        ))}
        {submit.error ? <Banner tone="danger">{submit.error}</Banner> : null}
        <Action
          fullWidth
          size="lg"
          icon="shield"
          label="Vincular e conectar agora"
          loading={submit.pending}
          disabled={submit.pending}
          onPress={() => void submit.run(() => connectWithBundle(pendingConnect))}
        />
        <Action
          fullWidth
          variant="secondary"
          label="Cancelar"
          disabled={submit.pending}
          onPress={() => setPendingConnect(null)}
        />
      </AuthFrame>
    );
  }
  if (capture) {
    if (captureHub)
      return (
        <ScopedCapture
          hub={captureHub}
          encounterId={capture.encounterId}
          captureToken={capture.captureToken}
          close={closeCapture}
        />
      );
    return (
      <AuthFrame
        icon="mic"
        title="Conferir servidor de captura"
        subtitle="Confirme se o endereço pertence ao servidor da sua clínica."
        origin={capture.origin}
      >
        <Action
          fullWidth
          size="lg"
          icon="mic"
          label="Abrir captura de áudio"
          onPress={() => setCaptureHub(makeHub(capture.origin, true))}
        />
        <Action fullWidth variant="secondary" label="Cancelar" onPress={closeCapture} />
      </AuthFrame>
    );
  }
  if (hub && !captureEntry)
    return (
      <Access
        hub={hub}
        lastActiveRef={lastActiveRef}
        switchOrigin={switchOrigin}
        openCapture={() => {
          hub.invalidate();
          setAddress("");
          setCaptureEntry(true);
        }}
        key={hub.origin}
        disconnect={() => {
          hub.dispose();
          platform.clearCookies();
          saveConnection("", [], "");
          setAddress("");
          setHub(null);
        }}
      />
    );
  return (
    <AuthFrame
      icon={captureEntry ? "mic" : "pluma"}
      title={captureEntry ? "Captura de consulta" : "Conectar à clínica"}
      subtitle={
        captureEntry
          ? "Escaneie o QR Code ou cole o link temporário gerado no atendimento."
          : "Pluma Health · Prontuário local criptografado"
      }
    >
      <Action
        fullWidth
        size="lg"
        label="Escanear QR Code"
        disabled={submit.pending}
        onPress={() =>
          void submit.run(async () => {
            Keyboard.dismiss();
            await requireDevicePermission("camera");
            const text = await qrScanner.scan();
            if (text && !stageLink(text, captureEntry)) {
              throw new Error(
                captureEntry
                  ? "Escaneie o QR Code gerado no atendimento."
                  : "Escaneie um QR Code de conexão ou captura gerado no Pluma Health.",
              );
            }
          })
        }
      />
      <Field
        label={
          captureEntry ? "Link HTTPS de captura" : "Link do QR Code ou endereço HTTPS do servidor"
        }
        icon="link-2"
        secureTextEntry={captureEntry}
        placeholder="Cole o link do QR ou https://clinica.tailnet.ts.net"
        helper={
          captureEntry
            ? "O acesso permanece restrito a este atendimento."
            : "Cole o link do QR Code ou informe o endereço HTTPS da clínica."
        }
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        value={address}
        onChangeText={setAddress}
      />
      {submit.error ? <Banner tone="danger">{submit.error}</Banner> : null}
      <Action
        fullWidth
        size="lg"
        icon={captureEntry ? "mic" : "shield"}
        label={captureEntry ? "Abrir captura" : "Conectar à clínica"}
        loading={submit.pending}
        activity="ping"
        disabled={!address.trim() || submit.pending}
        onPress={() =>
          void submit.run(async () => {
            if (stageLink(address, captureEntry)) return;
            if (captureEntry) throw new Error("Cole o link HTTPS de captura gerado na consulta.");
            const { hub: next, environmentId } = await connectVerifiedHub(address);
            saveConnection(
              next.origin,
              [{ url: next.origin, provider: classifyOriginProvider(next.origin) }],
              environmentId,
            );
            setHub(next);
          })
        }
      />
      {captureEntry ? (
        <Action
          fullWidth
          variant="secondary"
          label="Cancelar"
          onPress={() => {
            setAddress("");
            setCaptureEntry(false);
          }}
        />
      ) : (
        <Action
          fullWidth
          variant="ghost"
          size="sm"
          icon="mic"
          label="Abrir captura de consulta"
          onPress={() => {
            setAddress("");
            setCaptureEntry(true);
          }}
        />
      )}
    </AuthFrame>
  );
}

function ThemedRoot() {
  const { colors, dark } = useTheme();
  useEffect(() => {
    platform.setSystemBars?.(dark, colors.bg);
  }, [dark, colors.bg]);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar barStyle={dark ? "light-content" : "dark-content"} />
      <HubEntry />
    </SafeAreaView>
  );
}

export function App() {
  return (
    <SafeAreaProvider>
      <MotionProvider>
        <ThemeProvider>
          <ThemedRoot />
        </ThemeProvider>
      </MotionProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  checkingRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 8 },
  // Above the bottom navigation, below nothing interactive: a notice,
  // not a modal — the clinical task underneath keeps its focus/state.
  lockWarning: { position: "absolute", left: 16, right: 16, bottom: 88 },
  lockWarningCopy: { gap: 8 },
});
