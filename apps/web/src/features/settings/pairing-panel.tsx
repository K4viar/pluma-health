import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useConfirmDialog } from "../../components/confirm-dialog";
import { Button, Panel } from "../../components/ui/primitives";
import { listPairingTokens, queryKeys, revokePairingToken } from "../../lib/api";
import { ConnectDeviceQrCard } from "./connect-qr-card";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";

export function PairingPanel() {
  const { confirm, dialog } = useConfirmDialog();
  const client = useQueryClient();
  const tokens = useQuery({ queryKey: queryKeys.pairingTokens, queryFn: listPairingTokens });
  const revoke = useMutation({
    mutationFn: revokePairingToken,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.pairingTokens }),
  });

  return (
    <Panel>
      <h2 className="text-lg font-semibold">Conectar celular e dispositivos (QR Code)</h2>
      <div className="mt-3 grid gap-5">
        <ConnectDeviceQrCard canMintToken />
        <ErrorNotice
          error={tokens.error}
          message="Não foi possível carregar o histórico de pareamentos."
          onRetry={() => void tokens.refetch()}
        />
        <ErrorNotice
          error={revoke.error}
          message="Não foi possível revogar o pareamento. Ele continua válido."
        />
        {tokens.isPending ? (
          <RowsSkeleton label="Carregando histórico de pareamentos" rows={2} />
        ) : null}
        {tokens.data?.pairingTokens.length ? (
          <div className="grid gap-2 border-t border-clinical-border pt-4">
            <h3 className="text-sm font-semibold text-clinical-text">Histórico de pareamentos</h3>
            <ul className="grid gap-2">
              {tokens.data.pairingTokens.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-clinical-border p-3 text-sm"
                >
                  <span>
                    {entry.deviceName ?? entry.label ?? "Dispositivo"} · final {entry.tokenLastFour}{" "}
                    ·{" "}
                    {entry.consumedAt
                      ? "Conectado"
                      : entry.revokedAt
                        ? "Revogado"
                        : "Expira em " + new Date(entry.expiresAt).toLocaleString("pt-BR")}
                  </span>
                  {!entry.consumedAt && !entry.revokedAt ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={revoke.isPending}
                      onClick={async () => {
                        const confirmed = await confirm({
                          title: "Revogar pareamento?",
                          description:
                            "Este código de pareamento deixará de funcionar e um novo precisará ser gerado para conectar o dispositivo.",
                          confirmLabel: "Revogar pareamento",
                          tone: "danger",
                        });
                        if (confirmed) revoke.mutate(entry.id);
                      }}
                    >
                      Revogar pareamento
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      {dialog}
    </Panel>
  );
}
