import { reviewedTranscript } from "@pluma/clinical-facts/record";
import type { ResolveAcousticUncertaintyInput } from "@pluma/contracts/realtime/encounter-api";
import { getEncounterTranscriptUncertainty } from "@pluma/projections/longitudinal";
import { AppError } from "@pluma/shared/errors";
import { VaultError } from "@pluma/vault-store";
import { readAudioReviewTelemetry, refreshAudioReviewTelemetry } from "./audio-review-telemetry";
import { encounterContext } from "./encounter-ai";
import { pcmWave } from "./local-transcription";
import type { NativeClinicalRepository } from "./native-clinical";

function findUncertainty(
  repo: NativeClinicalRepository,
  encounterId: string,
  uncertaintyId: string,
  active: boolean,
) {
  const { patient } = encounterContext(repo, encounterId, active);
  const found = getEncounterTranscriptUncertainty(
    repo.context.vault,
    patient.id,
    encounterId,
    uncertaintyId,
  );
  if (!found) throw new AppError("Ponto de áudio não encontrado neste atendimento.", 404);
  return found;
}

export function resolveAudioUncertainty(
  repo: NativeClinicalRepository,
  encounterId: string,
  uncertaintyId: string,
  input: ResolveAcousticUncertaintyInput,
) {
  const { record, uncertainty } = findUncertainty(repo, encounterId, uncertaintyId, true);
  const chosenText = "chosenText" in input ? input.chosenText : uncertainty.surfaceText;
  if (uncertainty.status && uncertainty.status !== "open") {
    if (uncertainty.status === input.status && uncertainty.chosenText === chosenText)
      return uncertainty;
    throw new AppError("Este ponto de áudio já foi revisado.", 409);
  }
  if (
    input.status === "replaced_with_alternative" &&
    !uncertainty.alternatives.some(({ text }) => text === chosenText)
  )
    throw new AppError("A alternativa selecionada não consta neste ponto de áudio.", 400);
  const decision = { ...input, id: uncertaintyId, chosenText, resolvedAt: repo.context.now() };
  const updated = reviewedTranscript(record.entity, [decision]);
  const saved = repo.context.save("transcriptFinal", record.entityId, updated, decision, {
    type: "TranscriptReviewed.v1",
    reason: "Revisão de ponto de áudio pelo profissional",
  });
  refreshAudioReviewTelemetry(repo.context.vault, record.entity.patientId, encounterId);
  return saved.uncertainties!.find((item) => item.id === uncertaintyId)!;
}

export function encounterAudioReviewTelemetry(repo: NativeClinicalRepository, encounterId: string) {
  repo.context.writePermission();
  encounterContext(repo, encounterId);
  return readAudioReviewTelemetry(repo.context.vault, encounterId);
}

const unavailable = () => new AppError("Áudio indisponível ou expirado.", 404);

export function encounterUncertaintyWave(
  repo: NativeClinicalRepository,
  encounterId: string,
  uncertaintyId: string,
) {
  repo.context.writePermission();
  const { record, uncertainty } = findUncertainty(repo, encounterId, uncertaintyId, false);
  const { audioBlobId, streamId, patientId } = record.entity;
  if (!audioBlobId || String(audioBlobId) !== String(streamId)) throw unavailable();
  const { vault } = repo.context;
  let info;
  try {
    info = vault.blobInfo(audioBlobId);
  } catch (error) {
    if (error instanceof VaultError && error.code === "input") throw unavailable();
    throw error;
  }
  if (
    info.retentionPolicy !== "ephemeral_audio" ||
    info.scopeId !== patientId ||
    Date.parse(info.expiresAt) <= Date.now() ||
    info.bytes % 2 !== 0
  )
    throw unavailable();
  const start = Math.max(0, uncertainty.startMs - 500) * 32;
  const end = Math.min(info.bytes, (uncertainty.endMs + 500) * 32);
  if (end <= start) throw unavailable();
  try {
    const pcm = vault.readAudioRange(audioBlobId, start, end);
    try {
      return pcmWave([pcm], pcm.length);
    } finally {
      pcm.fill(0);
    }
  } catch (error) {
    if (error instanceof VaultError && error.code === "input") throw unavailable();
    throw error;
  }
}
