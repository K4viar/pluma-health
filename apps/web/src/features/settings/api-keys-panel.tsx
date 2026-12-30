import type { ApiKeyScope } from "@pluma/contracts/clinical/workspace-ops";
import { Dialog, useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Plus } from "lucide-react";
import { useState } from "react";
import { useConfirmDialog } from "../../components/confirm-dialog";
import {
  ActivityIcon,
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
} from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import { withAsyncCleanup } from "../../lib/async-cleanup";

const scopes = [
  ["patients:read", "Ler pacientes"],
  ["patients:write", "Alterar pacientes"],
  ["appointments:read", "Ler agendamentos"],
  ["appointments:write", "Alterar agendamentos"],
  ["encounters:read", "Ler atendimentos"],
  ["encounters:write", "Alterar atendimentos"],
  ["library:read", "Ler biblioteca"],
  ["library:write", "Alterar biblioteca"],
  ["assistant:read", "Ler assistente"],
  ["assistant:write", "Alterar assistente"],
  ["medcalc:evaluate", "Executar cálculos"],
  ["audit:read", "Ler auditoria"],
] as const satisfies readonly (readonly [ApiKeyScope, string])[];

export function ApiKeysPanel() {
  const [adding, setAdding] = useState(false);
  const { confirm, dialog } = useConfirmDialog();
  const { toast } = useToast();
  const client = useQueryClient();
  const list = useQuery({ queryKey: workspaceKey("keys"), queryFn: workspaceApi.listKeys });
  const revoke = useMutation({
    mutationFn: workspaceApi.revokeKey,
    onSuccess: () => {
      toast({ title: "Chave de API revogada.", tone: "success" });
      return client.invalidateQueries({ queryKey: workspaceKey("keys") });
    },
  });
  return (
    <Panel>
      <SectionHeader
        title="Chaves de API"
        action={
          <Button onClick={() => setAdding(true)}>
            <Plus size={16} />
            Nova chave
          </Button>
        }
      />
      <ErrorNotice
        error={list.error}
        message="Não foi possível carregar as chaves de API."
        onRetry={() => void list.refetch()}
        className="mb-3"
      />
      <ErrorNotice
        error={revoke.error}
        message="Não foi possível revogar a chave. Ela continua ativa."
        className="mb-3"
      />
      {!list.error &&
        !list.data?.keys.length &&
        (list.isPending ? (
          <RowsSkeleton label="Carregando chaves" rows={3} />
        ) : (
          <EmptyState>Nenhuma chave criada.</EmptyState>
        ))}
      <ul className="grid gap-2">
        {list.data?.keys.map((key) => (
          <li
            key={key.id}
            className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-clinical-border p-3"
          >
            <div className="grid min-w-0 gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <KeyRound size={15} className="text-clinical-muted" />
                <strong className="break-all">{key.name}</strong>
                {key.revokedAt ? <Badge tone="slate">Revogada</Badge> : null}
              </div>
              <p className="text-sm text-clinical-muted">
                <code>{key.tokenPrefix}…</code> · {key.keyType === "member" ? "Membro" : "Sistema"}
              </p>
              <p className="text-sm text-clinical-muted">
                Permissões:{" "}
                {key.scopes
                  .map((scope) => scopes.find(([value]) => value === scope)?.[1] ?? scope)
                  .join(", ")}
              </p>
            </div>
            {!key.revokedAt && (
              <Button
                variant="ghost"
                disabled={revoke.isPending}
                onClick={async () => {
                  const approved = await confirm({
                    title: "Revogar chave de API?",
                    description: `A chave "${key.name}" deixará de funcionar imediatamente.`,
                    confirmLabel: "Revogar chave",
                    tone: "danger",
                  });
                  if (approved) revoke.mutate(key.id);
                }}
              >
                Revogar chave
              </Button>
            )}
          </li>
        ))}
      </ul>
      {adding && <NewKeyDialog onClose={() => setAdding(false)} />}
      {dialog}
    </Panel>
  );
}

function NewKeyDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const [name, setName] = useState("");
  const [keyType, setKeyType] = useState<"member" | "system">("member");
  const [selected, setSelected] = useState<ApiKeyScope[]>([]);
  const [token, setToken] = useState("");
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState(false);
  async function createKey() {
    setPending(true);
    setFeedback("");
    await withAsyncCleanup(
      async () => {
        try {
          const result = await workspaceApi.createKey({
            name: name.trim(),
            keyType,
            scopes: selected,
          });
          setToken(result.token);
          void client.invalidateQueries({ queryKey: workspaceKey("keys") });
        } catch {
          setFeedback("Não foi possível gerar a chave. Confira os dados e tente novamente.");
        }
      },
      async () => {
        setPending(false);
      },
    );
  }
  return (
    <Dialog
      open
      title={token ? "Copie a chave agora" : "Nova chave de API"}
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      {token ? (
        <div className="grid gap-4 p-5">
          <p className="text-sm text-clinical-muted">A chave completa é exibida uma única vez.</p>
          <Field label="Chave">
            <Input
              readOnly
              value={token}
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
              onFocus={(event) => event.target.select()}
            />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(token);
                  setFeedback("Chave copiada.");
                } catch {
                  setFeedback("Selecione e copie a chave manualmente.");
                }
              }}
            >
              <Copy size={16} />
              Copiar chave
            </Button>
            <Button onClick={onClose}>Fechar</Button>
          </div>
          {feedback && <output className="block text-sm">{feedback}</output>}
        </div>
      ) : (
        <form
          className="grid gap-4 p-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && name.trim() && selected.length) void createKey();
          }}
        >
          <Field label="Nome">
            <Input
              required
              value={name}
              maxLength={160}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="Tipo de chave">
            <Select
              value={keyType}
              onChange={(event) =>
                setKeyType(event.target.value === "system" ? "system" : "member")
              }
            >
              <option value="member">Membro — age em nome de um profissional</option>
              <option value="system">Sistema — integração automática, sem usuário</option>
            </Select>
          </Field>
          <fieldset className="grid gap-2 rounded-lg border border-clinical-border p-3">
            <legend className="px-1 text-sm font-semibold">Permissões da chave</legend>
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={selected.length === scopes.length}
                onChange={(event) =>
                  setSelected(event.target.checked ? scopes.map(([scope]) => scope) : [])
                }
              />
              Marcar todas
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {scopes.map(([scope, label]) => (
                <label className="flex min-h-8 items-center gap-2 text-sm" key={scope}>
                  <input
                    type="checkbox"
                    checked={selected.includes(scope)}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? [...selected, scope]
                          : selected.filter((item) => item !== scope),
                      )
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          {feedback && (
            <p role="alert" className="text-sm">
              {feedback}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={pending || !name.trim() || !selected.length}>
              {pending ? (
                <>
                  <ActivityIcon kind="process" size={16} className="text-current" />
                  <span>Gerando...</span>
                </>
              ) : (
                "Gerar chave"
              )}
            </Button>
          </div>
          {!name.trim() || !selected.length ? (
            <p className="text-sm text-clinical-muted">
              {!name.trim()
                ? "Informe um nome para a chave."
                : "Selecione ao menos uma permissão para gerar a chave."}
            </p>
          ) : null}
        </form>
      )}
    </Dialog>
  );
}
