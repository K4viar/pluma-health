import { Context, Effect, Schema } from "effect";
import type { NativeActor } from "../native-patient";
import type { Prescription } from "../clinical/prescription";
import { NonEmptyString, UuidString } from "../schema";
import { isoDateTimeSchema } from "../shared";
import { documentHeadSchema } from "../clinical/document-identity";

export interface PrescriptionProviderTarget {
  readonly prescriptionId: string;
  readonly patientId: string;
  readonly revision: string;
  readonly sourceHead: string;
}

export interface PrescriptionProviderDraft {
  readonly prescription: Omit<Prescription, "signatureDigital">;
  readonly issuer: Pick<NativeActor, "name" | "role">;
  readonly sourceHead?: string | undefined;
}

export const ExternalPrescriptionConsent = Schema.Struct({
  confirmed: Schema.Literal(true),
  providerId: NonEmptyString,
  prescriptionId: UuidString,
  patientId: UuidString,
  revision: isoDateTimeSchema,
  expectedSourceHead: documentHeadSchema,
});

export const ExternalPrescriptionStatus = Schema.Literals([
  "draft",
  "pending",
  "signed",
  "unavailable",
]);
export type ExternalPrescriptionStatus = typeof ExternalPrescriptionStatus.Type;

export const ExternalPrescriptionProviderSummary = Schema.Struct({
  providerId: NonEmptyString,
  displayName: NonEmptyString,
  requiresCloudTransmission: Schema.Boolean,
  supportsDigitalSignature: Schema.Boolean,
});
export type ExternalPrescriptionProviderSummary = typeof ExternalPrescriptionProviderSummary.Type;

export const ExternalPrescriptionProviderListOutput = Schema.Struct({
  providers: Schema.Array(ExternalPrescriptionProviderSummary),
});

export const ExternalPrescriptionActionInput = Schema.Struct({
  confirmed: Schema.Literal(true),
  patientId: UuidString,
  revision: isoDateTimeSchema,
  expectedSourceHead: documentHeadSchema,
});

export const ExternalPrescriptionFetchSignedInput = Schema.Struct({
  confirmed: Schema.Literal(true),
  patientId: UuidString,
  revision: isoDateTimeSchema,
  expectedSourceHead: Schema.optionalKey(documentHeadSchema),
  cpf: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{11}$/u))),
});

export const ExternalPrescriptionDraftOutput = Schema.Struct({
  draftId: NonEmptyString,
  symbolicSignature: Schema.optionalKey(NonEmptyString),
});

export const ExternalPrescriptionStatusOutput = Schema.Struct({
  status: ExternalPrescriptionStatus,
});

export const ExternalPrescriptionFetchSignedOutput = Schema.Union([
  Schema.Struct({ status: Schema.Literal("pending") }),
  Schema.Struct({
    status: Schema.Literal("signed"),
    documentId: UuidString,
    sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
  }),
]);

export class PrescriptionProviderError extends Schema.TaggedError<PrescriptionProviderError>()(
  "PrescriptionProviderError",
  { message: NonEmptyString },
) {}

export class ExternalPrescriptionProviderPort extends Context.Service<
  ExternalPrescriptionProviderPort,
  {
    readonly providerId: string;
    readonly displayName: string;
    readonly requiresCloudTransmission: boolean;
    readonly supportsDigitalSignature: boolean;
    readonly createDraft: (
      draft: PrescriptionProviderDraft,
    ) => Effect.Effect<
      { readonly draftId: string; readonly symbolicSignature?: string },
      PrescriptionProviderError
    >;
    readonly getStatus: (
      target: PrescriptionProviderTarget,
    ) => Effect.Effect<"draft" | "pending" | "signed" | "unavailable", PrescriptionProviderError>;
    readonly fetchSignedArtifact: (
      target: PrescriptionProviderTarget,
    ) => Effect.Effect<Uint8Array | null, PrescriptionProviderError>;
  }
>()("@pluma/contracts/rx/ExternalPrescriptionProviderPort") {}
