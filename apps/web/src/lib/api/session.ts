import { createSessionOperations } from "@pluma/client-runtime/operations";
import { api } from "./client";

export const {
  getSetupStatus,
  setupAdmin,
  getSession,
  listAuthProfiles,
  signInWithPin,
  signInWithPassword,
  lockSession,
  changePassword,
  setMyPin,
  removeMyPin,
  updateMyProfile,
} = createSessionOperations(api);
