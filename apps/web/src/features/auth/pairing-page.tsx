import { encodeConnectLink, parseConnectLink } from "@pluma/client-runtime/connection";
import type { ConnectBundle, ConnectRoute } from "@pluma/contracts/pairing-token";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, KeyRound, Mic, Wifi } from "lucide-react";
import { useEffect, useState } from "react";
import { SlidingIndicator } from "@pluma/ui";
import { ActivityIcon, Button, Field, Input } from "../../components/ui/primitives";
import { consumePairingToken } from "../../lib/api";
import { getEnvironment } from "../../lib/api/settings";
import { androidAppLink } from "../../lib/android-app-link";
import { loadSavedRoutes, saveConnectRoutes } from "../../lib/saved-routes";
import { AuthFrame } from "./auth-frame";
import { authErrorMessage } from "./auth-error";

function readInitialConnectBundle(): ConnectBundle | null {
  try {
    return parseConnectLink(window.location.href);
  } catch {
    return null;
  }
}

export function PairingPage() {
  const [bundle, setBundle] = useState<ConnectBundle | null>(readInitialConnectBundle);
  const [savedRoutes, setSavedRoutes] = useState<ConnectRoute[]>(loadSavedRoutes);
  const [token, setToken] = useState(() => bundle?.token ?? "");
  const [deviceName, setDeviceName] = useState(() =>
    bundle
      ? /Android|iPhone|iPad|Mobile/iu.test(navigator.userAgent)
        ? "Celular (Navegador)"
        : "Navegador conectado"
      : "",
  );
  const [linkPaste, setLinkPaste] = useState("");
  const [method, setMethod] = useState<"link" | "token">("link");
  const [linkError, setLinkError] = useState(() =>
    window.location.hash && !bundle ? "Gere um novo QR Code no servidor da clínica." : "",
  );
  const environmentQuery = useQuery({
    queryKey: ["pairing-environment", bundle?.environmentId ?? ""],
    queryFn: () => getEnvironment(),
    enabled: Boolean(bundle?.environmentId),
    retry: false,
  });
  const environmentPending = Boolean(bundle?.environmentId && environmentQuery.isPending);
  const environmentError = Boolean(bundle?.environmentId && environmentQuery.isError);
  const environmentMismatch = Boolean(
    bundle?.environmentId &&
    environmentQuery.data &&
    environmentQuery.data.environment.environmentId !== bundle.environmentId,
  );
  const identityBlocked = environmentPending || environmentError || environmentMismatch;
  const routeOnlyConnected = Boolean(bundle && !bundle.token && !identityBlocked);

  useEffect(() => {
    if (window.location.hash || window.location.search) {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }, []);

  const pairingMutation = useMutation({
    mutationFn: async () => {
      if (bundle?.environmentId) {
        const current = await getEnvironment();
        if (current.environment.environmentId !== bundle.environmentId) {
          throw new Error(
            "Outro servidor Pluma Health respondeu neste endereço. Gere um novo QR Code no servidor da sua clínica.",
          );
        }
      }
      return consumePairingToken({
        token: token.trim(),
        deviceName: deviceName.trim() || undefined,
      });
    },
    onSuccess: () => {
      if (bundle) setSavedRoutes(saveConnectRoutes(bundle.endpoints));
    },
  });

  const isLinked = !identityBlocked && (routeOnlyConnected || Boolean(pairingMutation.data));

  function applyPastedLink() {
    const parsed = parseConnectLink(linkPaste);
    if (!parsed) {
      setLinkError("Informe o link HTTPS do QR Code de conexão.");
      return;
    }
    setLinkError("");
    const link = encodeConnectLink(parsed);
    if (new URL(link).origin !== window.location.origin) {
      window.location.assign(link);
      return;
    }
    setBundle(parsed);
    setToken(parsed.token ?? "");
  }

  return (
    <AuthFrame
      icon={isLinked ? <CheckCircle2 size={24} /> : <KeyRound size={24} />}
      title={isLinked ? "Servidor conectado" : "Conectar ao servidor"}
    >
      <div className="grid gap-4" data-testid="pairing-page">
        {environmentMismatch ? (
          <div
            role="alert"
            className="grid gap-2 rounded-md border border-clinical-danger/40 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink"
          >
            <p className="font-medium">Outro servidor Pluma Health respondeu neste endereço.</p>
            <p className="text-xs">
              O QR Code pertence a outra instalação da clínica. Gere um novo QR Code no servidor
              correto antes de vincular este dispositivo.
            </p>
          </div>
        ) : environmentError ? (
          <div
            role="alert"
            className="grid gap-2 rounded-md border border-clinical-danger/40 bg-clinical-danger-surface p-3 text-sm text-clinical-danger-ink"
          >
            <p>Não foi possível confirmar a identidade deste servidor antes de vincular.</p>
            <div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void environmentQuery.refetch()}
              >
                Tentar novamente
              </Button>
            </div>
          </div>
        ) : environmentPending ? (
          <p className="text-xs text-clinical-muted">Confirmando identidade do servidor…</p>
        ) : null}
        {bundle && /Android/iu.test(navigator.userAgent) && !pairingMutation.data ? (
          <a
            className="btn-primary inline-flex w-fit items-center rounded-md px-3 py-2"
            href={androidAppLink("connect", encodeConnectLink(bundle))}
          >
            Abrir no app Android
          </a>
        ) : null}
        {savedRoutes.length > 0 ? (
          <div className="grid gap-2 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-clinical-text">
              <Wifi size={14} className="text-clinical-primary" />
              <span>
                {bundle?.label
                  ? `Rotas salvas para ${bundle.label}`
                  : "Rotas do servidor salvas neste aparelho"}
              </span>
            </div>
            <ul className="grid gap-1">
              {savedRoutes.map((route) => (
                <li
                  key={route.url}
                  className={`font-mono text-[11px] break-all ${
                    route.provider === "loopback"
                      ? "font-medium text-clinical-warning-ink"
                      : "text-clinical-muted"
                  }`}
                >
                  {route.provider === "loopback"
                    ? "Somente este computador"
                    : (route.label ?? route.provider)}{" "}
                  · {route.url}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {isLinked ? (
          <div
            data-testid="pairing-success"
            className="grid gap-3 rounded-md border border-clinical-success/35 bg-clinical-success-surface p-3 text-sm text-clinical-text"
          >
            <p>
              {pairingMutation.data?.message ??
                "Servidor vinculado com sucesso. Os caminhos de rede foram salvos; entre com seu perfil clínico para continuar."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Link
                className="btn-primary inline-flex min-h-10 items-center gap-1.5 rounded-md px-3 text-sm font-medium"
                to="/login"
                search={{ next: "/microphone" }}
                onClick={() => {
                  if (routeOnlyConnected && bundle) saveConnectRoutes(bundle.endpoints);
                }}
              >
                <Mic size={15} /> Entrar e usar como microfone
              </Link>
              <Link
                className="inline-flex min-h-10 items-center rounded-md border border-clinical-border bg-clinical-surface px-3 text-sm font-medium text-clinical-text hover:bg-clinical-surface-subtle"
                to="/login"
                onClick={() => {
                  if (routeOnlyConnected && bundle) saveConnectRoutes(bundle.endpoints);
                }}
              >
                Entrar no prontuário
              </Link>
            </div>
          </div>
        ) : (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              pairingMutation.mutate();
            }}
          >
            {!bundle ? (
              <div
                role="tablist"
                aria-label="Como conectar"
                className="relative flex gap-1 rounded-lg bg-clinical-surface-subtle p-1"
              >
                <SlidingIndicator
                  activeKey={method}
                  className="rounded-md bg-clinical-surface-elevated soft-shadow"
                />
                {(
                  [
                    ["link", "Tenho o link do QR"],
                    ["token", "Tenho o token"],
                  ] as const
                ).map(([value, label]) => (
                  <Button
                    key={value}
                    data-slide-key={value}
                    type="button"
                    role="tab"
                    aria-selected={method === value}
                    variant="ghost"
                    className={`relative z-10 ${method === value ? "font-semibold text-clinical-text" : "text-clinical-muted"}`}
                    onClick={() => setMethod(value)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            ) : null}
            {!bundle && method === "link" ? (
              <div className="grid gap-2">
                <Field label="Link do QR Code">
                  <Input
                    value={linkPaste}
                    placeholder="https://.../pairing#connect=..."
                    onChange={(event) => setLinkPaste(event.target.value)}
                  />
                </Field>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!linkPaste.trim()}
                  onClick={applyPastedLink}
                >
                  Abrir link de conexão
                </Button>
              </div>
            ) : (
              <>
                <Field label="Token de pareamento">
                  <Input
                    value={token}
                    required
                    autoComplete="one-time-code"
                    placeholder="pluma-..."
                    aria-describedby="pairing-token-hint"
                    onChange={(event) => setToken(event.target.value)}
                  />
                  <span id="pairing-token-hint" className="text-xs font-normal text-clinical-muted">
                    Formato pluma-…, com pelo menos 24 caracteres. O link do QR já contém o token.
                  </span>
                </Field>
                <Field label="Nome deste dispositivo">
                  <Input
                    value={deviceName}
                    placeholder="Celular consultório"
                    onChange={(event) => setDeviceName(event.target.value)}
                  />
                </Field>
                {pairingMutation.error ? (
                  <p className="text-sm text-clinical-danger-ink" role="alert">
                    {authErrorMessage(pairingMutation.error, "Não foi possível validar o token.")}
                  </p>
                ) : null}
                <Button
                  type="submit"
                  disabled={
                    identityBlocked || token.trim().length < 24 || pairingMutation.isPending
                  }
                >
                  {pairingMutation.isPending ? (
                    <ActivityIcon kind="transfer" size={16} className="text-current" />
                  ) : null}
                  {pairingMutation.isPending ? "Validando conexão..." : "Validar e conectar"}
                </Button>
              </>
            )}
            {linkError ? (
              <p className="text-xs text-clinical-danger-ink" role="alert">
                {linkError}
              </p>
            ) : null}
          </form>
        )}
      </div>
    </AuthFrame>
  );
}
