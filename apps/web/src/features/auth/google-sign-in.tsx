import {
  generateGoogleHandoffPkce,
  googleHandoffPaths,
  googleHandoffSchemas,
  isValidGoogleHandoffStartUrl,
} from "@pluma/client-runtime/google-auth";
import { readJson } from "@pluma/client-runtime/rpc";
import { formatUserError } from "@pluma/shared/errors";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useEffect, useRef, useState } from "react";
import { ActivityIcon, Button } from "../../components/ui/primitives";
import { clientRuntime } from "../../connection/runtime";
import { getActiveApiBaseUrl, getEnvironment, queryKeys } from "../../lib/api";

interface RemoteAuthBridge {
  readonly openGoogleSignIn?: (url: string) => Promise<void>;
}

declare global {
  interface Window {
    plumaRemoteAuth?: RemoteAuthBridge;
  }
}

function remoteAuthBridge(): RemoteAuthBridge | undefined {
  return typeof window !== "undefined" ? window.plumaRemoteAuth : undefined;
}

type PendingHandoff = {
  readonly handoffId: string;
  readonly verifier: string;
  readonly authorizeUrl: string;
  readonly expiresAt: number;
};

function postCancel(handoff: PendingHandoff) {
  const base = getActiveApiBaseUrl();
  void clientRuntime.http
    .fetch(base + googleHandoffPaths.cancel, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handoffId: handoff.handoffId, verifier: handoff.verifier }),
      credentials: "include",
      cache: "no-store",
      redirect: "error",
    })
    .catch(() => undefined);
}

async function exchangeHandoffRequest(pending: PendingHandoff) {
  const base = getActiveApiBaseUrl();
  const response = await clientRuntime.http.fetch(base + googleHandoffPaths.exchange, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handoffId: pending.handoffId, verifier: pending.verifier }),
    credentials: "include",
    cache: "no-store",
    redirect: "error",
  });
  return Schema.decodeUnknownSync(googleHandoffSchemas.exchange)(await readJson(response));
}

async function beginHandoffRequest(
  openGoogle: (url: string) => Promise<void>,
  onCreated: (handoff: PendingHandoff) => void,
  onCancel: (handoff: PendingHandoff) => void,
) {
  const base = getActiveApiBaseUrl();
  const { verifier, challenge } = await generateGoogleHandoffPkce();
  const response = await clientRuntime.http.fetch(base + googleHandoffPaths.start, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challenge, client: "desktop" }),
    credentials: "include",
    cache: "no-store",
    redirect: "error",
  });
  const started = Schema.decodeUnknownSync(googleHandoffSchemas.start)(await readJson(response));
  if (!isValidGoogleHandoffStartUrl(started.authorizeUrl, new URL(base).origin)) {
    throw new Error("Endereço de autenticação Google inválido.");
  }
  const created: PendingHandoff = {
    handoffId: started.handoffId,
    verifier,
    authorizeUrl: started.authorizeUrl,
    expiresAt: Date.parse(started.expiresAt),
  };
  onCreated(created);
  try {
    await openGoogle(started.authorizeUrl);
  } catch (error) {
    onCancel(created);
    throw error;
  }
}

function GoogleDivider() {
  return (
    <div aria-hidden="true" className="flex items-center gap-3 text-xs text-clinical-muted">
      <span className="h-px flex-1 bg-clinical-border" />
      ou entre com seu perfil
      <span className="h-px flex-1 bg-clinical-border" />
    </div>
  );
}

