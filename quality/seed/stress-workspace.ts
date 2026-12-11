import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { DateTimeString } from "@pluma/contracts/schema";
import type { QueuedJobSummary } from "@pluma/contracts/vault-jobs";
import {
  applyNativeJobUpdate,
  prepareNativeJobEvent,
  type NativeJobUpdate,
} from "../../packages/clinical-facts/src/jobs";
import { prepareNativePairing } from "../../packages/clinical-facts/src/pairing";
import { readNativeJob } from "../../packages/projections/src/jobs";
import { findNativePairing } from "../../packages/projections/src/pairing";
import { nativeVaultReducer } from "../../packages/projections/src/system-audit";
import { ClinicalContext } from "../../packages/server-runtime/src/native-clinical/context";
import { stableId } from "../../packages/server-runtime/src/services/encounter-identity";
import { saveBinding } from "../../packages/server-runtime/src/services/google-calendar/state";
import { NativeClinicalRepository } from "../../packages/server-runtime/src/services/native-clinical";
import type { Vault } from "../../packages/vault-store/src";
import type { ChaoticClinicManifest } from "./contract";

function revokedPairing(context: ClinicalContext) {
  const { vault, actor } = context;
  const secret = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(secret).digest("hex");
  const now = Date.now();
  const token = {
    id: crypto.randomUUID(),
    label: "Pareamento sintético revogado",
    tokenLastFour: secret.slice(-4),
    deviceName: null,
    expiresAt: new Date(now + 300_000).toISOString(),
    consumedAt: null,
    revokedAt: null,
    createdByUserId: actor.id,
    createdAt: new Date(now).toISOString(),
  };
  vault.replaceDeviceCredential("pairing", hash, token.id);
  vault.appendSystem(
    prepareNativePairing(
      actor,
      "PairingTokenCreated.v1",
      token,
      undefined,
      false,
      null,
      crypto.randomUUID(),
    ),
    nativeVaultReducer,
  );
  const previous = findNativePairing(vault, token.id);
  if (!previous) throw Error("Pareamento sintético não foi criado.");
  vault.append(
    prepareNativePairing(
      actor,
      "PairingTokenRevoked.v1",
      { ...token, revokedAt: context.now() },
      undefined,
      false,
      previous,
      crypto.randomUUID(),
    ),
    nativeVaultReducer,
  );
  vault.replaceDeviceCredential("pairing", hash, null);
}

function completedJob(context: ClinicalContext, encounterId: string) {
  const { vault, actor } = context;
  let job: QueuedJobSummary = {
    id: crypto.randomUUID(),
    type: "encounter.diarization",
    status: "queued",
    createdAt: DateTimeString.make(context.now()),
    startedAt: null,
    completedAt: null,
    progress: null,
    result: null,
  };
  const hash = context.intent({ type: job.type, actorId: actor.id, intent: { encounterId } });
  vault.appendSystem(
    prepareNativeJobEvent(actor, "JobQueued.v1", job, hash, null, job.id),
    nativeVaultReducer,
  );
  const updates: NativeJobUpdate[] = [
    { type: "JobStarted.v1", startedAt: DateTimeString.make(context.now()) },
    {
      type: "JobSucceeded.v1",
      completedAt: DateTimeString.make(context.now()),
      result: { type: "diarization" },
    },
  ];
  for (const update of updates) {
    const previous = readNativeJob(vault, job.id);
    if (!previous) throw Error("Trabalho sintético não foi criado.");
    job = applyNativeJobUpdate(job, update);
    vault.append(
      prepareNativeJobEvent(null, update.type, job, hash, previous, crypto.randomUUID()),
      nativeVaultReducer,
    );
  }
}

