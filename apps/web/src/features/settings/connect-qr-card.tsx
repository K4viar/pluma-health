import {
  encodeConnectLink,
  mobileConnectRoutes,
  prioritizeConnectRoutes,
  type RouteOrderPreference,
} from "@pluma/client-runtime/connection";
import type { ConnectRoute, ConnectRouteProvider } from "@pluma/contracts/pairing-token";
import { BlurSwap, Dialog } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Copy, QrCode, RefreshCw, Smartphone, Wifi } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIcon, Button, Field, Input, Select } from "../../components/ui/primitives";
import { createPairingToken, getEnvironment, queryKeys } from "../../lib/api";
import { encodeQrMatrix, qrMatrixToSvgPath } from "../../lib/qr-svg";
import { loadRoutePreference, saveRoutePreference } from "../../lib/saved-routes";
import { copyText } from "./copy-text";
import { authErrorMessage } from "../auth/auth-error";
import { RowsSkeleton } from "../ui-feedback";

const providerLabels: Record<ConnectRouteProvider, string> = {
  tailscale: "Tailscale",
  lan: "Rede local (LAN)",
  manual: "HTTPS / Personalizado",
  loopback: "Somente este computador",
};

function buildConnectQr(input: {
  token: string | undefined;
  endpoints: readonly ConnectRoute[];
  label: string;
  environmentId: string | undefined;
  preference: RouteOrderPreference;
}) {
  let link = "";
  try {
    link = encodeConnectLink(
      {
        token: input.token,
        endpoints: input.endpoints,
        label: input.label,
        environmentId: input.environmentId,
      },
      input.preference,
    );
    const svg = qrMatrixToSvgPath(encodeQrMatrix(link));
    return { link, ...svg, error: null as string | null };
  } catch (error) {
    return {
      link,
      size: 0,
      path: "",
      error: authErrorMessage(error, "Não foi possível gerar o QR Code."),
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
  const [minted, setMinted] = useState<{
    token: string;
    expiresAt: string;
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
    return prioritizeConnectRoutes(mobileConnectRoutes(discovered), preference);
  }, [environmentQuery.data?.endpoints, preference]);

  const localOnly = environmentQuery.isSuccess && !envRoutes.length;
  const serverLabel = environmentQuery.data?.environment.label ?? "Pluma Health";
  const environmentId = environmentQuery.data?.environment.environmentId;

  const qrResult = useMemo(() => {
    if (!envRoutes.length) return null;
    if (canMintToken && !minted) return null;
    return buildConnectQr({
      token: minted?.token,
      endpoints: envRoutes,
      label: serverLabel,
      environmentId,
      preference,
    });
  }, [canMintToken, envRoutes, serverLabel, environmentId, minted, preference]);

  const copyLink = useMutation({
    mutationFn: async (payload: { kind: "link" | "token"; text: string }) => {
      await copyText(payload.text);
      return payload.kind;
    },
    onSuccess: (kind) => setCopiedKind(kind),
  });

  const failure = createToken.error ?? copyLink.error ?? environmentQuery.error;

  // A minted token lives 10 minutes; after that the QR/link must stop
  // looking valid instead of failing only on the phone.
  const [expiredToken, setExpiredToken] = useState<string | null>(null);
  const generateButtonRef = useRef<HTMLButtonElement>(null);
  const qrControlsRef = useRef<HTMLDivElement>(null);
  const shouldRestoreFocusOnExpiry = useRef(false);
  const expiresAtMs = minted ? Date.parse(minted.expiresAt) : Number.NaN;
  const expired = minted !== null && expiredToken === minted.token;
  useEffect(() => {
    if (!minted || !Number.isFinite(expiresAtMs) || expired) return undefined;
    const delay = Math.max(0, expiresAtMs - Date.now() + 50);
    const token = minted.token;
    const timer = window.setTimeout(() => {
      const active = document.activeElement;
      shouldRestoreFocusOnExpiry.current = Boolean(
        active instanceof Node && qrControlsRef.current?.contains(active),
      );
      setExpiredToken(token);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [minted, expiresAtMs, expired]);
  useEffect(() => {
    if (expired && shouldRestoreFocusOnExpiry.current) {
      shouldRestoreFocusOnExpiry.current = false;
      generateButtonRef.current?.focus();
    }
  }, [expired]);

  return (
    <div className="grid gap-4" data-testid="server-connect-qr-card">
      <div className="grid gap-2">
        {environmentQuery.isPending ? (
          <RowsSkeleton label="Verificando endereços do servidor" rows={2} />
        ) : null}
        {envRoutes.length > 0 ? (
          <div className="flex min-w-0 items-start gap-2" aria-label="Caminhos incluídos no QR">
            <Wifi size={14} className="mt-1 shrink-0 text-clinical-muted" aria-hidden="true" />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
              {envRoutes.map((route) => (
                <span
                  key={route.url}
                  className={`font-mono text-[11px] break-all ${
                    route.provider === "loopback"
                      ? "font-medium text-clinical-warning-ink"
                      : "text-clinical-muted"
                  }`}
                >
                  {route.provider === "loopback"
                    ? providerLabels.loopback
                    : (route.label ?? providerLabels[route.provider])}
                  : {route.url}
                </span>
              ))}
            </div>
          </div>
        ) : null}
        {localOnly ? (
          <div className="grid gap-1 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface px-3 py-2 text-xs text-clinical-warning-ink">
            <p>
              Configure um endereço HTTPS para conectar o celular pela rede da clínica ou pelo
              Tailscale.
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

      {envRoutes.length > 0 ? (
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
              <option value="auto">Automático</option>
              <option value="lan-first">Rede local (LAN) primeiro</option>
              <option value="tailscale-first">Tailscale primeiro</option>
            </Select>
          </Field>
        </div>
      ) : null}

      {canMintToken && envRoutes.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={generateButtonRef}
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
            <span
              className={
                expired
                  ? "text-xs font-medium text-clinical-danger-ink"
                  : "text-xs text-clinical-muted"
              }
              role={expired ? "alert" : undefined}
            >
              {expired
                ? `QR expirado às ${new Date(minted.expiresAt).toLocaleTimeString("pt-BR")}. Gere um novo QR Code de conexão.`
                : `Token único válido até ${new Date(minted.expiresAt).toLocaleTimeString("pt-BR")}`}
            </span>
          ) : null}
        </div>
      ) : null}

      {qrResult?.link ? (
        <div
          ref={qrControlsRef}
          aria-disabled={expired || undefined}
          className={`flex min-w-0 flex-wrap items-center gap-4 rounded-xl border border-clinical-border bg-clinical-surface-subtle p-4 ${expired ? "opacity-50 grayscale" : ""}`}
        >
          {!qrResult.error && (
            <div className="mx-auto min-w-0 rounded-xl border border-clinical-border bg-white p-3 text-black shadow-xs">
              {/* eslint-disable jsx-a11y/prefer-tag-over-role -- The server connection QR is inline SVG geometry; img role exposes its accessible label. */}
              <svg
                role="img"
                aria-label="QR Code de conexão única ao servidor Pluma Health"
                data-testid="server-connect-qr"
                viewBox={`0 0 ${qrResult.size} ${qrResult.size}`}
                shapeRendering="crispEdges"
                width={Math.max(192, qrResult.size * 3)}
                className="h-auto max-w-full"
              >
                <rect width={qrResult.size} height={qrResult.size} fill="#fff" />
                <path d={qrResult.path} fill="currentColor" />
              </svg>
              {/* eslint-enable jsx-a11y/prefer-tag-over-role */}
            </div>
          )}
          <div className="grid min-w-0 flex-1 basis-56 gap-2.5">
            <div className="flex items-start gap-2 text-sm font-semibold text-clinical-text">
              <Smartphone size={16} className="mt-0.5 shrink-0 text-clinical-primary" />
              <span>
                {expired
                  ? "QR expirado. Gere um novo QR Code de conexão."
                  : qrResult.error
                    ? "O QR não coube. Copie o link e cole no app Android."
                    : "Escaneie o QR no app Android ou na câmera do celular"}
              </span>
            </div>
            <p className="text-xs text-clinical-muted">
              Confirme o endereço da clínica no celular e entre com sua conta.
            </p>
            <Field label="Link de conexão única">
              <Input
                readOnly
                disabled={expired}
                value={qrResult.link}
                data-testid="server-connect-link"
              />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={expired}
                onClick={() => copyLink.mutate({ kind: "link", text: qrResult.link })}
              >
                <BlurSwap swapKey={copiedKind === "link" ? "copiado" : "copiar"}>
                  {copiedKind === "link" ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKind === "link" ? "Link copiado" : "Copiar link"}
                </BlurSwap>
              </Button>
              {minted ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={expired}
                  onClick={() => copyLink.mutate({ kind: "token", text: minted.token })}
                >
                  <BlurSwap swapKey={copiedKind === "token" ? "copiado" : "copiar"}>
                    {copiedKind === "token" ? <Check size={14} /> : <Copy size={14} />}
                    {copiedKind === "token" ? "Token copiado" : "Copiar apenas token"}
                  </BlurSwap>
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
          {authErrorMessage(failure, "Não foi possível gerar o QR Code. Tente novamente.")}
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
