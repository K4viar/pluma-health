import { Context, Effect, Schema } from "effect";
import type { NativeActor } from "../native-patient";
import type { Prescription } from "../clinical/prescription";
import { NonEmptyString, UuidString } from "../schema";
import { isoDateTimeSchema } from "../shared";

export interface PrescriptionProviderTarget {
  readonly prescriptionId: string;
  readonly patientId: string;
  readonly revision: string;
}

export interface PrescriptionProviderDraft {
  readonly prescription: Omit<Prescription, "signatureDigital">;
  readonly issuer: Pick<NativeActor, "name" | "role">;
}

export const ExternalPrescriptionConsent = Schema.Struct({
  confirmed: Schema.Literal(true),
  providerId: NonEmptyString,
  prescriptionId: UuidString,
  patientId: UuidString,
  revision: isoDateTimeSchema,
});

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
