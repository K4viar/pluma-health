import { Schema } from "effect";
import type {
  CreateUserInput,
  ResetUserPasswordInput,
  UpdateUserRoleInput,
} from "@pluma/contracts/auth";
import { sessionListOutputSchema, userListOutputSchema } from "@pluma/contracts/auth";
import { NativeOkSchema } from "@pluma/contracts/native-auth";
import type { RpcClientNode } from "../rpc/protocol";

export function createUserOperations(api: RpcClientNode) {
  async function listUsers() {
    const response = await api.api.users.$get();
    return Schema.decodeUnknownSync(userListOutputSchema)(response);
  }

  async function createUser(input: CreateUserInput) {
    const response = await api.api.users.$post({ json: input });
    return Schema.decodeUnknownSync(userListOutputSchema)(response);
  }

  async function updateUserRole(userId: string, input: UpdateUserRoleInput) {
    const response = await api.api.users[":id"].$patch({ param: { id: userId }, json: input });
    return Schema.decodeUnknownSync(userListOutputSchema)(response);
  }

  async function deleteUser(userId: string) {
    const response = await api.api.users[":id"].$delete({ param: { id: userId } });
    return Schema.decodeUnknownSync(NativeOkSchema)(response);
  }

  async function listUserSessions(userId: string) {
    const response = await api.api.users[":id"].sessions.$get({ param: { id: userId } });
    return Schema.decodeUnknownSync(sessionListOutputSchema)(response);
  }

  async function revokeUserSession(sessionId: string) {
    const response = await api.api.users.sessions[":id"].$delete({ param: { id: sessionId } });
    return Schema.decodeUnknownSync(NativeOkSchema)(response);
  }

  async function resetUserPassword(userId: string, input: ResetUserPasswordInput) {
    const response = await api.api.users[":id"]["reset-password"].$post({
      param: { id: userId },
      json: input,
    });
    return Schema.decodeUnknownSync(NativeOkSchema)(response);
  }

  return {
    listUsers,
    createUser,
    updateUserRole,
    deleteUser,
    listUserSessions,
    revokeUserSession,
    resetUserPassword,
  };
}
