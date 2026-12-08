import { parseConnectLink } from "@medsuite/client-runtime/connection";
import type { ConnectBundle, ConnectRoute } from "@medsuite/contracts/pairing-token";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, KeyRound, Mic, Wifi } from "lucide-react";
import { useEffect, useState } from "react";
import { ActivityIcon, Badge, Button, Field, Input } from "../../components/ui/primitives";
import { consumePairingToken } from "../../lib/api";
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
  const [bundle] = useState<ConnectBundle | null>(readInitialConnectBundle);
  const [savedRoutes, setSavedRoutes] = useState<ConnectRoute[]>(() =>
    bundle ? saveConnectRoutes(bundle.endpoints) : loadSavedRoutes(),
  );
  const [token, setToken] = useState(() => bundle?.token ?? "");
  const [deviceName, setDeviceName] = useState(() =>
    bundle
      ? /Android|iPhone|iPad|Mobile/iu.test(navigator.userAgent)
        ? "Celular (Navegador)"
        : "Navegador conectado"
      : "",
  );
  const [linkPaste, setLinkPaste] = useState("");
  const [linkError, setLinkError] = useState("");
  const routeOnlyConnected = Boolean(bundle && !bundle.token);

  useEffect(() => {
    if (!bundle) return;
    if (window.location.hash || window.location.search) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, [bundle]);

  const pairingMutation = useMutation({
    mutationFn: () =>
      consumePairingToken({
        token: token.trim(),
        deviceName: deviceName.trim() || undefined,
      }),
  });

  const isLinked = routeOnlyConnected || Boolean(pairingMutation.data);

  function applyPastedLink(raw: string) {
    setLinkPaste(raw);
    const parsed = parseConnectLink(raw);
    if (!parsed) {
      setLinkError(raw.trim() ? "Link de conexão inválido." : "");
      return;
    }
    setLinkError("");
    setSavedRoutes(saveConnectRoutes(parsed.endpoints));
    if (parsed.token) setToken(parsed.token);
  }

  return (
    <AuthFrame
      icon={isLinked ? <CheckCircle2 size={24} /> : <KeyRound size={24} />}
      title={isLinked ? "Servidor conectado" : "Conectar ao servidor"}
    >
      <div className="grid gap-4" data-testid="pairing-page">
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
            <div className="flex flex-wrap gap-1.5">
              {savedRoutes.map((route) => (
                <Badge
                  key={route.url}
                  tone={
                    route.provider === "tailscale"
                      ? "green"
                      : route.provider === "lan"
                        ? "blue"
                        : "slate"
                  }
                >
                  {route.label ?? route.provider} · {route.url}
                </Badge>
              ))}
            </div>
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
              >
                <Mic size={15} /> Entrar e usar como microfone
              </Link>
              <Link
                className="inline-flex min-h-10 items-center rounded-md border border-clinical-border bg-clinical-surface px-3 text-sm font-medium text-clinical-text hover:bg-clinical-surface-subtle"
                to="/login"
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
              <Field label="Colar link do QR Code (opcional)">
                <Input
                  value={linkPaste}
                  placeholder="https://.../pairing#connect=..."
                  onChange={(event) => applyPastedLink(event.target.value)}
                />
              </Field>
            ) : null}
            {linkError ? (
              <p className="text-xs text-clinical-danger-ink" role="alert">
                {linkError}
              </p>
            ) : null}
            <Field label="Token de pareamento">
              <Input
                value={token}
                required
                autoComplete="one-time-code"
                placeholder="pep-..."
                onChange={(event) => setToken(event.target.value)}
              />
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
            <Button type="submit" disabled={token.trim().length < 24 || pairingMutation.isPending}>
              {pairingMutation.isPending ? (
                <ActivityIcon kind="transfer" size={16} className="text-current" />
              ) : null}
              {pairingMutation.isPending ? "Validando conexão..." : "Validar e conectar"}
            </Button>
            <p className="text-sm text-clinical-muted">
              O pareamento acontece uma única vez para salvar os endereços do servidor. Depois da
              validação, selecione seu perfil local para entrar.
            </p>
          </form>
        )}
      </div>
    </AuthFrame>
  );
}
