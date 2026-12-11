import {
  classifyOriginProvider,
  deduplicateConnectRoutes,
  encodeConnectLink,
  normalizeRouteOrigin,
  prioritizeConnectRoutes,
  type RouteOrderPreference,
} from "@medsuite/client-runtime/connection";
import type { ConnectRoute, ConnectRouteProvider } from "@medsuite/contracts/pairing-token";
import { Dialog } from "@medsuite/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Copy, QrCode, RefreshCw, Smartphone, Wifi } from "lucide-react";
import { useMemo, useState } from "react";
import { ActivityIcon, Badge, Button, Field, Input, Select } from "../../components/ui/primitives";
import { createPairingToken, getEnvironment, queryKeys } from "../../lib/api";
import { encodeQrMatrix, qrMatrixToSvgPath } from "../../lib/qr-svg";
import { loadRoutePreference, saveRoutePreference } from "../../lib/saved-routes";
import { copyText } from "./copy-text";

const providerBadgeMeta: Record<
  ConnectRouteProvider,
  { label: string; tone: "green" | "blue" | "amber" | "slate" }
> = {
  tailscale: { label: "Tailscale", tone: "green" },
  lan: { label: "Rede local (LAN)", tone: "blue" },
  manual: { label: "HTTPS / Personalizado", tone: "blue" },
  loopback: { label: "Somente este computador", tone: "amber" },
};

function buildConnectQr(input: {
  token: string | undefined;
  endpoints: readonly ConnectRoute[];
  label: string;
  scheme: "web" | "app";
  preference: RouteOrderPreference;
}) {
  try {
    const link = encodeConnectLink(
      {
        token: input.token,
        endpoints: input.endpoints,
        label: input.label,
        scheme: input.scheme,
      },
      input.preference,
    );
    const svg = qrMatrixToSvgPath(encodeQrMatrix(link));
    return { link, ...svg, error: null as string | null };
  } catch (error) {
    return {
      link: "",
      size: 0,
      path: "",
      error: error instanceof Error ? error.message : "Não foi possível gerar o QR Code.",
    };
  }
}

