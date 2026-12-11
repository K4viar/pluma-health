import { createUserOperations } from "@pluma/client-runtime/operations";
import { api } from "./client";

export const {
  listUsers,
  createUser,
  updateUserRole,
  listUserSessions,
  revokeUserSession,
  resetUserPassword,
} = createUserOperations(api);
