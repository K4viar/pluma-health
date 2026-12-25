import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Schema, Struct } from "effect";
import {
  apiKeyRecordSchema,
  apiKeyScopeSchema,
  mcpServerConfigSchema,
} from "@pluma/contracts/clinical/workspace-ops";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { Hub } from "../../hub";
import type { ScreenProps } from "../../navigation";
import { Action, EmptyState, Field, Message, Section, SwitchRow } from "../../ui";
import { Choices, Load, Save } from "../controls";
import { GoogleCalendar } from "./google-calendar";
const ok = Schema.Struct({ ok: Schema.Literal(true) });
const key = apiKeyRecordSchema.mapFields(Struct.omit(["tokenHash"]));
const server = mcpServerConfigSchema
  .mapFields(Struct.omit(["authHeaderSecret"]))
  .pipe(Schema.fieldsAssign({ hasSecret: Schema.Boolean }));
const serverResult = Schema.Struct({ server });
const api = "/api/integrations/";
const scopeLabels: Record<typeof apiKeyScopeSchema.Type, string> = {
  "patients:read": "Ler pacientes",
  "patients:write": "Editar pacientes",
  "appointments:read": "Ler agenda",
  "appointments:write": "Editar agenda",
  "encounters:read": "Ler atendimentos",
  "encounters:write": "Editar atendimentos",
  "library:read": "Ler biblioteca",
  "library:write": "Editar biblioteca",
  "assistant:read": "Ler assistente",
  "assistant:write": "Usar assistente",
  "medcalc:evaluate": "Calcular escores",
  "audit:read": "Ler auditoria",
};
function ApiKeys({ hub }: { hub: Hub }) {
  const q = useQuery({
    queryKey: ["api-keys"],
    queryFn: () => hub.request(api + "api-keys", Schema.Struct({ keys: Schema.Array(key) })),
  });
  const [name, setName] = useState(""),
    [kind, setKind] = useState<"member" | "system">("member"),
    [scopes, setScopes] = useState<Array<typeof apiKeyScopeSchema.Type>>([]),
    [token, setToken] = useState("");
  return (
    <Section title="Chaves de API">
      <Load query={q}>
        {(r) =>
          r.keys.length === 0 ? (
            <EmptyState title="Nenhuma chave de API">
              Crie uma chave abaixo para conectar uma integração.
            </EmptyState>
          ) : (
            r.keys.map((k) => (
              <Section key={k.id} title={k.name}>
                <Message>
                  {k.tokenPrefix} · {k.scopes.map((scope) => scopeLabels[scope]).join(", ")}
                </Message>
                {k.revokedAt ? (
                  <Message>Revogada</Message>
                ) : (
                  <Save
                    size="sm"
                    variant="danger"
                    label="Revogar chave"
                    confirm={"Revogar o acesso de “" + k.name + "”?"}
                    run={() => hub.request(api + "api-keys/" + k.id, ok, { method: "DELETE" })}
                  />
                )}
              </Section>
            ))
          )
        }
      </Load>
      <Field label="Nome da chave" value={name} onChangeText={setName} />
      <Choices
        label="Tipo"
        values={[
          ["member", "Membro"],
          ["system", "Sistema"],
        ]}
        value={kind}
        change={setKind}
      />

      {apiKeyScopeSchema.literals.map((s) => (
        <Action
          key={s}
          secondary
          checked={scopes.includes(s)}
          label={scopeLabels[s]}
          onPress={() =>
            setScopes(scopes.includes(s) ? scopes.filter((v) => v !== s) : [...scopes, s])
          }
        />
      ))}
      <Save
        label="Criar chave de API"
        disabled={!name.trim() || !scopes.length}
        run={() =>
          hub.request(api + "api-keys", Schema.Struct({ key, token: Schema.String }), {
            method: "POST",
            body: { name, keyType: kind, scopes },
          })
        }
        done={(r) => {
          setToken(r.token);
          setName("");
          setScopes([]);
        }}
      />

      {!!token && (
        <>
          <Message>Guarde esta chave. Ela é exibida uma vez.</Message>
          <Message>{token}</Message>
          <Action label="Ocultar chave" onPress={() => setToken("")} />
        </>
      )}
    </Section>
  );
}
function McpForm({
  hub,
  initial,
  close,
}: {
  hub: Hub;
  initial?: typeof server.Type | undefined;
  close: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? ""),
    [url, setUrl] = useState(initial?.url ?? ""),
    [secret, setSecret] = useState(""),
    [tools, setTools] = useState(initial?.allowedTools.join(", ") ?? ""),
    [all, setAll] = useState(initial?.allowAllFutureTools ?? false),
    [active, setActive] = useState(initial?.active ?? true),
    [remove, setRemove] = useState(false);
  return (
    <Section title={initial ? "Editar servidor MCP" : "Novo servidor MCP"}>
      <Field label="Nome" value={name} onChangeText={setName} />
      <Field
        label="URL"
        value={url}
        onChangeText={setUrl}
        autoCapitalize="none"
        keyboardType="url"
      />

      <Field
        label="Cabeçalho de autorização"
        secureTextEntry
        value={secret}
        onChangeText={setSecret}
      />

      {initial?.hasSecret && (
        <Action
          secondary
          label={remove ? "Manter segredo existente" : "Remover segredo existente"}
          onPress={() => setRemove(!remove)}
        />
      )}
      <Field
        label="Ferramentas permitidas, separadas por vírgula"
        value={tools}
        onChangeText={setTools}
      />

      <SwitchRow
        label="Permitir ferramentas futuras"
        description="Novas ferramentas de integração passam a valer sem nova autorização."
        value={all}
        onValueChange={setAll}
      />
      <SwitchRow label="Servidor ativo" value={active} onValueChange={setActive} />
      <Save
        label="Salvar servidor"
        disabled={!name.trim() || !url.trim()}
        run={() =>
          hub.request(api + "mcp-servers" + (initial ? "/" + initial.id : ""), serverResult, {
            method: initial ? "PATCH" : "POST",
            body: {
              name,
              url,
              active,
              allowAllFutureTools: all,
              allowedTools: tools
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean),
              ...(remove ? { authHeaderSecret: null } : secret ? { authHeaderSecret: secret } : {}),
            },
          })
        }
        done={close}
      />

      <Action secondary label="Cancelar" onPress={close} />
    </Section>
  );
}
function Servers({ hub }: { hub: Hub }) {
  const q = useQuery({
    queryKey: ["mcp-servers"],
    queryFn: () =>
      hub.request(api + "mcp-servers", Schema.Struct({ servers: Schema.Array(server) })),
  });
  const [edit, setEdit] = useState<typeof server.Type | "new" | null>(null),
    [result, setResult] = useState("");
  return (
    <Section title="Servidores MCP">
      <Load query={q}>
        {(r) =>
          r.servers.length === 0 ? (
            <EmptyState title="Nenhum servidor MCP">
              Adicione um servidor abaixo para conectar ferramentas externas.
            </EmptyState>
          ) : (
            r.servers.map((s) => (
              <Section
                key={s.id}
                title={s.name}
                accessibilityLabel={"Editar servidor " + s.name}
                onPress={() => setEdit(s)}
              >
                <Message>
                  {s.url} · {s.active ? "Ativo" : "Inativo"}
                </Message>
                <Save
                  label="Testar conexão"
                  run={() =>
                    hub.request(
                      api + "mcp-servers/" + s.id + "/test",
                      Schema.Struct({ server, discoveredTools: Schema.Array(Schema.String) }),
                      { method: "POST" },
                    )
                  }
                  done={(rLocal) =>
                    setResult(
                      s.name +
                        " · " +
                        rLocal.server.lastTestMessage +
                        " · " +
                        rLocal.discoveredTools.join(", "),
                    )
                  }
                />

                <Save
                  label="Excluir servidor"
                  confirm={"Excluir “" + s.name + "”?"}
                  run={() => hub.request(api + "mcp-servers/" + s.id, ok, { method: "DELETE" })}
                />
              </Section>
            ))
          )
        }
      </Load>
      {!!result && <Message>{result}</Message>}
      {edit ? (
        <McpForm
          key={edit === "new" ? "new" : edit.id}
          hub={hub}
          initial={edit === "new" ? undefined : edit}
          close={() => setEdit(null)}
        />
      ) : (
        <Action label="Adicionar servidor MCP" onPress={() => setEdit("new")} />
      )}
    </Section>
  );
}
export function Integrations({ hub, user }: ScreenProps) {
  return (
    <>
      {roleHasPermission(user.role, "settings:manage") && (
        <>
          <ApiKeys hub={hub} />
          <Servers hub={hub} />
        </>
      )}
      <GoogleCalendar hub={hub} user={user} />
    </>
  );
}