export function ConnectDeviceQrCard({
  canMintToken,
  compact = false,
  onOpenAccess,
}: {
  canMintToken: boolean;
  compact?: boolean;
  onOpenAccess?: () => void;
}) {
  const client = useQueryClient();
  const [deviceLabel, setDeviceLabel] = useState("");
  const [preference, setPreference] = useState<RouteOrderPreference>(loadRoutePreference);
  const [scheme, setScheme] = useState<"web" | "app">("web");
  const [minted, setMinted] = useState<{
    token: string;
    expiresAt: string;
    routes: ConnectRoute[];
  } | null>(null);
  const [copiedKind, setCopiedKind] = useState<"link" | "token" | null>(null);

  const environmentQuery = useQuery({
    queryKey: queryKeys.environment,
    queryFn: ({ signal }) => getEnvironment(signal),
    staleTime: 60_000,
  });

  const createToken = useMutation({
    gcTime: 0,
    mutationFn: () =>
      createPairingToken({
        ...(deviceLabel.trim() ? { label: deviceLabel.trim() } : {}),
        ttlMinutes: 10,
      }),
    onSuccess: (value) => {
      setMinted({
        token: value.token,
        expiresAt: value.pairingToken.expiresAt,
        routes: value.connectRoutes ?? [],
      });
      setCopiedKind(null);
      void client.invalidateQueries({ queryKey: queryKeys.pairingTokens });
    },
  });

  const envRoutes: ConnectRoute[] = useMemo(() => {
    const discovered = (environmentQuery.data?.endpoints ?? []).map((endpoint) => ({
      url: endpoint.httpBaseUrl,
      provider: endpoint.provider,
      label: endpoint.label,
    }));
    const currentOrigin = normalizeRouteOrigin(window.location.origin);
    const currentRoute: ConnectRoute[] = currentOrigin
      ? [{ url: currentOrigin, provider: classifyOriginProvider(currentOrigin) }]
      : [];
    const merged = deduplicateConnectRoutes([
      ...(minted?.routes ?? []),
      ...discovered,
      ...currentRoute,
    ]);
    const hasRemote = merged.some((route) => route.provider !== "loopback");
    if (!hasRemote) {
      return deduplicateConnectRoutes([...currentRoute, ...merged]);
    }
    return prioritizeConnectRoutes(
      merged.filter((route) => route.provider !== "loopback"),
      preference,
    );
  }, [environmentQuery.data?.endpoints, minted?.routes, preference]);

  const localOnly =
    envRoutes.length > 0 && envRoutes.every((route) => route.provider === "loopback");
  const serverLabel = environmentQuery.data?.environment.label ?? "Pluma Health";

  const qrResult = useMemo(() => {
    if (!envRoutes.length) return null;
    if (canMintToken && !minted) return null;
    return buildConnectQr({
      token: minted?.token,
      endpoints: envRoutes,
      label: serverLabel,
      scheme,
      preference,
    });
  }, [canMintToken, envRoutes, serverLabel, minted, preference, scheme]);

  const copyLink = useMutation({
    mutationFn: async (payload: { kind: "link" | "token"; text: string }) => {
      await copyText(payload.text);
      return payload.kind;
    },
    onSuccess: (kind) => setCopiedKind(kind),
  });

  const failure = createToken.error ?? copyLink.error ?? environmentQuery.error;

  return (
    <div className="grid gap-4" data-testid="server-connect-qr-card">
      <div className="grid gap-2">
        <p className="text-sm text-clinical-muted">
          O QR Code inclui os endereços de acesso configurados no servidor.
        </p>
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Caminhos incluídos no QR">
          <Wifi size={14} className="text-clinical-muted" aria-hidden="true" />
          {envRoutes.map((route) => {
            const meta = providerBadgeMeta[route.provider];
            return (
              <Badge key={route.url} tone={meta.tone}>
                {route.label ?? meta.label}: {route.url}
              </Badge>
            );
          })}
        </div>
        {localOnly ? (
          <div className="grid gap-1 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface px-3 py-2 text-xs text-clinical-warning-ink">
            <p>
              Este endereço funciona somente neste computador. Configure o acesso HTTPS para
              conectar o celular.
            </p>
            <Link
              to="/settings"
              search={{ section: "access" }}
              onClick={onOpenAccess}
              className="w-fit font-semibold underline underline-offset-2"
            >
              Configurar acesso local e Tailscale
            </Link>
          </div>
        ) : null}
      </div>

      <div className={`grid gap-3 ${compact ? "" : "sm:grid-cols-2"}`}>
        {canMintToken ? (
          <Field label="Nome do celular (opcional)">
            <Input
              maxLength={120}
              placeholder="Ex.: Celular consultório 1"
              value={deviceLabel}
              onChange={(event) => setDeviceLabel(event.target.value)}
            />
          </Field>
        ) : null}
        <Field label="Prioridade de conexão">
          <Select
            value={preference}
            onChange={(event) => {
              const value = event.target.value;
              const next: RouteOrderPreference =
                value === "lan-first" || value === "tailscale-first" ? value : "auto";
              setPreference(next);
              saveRoutePreference(next);
            }}
          >
            <option value="auto">Automático (Tailscale HTTPS + fallback LAN)</option>
            <option value="lan-first">Rede local (LAN) primeiro</option>
            <option value="tailscale-first">Tailscale primeiro</option>
          </Select>
        </Field>
        <Field label="Formato do QR Code">
          <Select
            value={scheme}
            onChange={(event) => setScheme(event.target.value === "app" ? "app" : "web")}
          >
            <option value="web">Universal (câmera do celular, navegador ou app Android)</option>
            <option value="app">Direto para o app Android</option>
          </Select>
        </Field>
      </div>

      {canMintToken ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={createToken.isPending}
            onClick={() => createToken.mutate()}
            data-testid="generate-connect-qr"
          >
            {createToken.isPending ? (
              <ActivityIcon kind="load" size={16} className="text-current" />
            ) : minted ? (
              <RefreshCw size={16} />
            ) : (
              <QrCode size={16} />
            )}
            {createToken.isPending
              ? "Gerando QR Code..."
              : minted
                ? "Gerar novo QR Code de conexão"
                : "Gerar QR Code de conexão"}
          </Button>
          {minted ? (
            <span className="text-xs text-clinical-muted">
              Token único válido até {new Date(minted.expiresAt).toLocaleTimeString("pt-BR")}
            </span>
          ) : null}
        </div>
      ) : null}

      {qrResult && !qrResult.error ? (
        <div className="grid gap-4 rounded-xl border border-clinical-border bg-clinical-surface-subtle p-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
          <div className="mx-auto rounded-xl border border-clinical-border bg-white p-3 text-black shadow-xs">
            {/* eslint-disable jsx-a11y/prefer-tag-over-role -- The server connection QR is inline SVG geometry; img role exposes its accessible label. */}
            <svg
              role="img"
              aria-label="QR Code de conexão única ao servidor Pluma Health"
              data-testid="server-connect-qr"
              viewBox={`0 0 ${qrResult.size} ${qrResult.size}`}
              shapeRendering="crispEdges"
              className="size-48 max-w-full"
            >
              <rect width={qrResult.size} height={qrResult.size} fill="#fff" />
              <path d={qrResult.path} fill="currentColor" />
            </svg>
            {/* eslint-enable jsx-a11y/prefer-tag-over-role */}
          </div>
          <div className="grid min-w-0 gap-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-clinical-text">
              <Smartphone size={16} className="text-clinical-primary" />
              <span>Aponte a câmera do celular ou cole no app Android</span>
            </div>
            <p className="text-xs text-clinical-muted">
              O celular salva a lista de rotas automaticamente e entra na tela de login do seu
              perfil. Depois disso, basta abrir o app ou a função Microfone sem configurar endereços
              novamente.
            </p>
            <Field label="Link de conexão única">
              <Input readOnly value={qrResult.link} data-testid="server-connect-link" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => copyLink.mutate({ kind: "link", text: qrResult.link })}
              >
                {copiedKind === "link" ? <Check size={14} /> : <Copy size={14} />}
                {copiedKind === "link" ? "Link copiado" : "Copiar link"}
              </Button>
              {minted ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => copyLink.mutate({ kind: "token", text: minted.token })}
                >
                  {copiedKind === "token" ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKind === "token" ? "Token copiado" : "Copiar apenas token"}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : qrResult?.error ? (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {qrResult.error}
        </p>
      ) : null}

      {failure ? (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {failure.message}
        </p>
      ) : null}
    </div>
  );
}

export function ConnectPhoneModal({
  open,
  canMintToken,
  onClose,
}: {
  open: boolean;
  canMintToken: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} title="Conectar celular ao servidor" onClose={onClose}>
      <div className="p-4 sm:p-5">
        <ConnectDeviceQrCard canMintToken={canMintToken} compact onOpenAccess={onClose} />
      </div>
    </Dialog>
  );
}

export function ConnectPhoneDialogButton({
  canMintToken,
  label = "Conectar celular (QR)",
}: {
  canMintToken: boolean;
  label?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        data-testid="open-server-connect-qr"
        onClick={() => setOpen(true)}
      >
        <QrCode size={16} />
        {label}
      </Button>
      <ConnectPhoneModal open={open} canMintToken={canMintToken} onClose={() => setOpen(false)} />
    </>
  );
}
