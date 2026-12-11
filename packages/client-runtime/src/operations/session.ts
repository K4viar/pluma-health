import { Schema } from "effect";
import type {
  SetupAdminInput,
  SignInWithPasswordInput,
  SignInWithPinInput,
  UpdateMyProfileInput,
} from "@pluma/contracts/auth";
import {
  publicAuthProfileListSchema,
  sessionStatusSchema,
  setupStatusSchema,
  userSessionSchema,
} from "@pluma/contracts/auth";
import { NativeOkSchema } from "@pluma/contracts/native-auth";
import type { RpcClientNode } from "../rpc/protocol";

const authUserResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  user: userSessionSchema,
});

export function createSessionOperations(api: RpcClientNode) {
  async function getSetupStatus() {
    const response = await api.api.setup.status.$get();
    return Schema.decodeUnknownSync(setupStatusSchema)(response);
  }

  async function setupAdmin(input: SetupAdminInput) {
    const response = await api.api.setup.admin.$post({ json: input });
    return Schema.decodeUnknownSync(authUserResponseSchema)(response);
  }

  async function getSession() {
    const response = await api.api.session.$get();
    return Schema.decodeUnknownSync(sessionStatusSchema)(response);
  }

  async function listAuthProfiles() {
    const response = await api.api.auth.profiles.$get();
    return Schema.decodeUnknownSync(publicAuthProfileListSchema)(response);
  }

  async function signInWithPin(input: SignInWithPinInput) {
    const response = await api.api.auth["sign-in"].pin.$post({ json: input, timeoutMs: 10000 });
    return Schema.decodeUnknownSync(authUserResponseSchema)(response);
  }

  async function signInWithPassword(input: SignInWithPasswordInput) {
    const response = await api.api.auth["sign-in"].password.$post({
      json: input,
      timeoutMs: 10000,
    });
    return Schema.decodeUnknownSync(authUserResponseSchema)(response);
  }

  async function lockSession(): Promise<void> {
    const response = await api.api.auth["lock-session"].$post({ json: {}, timeoutMs: 10000 });
    Schema.decodeUnknownSync(NativeOkSchema)(response);
  }

  async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await api.api.auth["change-password"].$post({
      json: { currentPassword, newPassword, revokeOtherSessions: true },
      timeoutMs: 10000,
    });
  }

  async function setMyPin(currentPassword: string, pin: string) {
    const response = await api.api.auth.pin.$post({
      json: { currentPassword, pin },
      timeoutMs: 10000,
    });
    return Schema.decodeUnknownSync(authUserResponseSchema)(response);
  }

  async function removeMyPin(currentPassword: string) {
    const response = await api.api.auth.pin.$delete({
      json: { currentPassword },
      timeoutMs: 10000,
    });
    return Schema.decodeUnknownSync(authUserResponseSchema)(response);
  }

  async function updateMyProfile(input: UpdateMyProfileInput) {
    const response = await api.api.auth.profile.$patch({ json: input, timeoutMs: 10000 });
    return Schema.decodeUnknownSync(authUserResponseSchema)(response);
  }

  return {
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
  };
}
