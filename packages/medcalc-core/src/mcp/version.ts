export { MEDCALC_API_VERSION as API_VERSION } from "@medsuite/contracts/medcalc/http";

export const MCP_LEGACY_BATCH_VERSION = "2025-03-26";
export const MCP_DEFAULT_VERSION = "2025-11-25";
export const MCP_HTTP_VERSIONS = [
  MCP_DEFAULT_VERSION,
  "2025-06-18",
  MCP_LEGACY_BATCH_VERSION,
] as const;
export const MCP_BATCH_MAX_ITEMS = 20;

const mcpHttpVersions = new Set<string>(MCP_HTTP_VERSIONS);
export const supportsMcpHttpVersion = (version: string) => mcpHttpVersions.has(version);
