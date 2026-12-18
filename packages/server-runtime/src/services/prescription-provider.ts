import {
  ExternalPrescriptionConsent,
  ExternalPrescriptionProviderPort,
  PrescriptionProviderError,
  type ExternalPrescriptionProviderSummary,
} from "@pluma/contracts/rx/provider";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { nativeSystemAuditReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import { Context, Effect, Layer, Schema } from "effect";
import { ClinicalContext } from "../native-clinical/context";
import { makeSymbolicSignature } from "./clinical-signature";
import { VaultLifecycleService } from "./vault-lifecycle";

type Provider = Context.Service.Shape<typeof ExternalPrescriptionProviderPort>;

export const LocalSymbolicPrescriptionProvider = {
  providerId: "local-symbolic",
  displayName: "Assinatura simbólica local",
  requiresCloudTransmission: false,
  supportsDigitalSignature: false,
  createDraft: ({ prescription, issuer }) =>
    Effect.succeed({
      draftId: prescription.id,
      symbolicSignature: makeSymbolicSignature(issuer, prescription.updatedAt),
    }),
  getStatus: () => Effect.succeed("unavailable"),
  fetchSignedArtifact: () => Effect.succeed(null),
} satisfies Provider;

export const LocalSymbolicPrescriptionProviderLive = Layer.succeed(
  ExternalPrescriptionProviderPort,
  LocalSymbolicPrescriptionProvider,
);

type ProviderOperation = "createDraft" | "getStatus" | "fetchSignedArtifact";
type RegistryCall<K extends ProviderOperation> = (
  actor: NativeActor,
  consent: unknown,
) => Effect.Effect<Effect.Success<ReturnType<Provider[K]>>, unknown>;

export class ExternalPrescriptionRegistry extends Context.Service<
  ExternalPrescriptionRegistry,
  {
    readonly [K in ProviderOperation]: RegistryCall<K>;
  } & {
    readonly listProviders: () => Effect.Effect<readonly ExternalPrescriptionProviderSummary[]>;
  }
>()("@pluma/server-runtime/ExternalPrescriptionRegistry") {}

export function makeExternalPrescriptionRegistry(providers: readonly Provider[] = []) {
  const registry = new Map(providers.map((provider) => [provider.providerId, provider]));
  if (
    registry.size !== providers.length ||
    registry.has(LocalSymbolicPrescriptionProvider.providerId)
  )
    throw new Error("Identificador de provedor de receita duplicado.");

  return Layer.effect(
    ExternalPrescriptionRegistry,
    Effect.gen(function* () {
      const lifecycle = yield* VaultLifecycleService;
      const authorize = (actor: NativeActor, input: unknown, operation: ProviderOperation) =>
        Effect.gen(function* () {
          const consent = yield* Schema.decodeUnknownEffect(ExternalPrescriptionConsent)(input);
          const provider = registry.get(consent.providerId);
          if (!provider)
            return yield* new PrescriptionProviderError({
              message: "Provedor externo desativado.",
            });
          return yield* lifecycle.withVault((vault) =>
            Effect.try({
              try: () =>
                vault.transaction(() => {
                  const context = new ClinicalContext(vault, actor);
                  context.writePermission("prescription");
                  const { entity } = context.require("prescription", consent.prescriptionId);
                  if (
                    entity.patientId !== consent.patientId ||
                    entity.updatedAt !== consent.revision
                  )
                    throw new AppError(
                      "Revise o paciente e a versão da receita antes do envio.",
                      409,
                    );
                  vault.appendSystem(
                    prepareSystemAudit(
                      {
                        type: "ExternalPrescriptionTransmissionAuthorized.v1",
                        actor: context.actor,
                        data: { ...consent, operation },
                      },
                      newId(),
                    ),
                    nativeSystemAuditReducer,
                  );
                  const target = {
                    prescriptionId: entity.id,
                    patientId: entity.patientId,
                    revision: entity.updatedAt,
                  };
                  const { signatureDigital: _signatureDigital, ...prescription } = entity;
                  const issuer = { name: context.actor.name, role: context.actor.role };
                  return { provider, target, prescription, issuer };
                }),
              catch: (error) => error,
            }),
          );
        });
      const summaries: readonly ExternalPrescriptionProviderSummary[] = [...registry.values()]
        .map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          requiresCloudTransmission: provider.requiresCloudTransmission,
          supportsDigitalSignature: provider.supportsDigitalSignature,
        }))
        .toSorted((a, b) => a.providerId.localeCompare(b.providerId));
      return {
        listProviders: () => Effect.succeed(summaries),
        createDraft: (actor, input) =>
          authorize(actor, input, "createDraft").pipe(
            Effect.flatMap(({ provider, prescription, issuer }) =>
              provider.createDraft({ prescription, issuer }),
            ),
          ),
        getStatus: (actor, input) =>
          authorize(actor, input, "getStatus").pipe(
            Effect.flatMap(({ provider, target }) => provider.getStatus(target)),
          ),
        fetchSignedArtifact: (actor, input) =>
          authorize(actor, input, "fetchSignedArtifact").pipe(
            Effect.flatMap(({ provider, target }) => provider.fetchSignedArtifact(target)),
          ),
      };
    }),
  );
}
