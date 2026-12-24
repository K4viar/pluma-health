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
import { requirePrescriptionDelivery } from "./prescription-delivery";
import { requirePrescriptionClinicalOutput } from "./prescription-output-safety";
import { hasVaultSession, readLocalAuthStateReadonly } from "../auth/local-auth";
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
  sessionId: string,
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
      const authorize = (
        actor: NativeActor,
        sessionId: string,
        input: unknown,
        operation: Exclude<ProviderOperation, "fetchSignedArtifact">,
      ) =>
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
                  const currentUser = readLocalAuthStateReadonly(vault).state.users.find(
                    (user) => user.id === actor.id,
                  );
                  if (
                    !currentUser ||
                    currentUser.role !== actor.role ||
                    currentUser.name !== actor.name ||
                    !hasVaultSession(vault, sessionId, actor.id)
                  )
                    throw new AppError("A sessão ou autorização clínica mudou.", 401);
                  const context = new ClinicalContext(vault, actor);
                  context.writePermission("prescription");
                  const {
                    entity,
                    actor: recordAuthor,
                    revision,
                    streamId,
                  } = context.require("prescription", consent.prescriptionId);
                  if (vault.readStreamConflict(streamId))
                    throw new AppError(
                      "Há versões divergentes da receita aguardando revisão.",
                      409,
                    );
                  if (
                    entity.patientId !== consent.patientId ||
                    entity.updatedAt !== consent.revision ||
                    revision.head !== consent.expectedSourceHead
                  )
                    throw new AppError(
                      "Revise o paciente e a versão da receita antes do envio.",
                      409,
                    );
                  const issue = requirePrescriptionDelivery(
                    entity,
                    "external_provider",
                    context.now(),
                  );
                  requirePrescriptionClinicalOutput(context, entity);
                  if (
                    recordAuthor.id !== context.actor.id ||
                    issue.reviewedByUserId !== context.actor.id
                  )
                    throw new AppError(
                      "Somente o autor da receita revisada pode autorizar o envio.",
                      403,
                    );
                  const identity = issue.identity;
                  const patient = context.patient(entity.patientId);
                  if (
                    identity.kind !== "complete" ||
                    identity.subject.kind !== "patient" ||
                    identity.subject.patientId !== entity.patientId ||
                    identity.subject.patientDemographicsHead !== patient.revision.head ||
                    identity.issuer.profileRevision !==
                      (currentUser.documentProfileRevision ?? currentUser.updatedAt)
                  )
                    throw new AppError(
                      "A identidade documental mudou. Revise a receita novamente.",
                      409,
                    );
                  vault.appendSystem(
                    prepareSystemAudit(
                      {
                        type: "ExternalPrescriptionTransmissionAuthorized.v1",
                        actor: context.actor,
                        data: { ...consent, actorSessionId: sessionId, operation },
                      },
                      newId(),
                    ),
                    nativeSystemAuditReducer,
                  );
                  const target = {
                    prescriptionId: entity.id,
                    patientId: entity.patientId,
                    revision: entity.updatedAt,
                    sourceHead: revision.head,
                  };
                  // The transfer consent describes the prescription, not the new identity-evidence
                  // snapshot or local catalog references. Never transmit them implicitly.
                  const {
                    signatureDigital: _signatureDigital,
                    issue: _issue,
                    medications,
                    ...record
                  } = entity;
                  const prescription = {
                    ...record,
                    medications: medications.map(
                      ({ catalogSelection: _catalogSelection, ...medication }) => medication,
                    ),
                  };
                  const issuer = { name: issue.identity.issuer.name, role: context.actor.role };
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
        createDraft: (actor, sessionId, input) =>
          authorize(actor, sessionId, input, "createDraft").pipe(
            Effect.flatMap(({ provider, prescription, issuer, target }) =>
              provider.createDraft({ prescription, issuer, sourceHead: target.sourceHead }),
            ),
          ),
        getStatus: (actor, sessionId, input) =>
          authorize(actor, sessionId, input, "getStatus").pipe(
            Effect.flatMap(({ provider, target }) => provider.getStatus(target)),
          ),
        fetchSignedArtifact: () =>
          Effect.fail(
            new AppError("O provedor não comprova o vínculo do PDF ao conteúdo aprovado.", 409),
          ),
      };
    }),
  );
}
