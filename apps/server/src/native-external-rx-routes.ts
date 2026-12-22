import { randomUUID } from "node:crypto";
import { Cause, Effect, Exit, Schema } from "effect";
import type { Context, Hono } from "hono";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  ExternalPrescriptionActionInput,
  ExternalPrescriptionDraftOutput,
  ExternalPrescriptionFetchSignedInput,
  ExternalPrescriptionFetchSignedOutput,
  ExternalPrescriptionProviderListOutput,
  ExternalPrescriptionStatusOutput,
  PrescriptionProviderError,
} from "@pluma/contracts/rx/provider";
import { UuidString } from "@pluma/contracts/schema";
import {
  bindVerifiedSigningIdentity,
  readLocalAuthState,
  readVaultSession,
} from "@pluma/server-runtime/native-auth";
import type { NativeClinicalRepository } from "@pluma/server-runtime/native-clinical";
import type { NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { ExternalPrescriptionRegistry } from "@pluma/server-runtime/prescription-provider";
import { AppError } from "@pluma/shared/errors";
import type { extractClinicalPdfSignature } from "@pluma/vault-crypto/clinical-pdf";
import { discoverIcpTrust } from "@pluma/vault-crypto/icp-trust";
import { verifyExternalClinicalPades, type PadesTrust } from "@pluma/vault-crypto/pades-cms";
import type { NativeClinicalRunner } from "./native-clinical-routes";
import { decodeNativeRequest, type NativeRouteAccess } from "./native-route-access";
import { archiveSigningEvidence } from "./native-signing-evidence";

const providerIdParam = /^[a-z0-9][a-z0-9_-]{1,63}$/u;

export type ExternalPrescriptionTrustResolver = (
  leaf: Uint8Array,
  intermediates: readonly Uint8Array[],
) => Promise<PadesTrust>;

function requirePrescriptionAuthority(
  r: NativeClinicalRepository,
  c: Context,
  prescriptionId: string,
  patientId: string,
  revision: string,
  suppliedCpf?: string,
) {
  const session = readVaultSession(r.context.vault, c.req.raw.headers);
  if (!session || session.user.id !== r.context.actor.id)
    throw new AppError("Sessão expirada.", 401);
  if (!roleHasPermission(session.user.role, "clinical:write"))
    throw new AppError("Permissão insuficiente.", 403);
  if (!session.user.crm?.trim())
    throw new AppError("Configure o CRM no seu perfil antes de importar o PDF assinado.", 409);

  const users = readLocalAuthState(r.context.vault).state.users;
  const localIdentity = users.find((user) => user.id === session.user.id)?.signingIdentity;
  const cpf = localIdentity?.cpf ?? suppliedCpf;
  if (!cpf)
    throw new AppError("Informe seu CPF para validar o certificado digital da receita.", 409);
  if (localIdentity && suppliedCpf && localIdentity.cpf !== suppliedCpf)
    throw new AppError("O CPF informado diverge da identidade de assinatura vinculada.", 409);
  if (localIdentity && localIdentity.crm !== session.user.crm)
    throw new AppError("O CRM atual diverge da identidade de assinatura vinculada.", 409);
  const cpfUsedByOther = users.some(
    (user) => user.id !== session.user.id && user.signingIdentity?.cpf === cpf,
  );
  if (cpfUsedByOther)
    throw new AppError("Este CPF já está vinculado a outra conta neste cofre.", 409);

  const record = r.context.require("prescription", prescriptionId);
  const entity = record.entity;
  if (entity.patientId !== patientId || entity.updatedAt !== revision)
    throw new AppError("Revise o paciente e a versão da receita antes do envio.", 409);
  if (record.actor.id !== r.context.actor.id)
    throw new AppError("A receita deve estar emitida pelo médico signatário.", 403);
  const existing = r.context
    .list("patientDocument", entity.patientId)
    .find(
      (doc) =>
        doc.entity.signedPdf?.sourceKind === "prescription" &&
        doc.entity.signedPdf.sourceId === prescriptionId &&
        doc.entity.signedPdf.sourceHead === record.revision.head,
    );
  if (existing) throw new AppError("Esta versão já possui um PDF assinado.", 409);
  const patient = r.context.patient(entity.patientId);

  return {
    sessionId: session.sessionId,
    userId: session.user.id,
    crm: session.user.crm,
    cpf,
    patientId: entity.patientId,
    consultationId: entity.consultationId,
    sourceHead: record.revision.head,
    patientHead: patient.revision.head,
  };
}

function mapRegistryError(error: unknown): never {
  if (error instanceof PrescriptionProviderError) {
    throw new AppError(error.message, error.message.includes("desativado") ? 404 : 502);
  }
  throw error;
}

function parseParams(c: Context) {
  const id = c.req.param("id") ?? "";
  const providerId = c.req.param("providerId") ?? "";
  if (!Schema.is(UuidString)(id) || !providerIdParam.test(providerId)) {
    throw new AppError("Identificador de receita ou provedor inválido.", 400);
  }
  return { id, providerId };
}

export function registerNativeExternalRxRoutes(
  app: Hono,
  runtime: NativeRuntime,
  actor: NativeRouteAccess["actor"],
  runClinical: NativeClinicalRunner,
  trustResolver: ExternalPrescriptionTrustResolver = discoverIcpTrust,
) {
  const runRegistry = async <A, E>(
    c: Context,
    effect: Effect.Effect<A, E, ExternalPrescriptionRegistry>,
  ): Promise<A> => {
    const exit = await runtime.runPromiseExit(effect, { signal: c.req.raw.signal });
    if (Exit.isFailure(exit)) mapRegistryError(Cause.squash(exit.cause));
    return exit.value;
  };

  app.get("/api/prescriptions/external-providers", async (c) => {
    await actor(c, "records:read");
    const providers = await runRegistry(
      c,
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) => registry.listProviders()),
    );
    return c.json(Schema.encodeSync(ExternalPrescriptionProviderListOutput)({ providers }));
  });

  app.post("/api/prescriptions/:id/external/:providerId/draft", async (c) => {
    const current = await actor(c, "clinical:write");
    const { id, providerId } = parseParams(c);
    const input = decodeNativeRequest(ExternalPrescriptionActionInput, await c.req.json());
    const result = await runRegistry(
      c,
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
        registry.createDraft(current, { ...input, prescriptionId: id, providerId }),
      ),
    );
    return c.json(Schema.encodeSync(ExternalPrescriptionDraftOutput)(result), 201);
  });

  app.post("/api/prescriptions/:id/external/:providerId/status", async (c) => {
    const current = await actor(c, "clinical:write");
    const { id, providerId } = parseParams(c);
    const input = decodeNativeRequest(ExternalPrescriptionActionInput, await c.req.json());
    const status = await runRegistry(
      c,
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
        registry.getStatus(current, { ...input, prescriptionId: id, providerId }),
      ),
    );
    return c.json(Schema.encodeSync(ExternalPrescriptionStatusOutput)({ status }));
  });

  app.post("/api/prescriptions/:id/external/:providerId/fetch-signed", async (c) => {
    const current = await actor(c, "clinical:write");
    const { id, providerId } = parseParams(c);
    const input = decodeNativeRequest(ExternalPrescriptionFetchSignedInput, await c.req.json());

    const providers = await runRegistry(
      c,
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) => registry.listProviders()),
    );
    const selected = providers.find((item) => item.providerId === providerId);
    if (!selected) throw new AppError("Provedor externo desativado.", 404);
    if (!selected.supportsDigitalSignature)
      throw new AppError("Este provedor externo não oferece assinatura digital.", 409);

    const initial = await runClinical(c, "clinical:write", (r) =>
      requirePrescriptionAuthority(r, c, id, input.patientId, input.revision, input.cpf),
    );

    const artifact = await runRegistry(
      c,
      Effect.flatMap(ExternalPrescriptionRegistry, (registry) =>
        registry.fetchSignedArtifact(current, {
          confirmed: true,
          patientId: input.patientId,
          revision: input.revision,
          prescriptionId: id,
          providerId,
        }),
      ),
    );
    if (!artifact) {
      return c.json(
        Schema.encodeSync(ExternalPrescriptionFetchSignedOutput)({ status: "pending" }),
      );
    }

    const pdf = Buffer.from(artifact);
    let extracted: Awaited<ReturnType<typeof extractClinicalPdfSignature>> | undefined;
    try {
      const renderer = await import("@pluma/vault-crypto/clinical-pdf");
      extracted = await renderer.extractClinicalPdfSignature(pdf);
      const verified = await verifyExternalClinicalPades(
        extracted.content,
        extracted.cms,
        initial.cpf,
        trustResolver,
      );
      const signatureId = randomUUID();
      const archived = await runClinical(c, "clinical:write", (r) => {
        const latest = requirePrescriptionAuthority(
          r,
          c,
          id,
          input.patientId,
          input.revision,
          input.cpf,
        );
        if (
          latest.sessionId !== initial.sessionId ||
          latest.sourceHead !== initial.sourceHead ||
          latest.patientHead !== initial.patientHead
        ) {
          throw new AppError("A sessão, o paciente ou a versão da receita mudou.", 409);
        }
        bindVerifiedSigningIdentity(r.context.vault, r.context.actor, latest.cpf, latest.crm);
        const common = {
          patientId: latest.patientId,
          consultationId: latest.consultationId,
          notes: "",
          resultText: "",
        };
        const evidence = archiveSigningEvidence(
          {
            version: 1,
            provider: "externalProvider",
            externalProviderId: providerId,
            policyOid: verified.policyOid,
            sourceId: id,
            sourceKind: "prescription",
            sourceOrigin: "external_reviewed",
            sourceHead: latest.sourceHead,
            sourceUpdatedAt: input.revision,
            patientHead: latest.patientHead,
            pdfSha256: extracted!.sha256,
            contentSha256: verified.contentSha256,
            certificateSha256: verified.certificateSha256,
            verifiedAt: verified.verifiedAt,
            signatureId,
            crm: latest.crm,
            professionalRegistration: "self-declared",
          },
          verified.evidence,
          (fileName, title, bytes) =>
            r.documents.createArchiveReceipt({
              ...common,
              documentType: "other",
              title,
              fileName,
              mimeType: "text/plain",
              sizeBytes: bytes.length,
              contentBase64: bytes.toString("base64"),
            }).id,
        );
        const document = r.documents.createArchiveReceipt(
          {
            ...common,
            documentType: "pdf",
            title: "Receita assinada via provedor externo (ICP-Brasil)",
            fileName: "receita-assinada.pdf",
            mimeType: "application/pdf",
            sizeBytes: pdf.length,
            contentBase64: pdf.toString("base64"),
          },
          {
            provider: "externalProvider",
            policyOid: verified.policyOid,
            sourceKind: "prescription",
            sourceOrigin: "external_reviewed",
            sourceId: id,
            sourceHead: latest.sourceHead,
            sourceUpdatedAt: input.revision,
            patientHead: latest.patientHead,
            sha256: extracted!.sha256,
            contentSha256: verified.contentSha256,
            certificateSha256: verified.certificateSha256,
            evidenceDocumentId: evidence.documentId,
            ...(evidence.partIds.length ? { evidencePartDocumentIds: evidence.partIds } : {}),
            signerUserId: latest.userId,
            verifiedAt: verified.verifiedAt,
          },
        );
        return { documentId: document.id, sha256: extracted!.sha256 };
      });
      return c.json(
        Schema.encodeSync(ExternalPrescriptionFetchSignedOutput)({
          status: "signed",
          documentId: archived.documentId,
          sha256: archived.sha256,
        }),
        201,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        "PDF não arquivado: a assinatura ICP-Brasil, a identidade do médico, a cadeia ou a LCR não puderam ser confirmadas.",
        409,
      );
    } finally {
      pdf.fill(0);
      extracted?.content.fill(0);
      extracted?.cms.fill(0);
    }
  });
}
