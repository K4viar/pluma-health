import * as Schema from "effect/Schema";

export const roleSchema = Schema.Literals(["admin", "clinician", "viewer", "reception"]);
export type Role = Schema.Schema.Type<typeof roleSchema>;

export type Permission =
  | "records:read"
  | "patients:read"
  | "patients:write"
  | "schedule:read"
  | "schedule:write"
  | "clinical:write"
  | "audit:read"
  | "settings:read"
  | "settings:manage"
  | "users:manage";

const rolePermissions: Record<Role, readonly Permission[]> = {
  admin: [
    "records:read",
    "patients:read",
    "patients:write",
    "schedule:read",
    "schedule:write",
    "clinical:write",
    "audit:read",
    "settings:read",
    "settings:manage",
    "users:manage",
  ],
  clinician: [
    "records:read",
    "patients:read",
    "patients:write",
    "schedule:read",
    "schedule:write",
    "clinical:write",
    "settings:read",
  ],
  viewer: ["records:read", "patients:read", "schedule:read", "settings:read"],
  reception: ["patients:read", "patients:write", "schedule:read", "schedule:write"],
};

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return rolePermissions[role].includes(permission);
}
