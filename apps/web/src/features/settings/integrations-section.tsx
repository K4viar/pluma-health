import { roleHasPermission } from "@medsuite/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { Panel } from "../../components/ui/primitives";
import { getSession, queryKeys } from "../../lib/api";
import { ApiKeysPanel } from "./api-keys-panel";
import { McpPanel } from "./mcp-panel";

/**
 * Administração: chaves de API e MCP. A agenda do Google é pessoal e diária,
 * por isso `CalendarPanel` vive em Perfil (`GeneralSettingsSection`).
 */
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
      <ApiKeysPanel />
      <McpPanel />
    </div>
  );
}
