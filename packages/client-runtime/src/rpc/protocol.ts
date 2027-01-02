export type RpcMethod = "$get" | "$post" | "$patch" | "$delete" | "$put";

export type RpcBaseUrl = string | (() => string);

export interface RpcRequestInput {
  param?: Record<string, string>;
  credentials?: "omit";
  query?: Record<string, string | number | boolean | null | undefined>;
  json?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
}

type RpcRequest = (input?: RpcRequestInput) => Promise<unknown>;

interface RpcEndpoint {
  readonly $get: RpcRequest;
  readonly $post: RpcRequest;
  readonly $put: RpcRequest;
  readonly $patch: RpcRequest;
  readonly $delete: RpcRequest;
}

export interface RpcClientNode extends RpcEndpoint {
  readonly api: ApiRpcNode;
}

interface ApiRpcNode extends RpcEndpoint {
  readonly appointments: RpcEndpoint & { readonly ":id": RpcEndpoint };
  readonly "audit-events": RpcEndpoint;
  readonly "document-reviews": { readonly prepare: RpcEndpoint; readonly confirm: RpcEndpoint };
  readonly "document-output": RpcEndpoint;
  readonly "document-delivery": RpcEndpoint;
  readonly "return-requests": RpcEndpoint & {
    readonly ":id": RpcEndpoint & {
      readonly schedule: RpcEndpoint;
      readonly cancel: RpcEndpoint;
    };
  };
  readonly certificates: RpcEndpoint & { readonly ":id": RpcEndpoint };
  readonly "clinical-references": {
    readonly cid: RpcEndpoint & { readonly search: RpcEndpoint };
    readonly medications: RpcEndpoint & { readonly search: RpcEndpoint };
  };
  readonly "consultation-templates": RpcEndpoint;
  readonly consultations: RpcEndpoint & {
    readonly start: RpcEndpoint;
    readonly ":id": RpcEndpoint & {
      readonly complete: RpcEndpoint;
      readonly draft: RpcEndpoint;
      readonly "form-drafts": { readonly ":formType": RpcEndpoint };
      readonly reopen: RpcEndpoint;
    };
  };
  readonly dashboard: RpcEndpoint;
  readonly environment: RpcEndpoint;
  readonly jobs: RpcEndpoint & { readonly ":id": RpcEndpoint };
  readonly "exam-requests": RpcEndpoint & { readonly ":id": RpcEndpoint };
  readonly exports: {
    readonly patients: {
      readonly ":id": {
        readonly chart: RpcEndpoint;
      };
    };
    readonly backup: RpcEndpoint & {
      readonly encrypted: RpcEndpoint;
      readonly preflight: RpcEndpoint;
      readonly restore: RpcEndpoint;
    };
  };
  readonly patients: RpcEndpoint & {
    readonly search: RpcEndpoint;
    readonly ":id": RpcEndpoint & {
      readonly "exam-tracking": RpcEndpoint & {
        readonly orders: { readonly ":orderId": RpcEndpoint };
        readonly items: { readonly ":itemId": RpcEndpoint };
      };
      readonly "clinical-summary": RpcEndpoint;
      readonly safety: RpcEndpoint & { readonly review: RpcEndpoint };
      readonly "vital-signs": RpcEndpoint & { readonly ":vitalId": RpcEndpoint };
    };
  };
  readonly "pairing-tokens": RpcEndpoint & {
    readonly ":id": RpcEndpoint;
    readonly consume: RpcEndpoint;
  };
  readonly "patient-documents": RpcEndpoint & { readonly ":id": RpcEndpoint };
  readonly "patient-safety": RpcEndpoint & { readonly ":id": RpcEndpoint };
  readonly prescriptions: RpcEndpoint & {
    readonly preview: RpcEndpoint;
    readonly catalog: RpcEndpoint;
    readonly "pediatric-weight": RpcEndpoint;
    readonly "pediatric-check": RpcEndpoint;
    readonly ":id": RpcEndpoint & { readonly preview: RpcEndpoint };
  };
  readonly revisions: RpcEndpoint;
  readonly session: RpcEndpoint;
  readonly settings: RpcEndpoint & {
    readonly status: RpcEndpoint;
    readonly telemetry: RpcEndpoint;
  };
  readonly setup: {
    readonly admin: RpcEndpoint;
    readonly status: RpcEndpoint;
  };
  readonly users: RpcEndpoint & {
    readonly ":id": RpcEndpoint & {
      readonly sessions: RpcEndpoint;
      readonly "reset-password": RpcEndpoint;
    };
    readonly sessions: { readonly ":id": RpcEndpoint };
  };
  readonly "vital-signs": RpcEndpoint;
  readonly auth: {
    readonly profiles: RpcEndpoint;
    readonly "sign-in": {
      readonly pin: RpcEndpoint;
      readonly password: RpcEndpoint;
    };
    readonly "lock-session": RpcEndpoint;
    readonly "sign-out": RpcEndpoint;
    readonly "change-password": RpcEndpoint;
    readonly pin: RpcEndpoint;
    readonly profile: RpcEndpoint;
  };
}
