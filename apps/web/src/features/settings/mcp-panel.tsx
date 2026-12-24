import type { CreateMcpServerInput } from "@pluma/contracts/clinical/workspace-ops";
import { Dialog, DotCircle, Switch, useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Server } from "lucide-react";
import { useState } from "react";
import { useConfirmDialog } from "../../components/confirm-dialog";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { type PublicMcpServer, workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";

export function McpPanel() {
  const [editing, setEditing] = useState<PublicMcpServer | "new" | null>(null);
  const { confirm, dialog } = useConfirmDialog();
  const { toast } = useToast();
  const client = useQueryClient();
  const list = useQuery({ queryKey: workspaceKey("mcp"), queryFn: workspaceApi.listMcp });
  const refresh = () => client.invalidateQueries({ queryKey: workspaceKey("mcp") });
  const test = useMutation({ mutationFn: workspaceApi.testMcp, onSuccess: refresh });
  const remove = useMutation({
    mutationFn: workspaceApi.deleteMcp,
    onSuccess: () => {
      toast({ title: "Servidor MCP removido.", tone: "success" });
      return refresh();
    },
  });
  return (
    <Panel>
      <SectionHeader
        title="Servidores MCP da clínica"
        action={
          <Button onClick={() => setEditing("new")}>
            <Plus size={16} />
            Adicionar servidor
          </Button>
        }
      />
      <ErrorNotice
        error={list.error}
        message="Não foi possível carregar os servidores MCP."
        onRetry={() => void list.refetch()}
        className="mb-3"
      />
      <ErrorNotice
        error={test.error ?? remove.error}
        message="Não foi possível concluir a operação no servidor MCP."
        className="mb-3"
      />
      {!list.error &&
        !list.data?.servers.length &&
        (list.isPending ? (
          <RowsSkeleton label="Carregando servidores" rows={3} />
        ) : (
          <EmptyState>Nenhum servidor configurado.</EmptyState>
        ))}
      <ul className="grid gap-2">
        {list.data?.servers.map((server) => {
          const discovered = test.data?.server.id === server.id ? test.data.discoveredTools : [];
          return (
            <li key={server.id} className="grid gap-3 rounded-lg border border-clinical-border p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Server size={16} className="text-clinical-muted" />
                    <strong className="break-all">{server.name}</strong>
                    <Badge
                      tone={
                        server.lastTestStatus === "ok"
                          ? "green"
                          : server.lastTestStatus === "error"
                            ? "red"
                            : "slate"
                      }
                    >
                      {server.lastTestStatus === "ok"
                        ? "Conexão verificada"
                        : server.lastTestStatus === "error"
                          ? "Falha na conexão"
                          : "Não testado"}
                    </Badge>
                    {!server.active && <Badge>Inativo</Badge>}
                  </div>
                  <p className="mt-1 break-all text-sm text-clinical-muted">{server.url}</p>
                  {server.lastTestMessage && (
                    <p className="mt-1 text-sm text-clinical-muted">{server.lastTestMessage}</p>
                  )}
                  {discovered.length > 0 && (
                    <p className="mt-1 break-all text-sm">
                      Ferramentas encontradas: {discovered.join(", ")}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant="secondary"
                    disabled={test.isPending || remove.isPending}
                    onClick={() => test.mutate(server.id)}
                  >
                    {test.isPending && test.variables === server.id ? (
                      <>
                        <DotCircle
                          animation="ping"
                          size={16}
                          decorative
                          className="text-clinical-primary"
                        />
                        <span>Testando...</span>
                      </>
                    ) : (
                      "Testar conexão"
                    )}
                  </Button>
                  <Button variant="ghost" onClick={() => setEditing(server)}>
                    Editar
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={remove.isPending || test.isPending}
                    onClick={async () => {
                      const approved = await confirm({
                        title: "Remover servidor MCP?",
                        description: `O servidor "${server.name}" será desconectado e removido.`,
                        confirmLabel: "Remover servidor",
                        tone: "danger",
                      });
                      if (approved) remove.mutate(server.id);
                    }}
                  >
                    Remover
                  </Button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {editing && (
        <McpDialog server={editing === "new" ? null : editing} onClose={() => setEditing(null)} />
      )}
      {dialog}
    </Panel>
  );
}

function McpDialog({ server, onClose }: { server: PublicMcpServer | null; onClose: () => void }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const [configured, setConfigured] = useState(server);
  const [name, setName] = useState(server?.name ?? "");
  const [url, setUrl] = useState(server?.url ?? "");
  const [secret, setSecret] = useState("");
  const [show, setShow] = useState(false);
  const [clearSecret, setClearSecret] = useState(false);
  const [active, setActive] = useState(server?.active ?? true);
  const [allowAll, setAllowAll] = useState(server?.allowAllFutureTools ?? false);
  const [toolText, setToolText] = useState(server?.allowedTools.join("\n") ?? "");
  const save = useMutation({
    mutationFn: async (test: boolean) => {
      const input: CreateMcpServerInput = {
        name: name.trim(),
        url: url.trim(),
        authHeaderSecret: secret.trim() || null,
        active,
        allowAllFutureTools: allowAll,
        allowedTools: [
          ...new Set(
            toolText
              .split(/[\n,]+/u)
              .map((tool) => tool.trim())
              .filter(Boolean),
          ),
        ],
      };
      const { authHeaderSecret, ...settings } = input;
      const result = configured
        ? await workspaceApi.updateMcp(configured.id, {
            ...settings,
            ...(clearSecret || authHeaderSecret ? { authHeaderSecret } : {}),
          })
        : await workspaceApi.createMcp(input);
      if (!configured) {
        toast({ title: "Servidor MCP adicionado.", tone: "success" });
      } else if (configured.active !== result.server.active) {
        toast({
          title: result.server.active ? "Servidor MCP ativado." : "Servidor MCP desativado.",
          tone: "success",
        });
      }
      setConfigured(result.server);
      setSecret("");
      setClearSecret(false);
      if (test) return workspaceApi.testMcp(result.server.id);
      onClose();
      return null;
    },
    onSettled: () => client.invalidateQueries({ queryKey: workspaceKey("mcp") }),
  });
  return (
    <Dialog
      open
      title={server ? "Editar servidor MCP" : "Adicionar servidor MCP"}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
    >
      <form
        className="grid gap-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(false);
        }}
      >
        <Field label="Nome">
          <Input
            required
            placeholder="pacs"
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="URL do servidor">
          <Input
            required
            type="url"
            placeholder="https://servidor.exemplo/mcp"
            maxLength={500}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </Field>
        <div className="grid gap-2">
          <Field label="Segredo (header Authorization)">
            <Input
              type={show ? "text" : "password"}
              spellCheck={false}
              autoComplete="off"
              placeholder={configured?.hasSecret ? "Segredo já configurado" : undefined}
              disabled={clearSecret}
              maxLength={500}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" type="button" onClick={() => setShow(!show)}>
              {show ? "Ocultar" : "Mostrar"}
            </Button>
            {configured?.hasSecret && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={clearSecret}
                  onChange={(event) => {
                    setClearSecret(event.target.checked);
                    if (event.target.checked) setSecret("");
                  }}
                />
                Remover segredo salvo
              </label>
            )}
          </div>
        </div>
        <Switch label="Ativo" checked={active} onChange={setActive} />
        <Switch
          label="Todas, inclusive as que o servidor adicionar depois"
          checked={allowAll}
          onChange={setAllowAll}
        />
        {!allowAll && (
          <Field label="Ferramentas permitidas">
            <Textarea
              placeholder="Um nome de ferramenta por linha"
              value={toolText}
              onChange={(event) => setToolText(event.target.value)}
            />
          </Field>
        )}
        <ErrorNotice
          error={save.error}
          message="Não foi possível salvar o servidor MCP. Confira os dados e tente novamente."
        />
        {save.data && (
          <output className="block text-sm">
            <span className="block">{save.data.server.lastTestMessage}</span>
            {save.data.discoveredTools.length > 0 && (
              <span className="block break-words">
                Ferramentas encontradas: {save.data.discoveredTools.join(", ")}
              </span>
            )}
          </output>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!name.trim() || !url.trim() || save.isPending}>
            Salvar servidor
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={!name.trim() || !url.trim() || save.isPending}
            onClick={() => save.mutate(true)}
          >
            {save.isPending && save.variables ? (
              <>
                <DotCircle
                  animation="ping"
                  size={16}
                  decorative
                  className="text-clinical-primary"
                />
                <span>Testando...</span>
              </>
            ) : (
              "Salvar e testar conexão"
            )}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