export function seedStressWorkspace(vault: Vault, manifest: ChaoticClinicManifest): void {
  const { id, name } = manifest.accounts.admin;
  const actor = { id, name, role: "admin" as const };
  const context = new ClinicalContext(vault, actor);
  const repo = new NativeClinicalRepository(context);
  const patient = manifest.patients[0]!;
  const consultationId = patient.encounterIds.active[0] ?? patient.encounterIds.completed[0];
  if (!consultationId) throw Error("Consulta inicial da clínica sintética ausente.");
  repo.administration.saveSettings({ clinicName: "Clínica Longitudinal Sintética" });
  repo.letterheads.create({
    name: "Timbrado da clínica sintética",
    clinicName: "Clínica Longitudinal Sintética",
  });
  const retired = repo.library.createPrompt({
    name: "Modelo histórico sintético",
    body: "Preferência sintética arquivada.",
  });
  repo.library.trashPrompt(retired.id);
  for (const title of ["Revisão de exames", "Retorno ambulatorial", "Conciliação documental"]) {
    repo.library.createPrompt({
      name: title,
      body: "Organizar as informações sintéticas em tópicos para revisão.",
      scope: "organization",
    });
    repo.library.createMemory({
      title,
      instruction: "Identificar a origem das informações no prontuário sintético.",
    });
    repo.library.createKnowledge({
      title,
      scope: "organization",
      fileName: "roteiro.txt",
      sourceReference: "Protocolo fictício de carga",
      contentText: (
        "Roteiro de organização dos registros e conferência da data e autoria. " +
        title +
        ". "
      ).repeat(30),
    });
  }
  const threadId = crypto.randomUUID(),
    now = context.now();
  context.save(
    "assistantThread",
    threadId,
    {
      id: threadId,
      title: "Conferência de documentação sintética",
      patientId: patient.id,
      consultationId,
      ownerUserId: id,
      createdAt: now,
      updatedAt: now,
      messages: [
        {
          id: crypto.randomUUID(),
          role: "user",
          content: "Quais documentos sintéticos serão revisados?",
          effort: "low",
          quickAction: "documents",
          citations: [],
          attachments: [],
          createdAt: now,
        },
        {
          id: crypto.randomUUID(),
          role: "assistant",
          content:
            "Conversa simulada para teste: conferir a documentação e o resumo do atendimento.",
          effort: "low",
          quickAction: "documents",
          citations: [],
          attachments: [],
          createdAt: now,
        },
      ],
    },
    { threadId },
    { reason: "Conversa sintética criada para ensaio" },
  );
  const location = repo.schedule.createLocation({ name: "Consultório de simulação" });
  const staff = manifest.accounts.clinicians.map((user) => user.id);
  const service = repo.schedule.createService({
    name: "Acompanhamento sintético",
    durationMinutes: 30,
    clinicianUserIds: staff,
  });
  for (const user of staff)
    repo.schedule.upsertAvailability({
      clinicianUserId: user,
      maxBookingDaysAhead: 60,
      ranges: [
        {
          id: crypto.randomUUID(),
          weekdays: ["mon", "tue", "wed", "thu", "fri"],
          startTime: "08:00",
          endTime: "17:00",
          locationIds: [location.id],
          serviceIds: [service.id],
        },
      ],
    });
  repo.schedule.updateHolidayPreference({ blockNationalHolidaysByDefault: true, overrides: [] });
  repo.workspaceOps.createGroup({
    name: "Revisão longitudinal sintética",
    color: "sage",
    description: "Pacientes sintéticos para revisão",
    patientIds: manifest.patients.slice(0, 24).map((p) => p.id),
  });
  for (const p of manifest.patients.slice(0, 12))
    repo.workspaceOps.createPendingItem({
      title: "Revisar histórico simulado",
      description: "Conferência documental sintética",
      area: "documentation",
      priority: "medium",
      patientId: p.id,
      consultationId: null,
      assigneeUserId: id,
      dueAt: null,
    });
  repo.workspaceOps.createAlert({
    category: "schedule",
    title: "Agenda sintética atualizada",
    body: "Conferir escala simulada.",
    targetUserId: null,
    href: "/agenda",
  });
  repo.workspaceOps.saveNotificationPreferences({
    ...repo.workspaceOps.getNotificationPreferences(),
    dailySummaryEnabled: true,
    dailySummaryTime: "17:30",
  });
  const key = repo.workspaceOps.createApiKey({
    name: "Chave sintética histórica",
    keyType: "member",
    scopes: ["patients:read"],
  });
  repo.workspaceOps.revokeApiKey(key.key.id);
  repo.workspaceOps.createMcpServer({
    name: "Conector sintético desativado",
    url: "https://example.invalid/mcp",
    active: false,
    authHeaderSecret: null,
    allowAllFutureTools: false,
    allowedTools: [],
  });
  context.save(
    "aiSettings",
    stableId("ai-settings", id),
    {},
    { roles: [] },
    { reason: "Configuração sintética sem provedores externos" },
  );
  context.save(
    "backupPolicy",
    vault.vaultId,
    {
      enabled: false,
      intervalMinutes: 1440,
      directory: join(dirname(vault.path), "snapshots"),
      ownerUserId: id,
      ownerName: name,
      updatedAt: DateTimeString.make(now),
    },
    { enabled: false },
    { reason: "Cópias automáticas desativadas para o ensaio" },
  );
  saveBinding(context, { status: "disconnected" }, "Integração sintética desconectada");
  revokedPairing(context);
  completedJob(context, consultationId);
}
