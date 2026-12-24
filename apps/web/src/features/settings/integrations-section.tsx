import { roleHasPermission } from "@pluma/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { Panel } from "../../components/ui/primitives";
import { getSession, queryKeys } from "../../lib/api";
import { ApiKeysPanel } from "./api-keys-panel";
import { McpPanel } from "./mcp-panel";

export function IntegrationsSection() {
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const role = session.data?.user?.role ?? "viewer";
  const canManage = roleHasPermission(role, "settings:manage");
  if (!canManage) {
    return (
      <Panel>
        <p className="text-sm text-clinical-muted">
          Integrações e API são gerenciadas pelo administrador.
        </p>
      </Panel>
    );
  }
  return (
    <div className="grid gap-4">
      <p className="text-sm text-clinical-muted">
        Chaves de API permitem que outro sistema autorizado leia ou altere dados do Pluma, apenas
        com as permissões escolhidas. Servidores MCP oferecem ferramentas externas ao assistente.
        Crie somente o necessário e revogue o que não estiver em uso.
      </p>
      <ApiKeysPanel />
      <McpPanel />
    </div>
  );
}