export function GoogleSignIn() {
  const queryClient = useQueryClient();
  const isElectron = /Electron\//u.test(navigator.userAgent);
  const bridge = isElectron ? remoteAuthBridge() : undefined;
  const supported = !isElectron || typeof bridge?.openGoogleSignIn === "function";

  const environment = useQuery({
    queryKey: queryKeys.environment,
    queryFn: ({ signal }) => getEnvironment(signal),
    enabled: supported,
  });

  const [pending, setPending] = useState<PendingHandoff | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef<PendingHandoff | null>(null);
  const exchangingRef = useRef(false);

  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    return () => {
      if (pendingRef.current) postCancel(pendingRef.current);
    };
  }, []);

  useEffect(() => {
    if (!pending) return undefined;
    let active = true;
    const poll = () => {
      if (!active || exchangingRef.current) return;
      if (Date.now() >= pending.expiresAt) {
        setPending(null);
        setError("A autenticação com Google expirou. Tente novamente.");
        return;
      }
      exchangingRef.current = true;
      void exchangeHandoffRequest(pending).then(
        async (data) => {
          exchangingRef.current = false;
          if (!active) return undefined;
          if (data.status === "authenticated") {
            setPending(null);
            await queryClient.invalidateQueries({ queryKey: queryKeys.session });
            window.location.assign("/");
          } else if (data.status === "failed") {
            setPending(null);
            setError(
              "Não foi possível entrar com Google. Confira o vínculo da conta ou use sua senha.",
            );
          }
          return undefined;
        },
        (cause: unknown) => {
          exchangingRef.current = false;
          if (!active) return;
          setPending(null);
          setError(formatUserError(cause));
        },
      );
    };
    const timer = window.setInterval(() => {
      poll();
    }, 1500);
    const onFocus = () => {
      if (!document.hidden) poll();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [pending, queryClient]);

  if (!supported) return null;
  if (environment.isPending) {
    // Reserve the button's height so the form below does not jump when the
    // capability resolves; collapse only once we know Google is absent.
    return (
      <div aria-hidden="true" className="grid gap-2">
        <div className="min-h-11 rounded-md border border-clinical-border bg-clinical-surface-subtle motion-safe:animate-pulse" />
        <GoogleDivider />
      </div>
    );
  }
  if (!environment.data?.environment.capabilities.googleSignIn) return null;

  const failedParam = new URLSearchParams(window.location.search).get("google") === "failed";
  const alertMessage =
    error ??
    (failedParam
      ? "Não foi possível entrar com Google. Confira o vínculo da conta ou use sua senha."
      : null);

  if (!isElectron) {
    return (
      <div className="grid gap-2">
        {alertMessage ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {alertMessage}
          </p>
        ) : null}
        <a
          className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-clinical-border px-4 text-sm font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary"
          href="/api/auth/google/start"
        >
          Entrar com Google
        </a>
        <GoogleDivider />
      </div>
    );
  }

  const startHandoff = () => {
    const openGoogle = bridge?.openGoogleSignIn;
    if (starting || !openGoogle) return;
    setStarting(true);
    setError(null);
    void beginHandoffRequest(openGoogle, setPending, postCancel).then(
      () => setStarting(false),
      (cause: unknown) => {
        setPending(null);
        setError(formatUserError(cause));
        setStarting(false);
      },
    );
  };

  const cancelHandoff = () => {
    if (pending) postCancel(pending);
    setPending(null);
  };

  return (
    <div className="grid gap-2">
      {alertMessage ? (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {alertMessage}
        </p>
      ) : null}
      {pending ? (
        <div
          aria-live="polite"
          className="grid gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle p-3 text-xs text-clinical-text"
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <ActivityIcon kind="await" size={16} />
            <span>Aguardando autorização no navegador…</span>
          </span>
          <p className="text-clinical-muted">
            Conclua o acesso com sua conta Google no navegador do sistema e retorne a esta janela.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={starting}
              onClick={() => {
                cancelHandoff();
                startHandoff();
              }}
            >
              Gerar novo link
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={cancelHandoff}>
              Cancelar
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant="secondary"
          className="min-h-11 w-full"
          disabled={starting}
          onClick={() => startHandoff()}
        >
          {starting ? "Abrindo navegador…" : "Entrar com Google"}
        </Button>
      )}
      <GoogleDivider />
    </div>
  );
}
