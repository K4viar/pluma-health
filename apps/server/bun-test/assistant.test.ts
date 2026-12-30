import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { readVaultSession } from "@pluma/server-runtime/native-auth";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { EncounterCaptureSession } from "@pluma/contracts/realtime/encounter-api";
import { assistantThreadSchema, patientOverviewSummarySchema } from "@pluma/contracts/ai/assistant";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { userListOutputSchema } from "@pluma/contracts/auth";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const threads = "/api/assistant/threads";
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};
const finishReason = { unified: "stop", raw: "stop" } as const;
const decodeThread = Schema.decodeUnknownSync(assistantThreadSchema);
const decodeThreads = Schema.decodeUnknownSync(Schema.Array(assistantThreadSchema));

test("assistant HTTP stores encrypted conversations and isolates ownership, patient sources and cancelled streams", async () => {
  const ownFinding = "ALERGIA_SINTETICA_ASSISTENTE_942a";
  const foreignFinding = "ACHADO_DE_OUTRO_PACIENTE_ea2c";
  const privateMessage = "MENSAGEM_CLINICA_SINTETICA_3720";
  const privateReply = "RESPOSTA_CLINICA_SINTETICA_6846";
  let semanticStep = 0;
  let overviewSource = 1;
  let overviewCalls = 0;
  const tiedLabs: { id: string; excerpt: string }[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt, responseFormat }) => {
      if (responseFormat?.type === "json") {
        const promptText = JSON.stringify(prompt);
        if (promptText.includes("síntese longitudinal breve")) {
          overviewCalls++;
          expect(promptText).toContain(ownFinding);
          expect(promptText).not.toContain(foreignFinding);
          expect(promptText).not.toContain("Nota manual atual");
          if (overviewCalls === 1) {
            // Coverage precedes simultaneous results, with ascending IDs at the tied instant.
            const ordered = tiedLabs.toSorted((a, b) => a.id.localeCompare(b.id));
            const expected = [
              ordered[0]!.excerpt,
              "Sódio: 140 mmol/L",
              ...ordered.slice(1, 31).map(({ excerpt }) => excerpt),
            ];
            let previous = -1;
            for (const excerpt of expected) {
              const index = promptText.indexOf(excerpt);
              expect(index).toBeGreaterThan(previous);
              previous = index;
            }
            expect(promptText).not.toContain(ordered[31]!.excerpt);
          }
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  items: [{ sourceNumbers: [overviewSource] }],
                }),
              },
            ],
            finishReason,
            usage,
            warnings: [],
          };
        }
        if (promptText.includes("Informe PA e FC")) {
          expect(promptText).toContain("PA: 128/82");
          expect(promptText).toContain("FC: 76 bpm");
          expect(promptText).toContain("vital_sign");
          semanticStep += 1;
          const draft = {
            id: 1,
            status: "filled",
            text: "PA 128/82 mmHg, FC 76 bpm.",
            sources: [1],
          };
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  fields: [
                    semanticStep === 1
                      ? draft
                      : {
                          ...draft,
                          fulfillment: "complete",
                          reason: "Sinais vitais registrados no atendimento.",
                          conflicts: [],
                          uncertainties: [],
                        },
                  ],
                }),
              },
            ],
            finishReason,
            usage,
            warnings: [],
          };
        }
        expect(promptText).toContain("Rascunho original");
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                proposedText: "Rascunho revisado.",
                summary: "Pontuação.",
                sourceNumbers: [],
              }),
            },
          ],
          finishReason,
          usage,
          warnings: [],
        };
      }
      return { content: [{ type: "text", text: privateReply }], finishReason, usage, warnings: [] };
    },
    doStream: async ({ prompt, abortSignal }) => {
      const promptText = JSON.stringify(prompt);
      expect(promptText).toContain(ownFinding);
      expect(promptText).not.toContain(foreignFinding);
      expect(promptText).not.toContain("avaliação retirada");
      expect(promptText).toContain("Nota manual atual");
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "a" });
            controller.enqueue({ type: "text-delta", id: "a", delta: privateReply });
            if (promptText.includes("Solicitação para interromper")) {
              abortSignal?.addEventListener("abort", () => controller.close(), { once: true });
              return;
            }
            controller.enqueue({ type: "text-delta", id: "a", delta: " [Fonte 1]" });
            controller.enqueue({ type: "text-end", id: "a" });
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.close();
          },
        }),
      };
    },
  });
  const api = await createNativeHttpFixture({ models: { models: { scribe: model } } });
  try {
    const first = await api.patient();
    const other = await api.patient("52998224725");
    for (const [patient, label] of [
      [first, ownFinding],
      [other, foreignFinding],
    ] as const) {
      expect(
        (
          await api.send("/api/patient-safety", "POST", {
            patientId: patient.id,
            category: "allergy",
            label,
          })
        ).status,
      ).toBe(201);
    }
    const started = await api.send("/api/consultations/start", "POST", {
      aiPreference: "informed",
      patientId: first.id,
    });
    expect(started.status).toBe(201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await started.json(),
    );
    expect(
      (await api.send(threads, "POST", { patientId: other.id, consultationId: consultation.id }))
        .status,
    ).toBe(409);

    const encounterPath = "/api/consultations/" + consultation.id;
    expect(
      (
        await api.send(encounterPath, "PATCH", {
          assessment: "avaliação retirada",
          expectedUpdatedAt: consultation.updatedAt,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await api.send(encounterPath + "/draft", "PATCH", {
          title: consultation.title,
          consultationDate: consultation.consultationDate,
          reasonForEncounter: "",
          assessment: "",
          plan: "",
          richTextContentJson: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Nota manual atual" }] },
            ],
          },
          expectedRevision: null,
        })
      ).status,
    ).toBe(200);
    for (let index = 0; index < 36; index++) {
      const lab = await api.send("/api/patients/" + first.id + "/labs", "POST", {
        analyte: "creatinine",
        value: 1 + index / 100,
        unit: "mg/dL",
        measuredAt: index % 2 ? "2026-01-13T14:00:00Z" : "2026-01-13T11:00:00-03:00",
      });
      expect(lab.status).toBe(201);
      const result = Schema.decodeUnknownSync(
        Schema.Struct({ id: Schema.String, value: Schema.Number }),
      )(await lab.json());
      tiedLabs.push({ id: result.id, excerpt: `Creatinina: ${result.value} mg/dL` });
    }
    const sodium = await api.send("/api/patients/" + first.id + "/labs", "POST", {
      analyte: "sodium",
      value: 140,
      unit: "mmol/L",
      measuredAt: "2025-12-01T11:00:00-03:00",
    });
    expect(sodium.status).toBe(201);
    const overviewPath = "/api/assistant/patients/" + first.id + "/overview-summary";
    const overview = await api.send(overviewPath, "POST");
    expect(overview.status, await overview.clone().text()).toBe(200);
    const result = Schema.decodeUnknownSync(patientOverviewSummarySchema)(await overview.json());
    expect(result.items[0]?.citations[0]?.excerpt).toContain(ownFinding);
    expect(result.omittedSources).toBeGreaterThanOrEqual(4);
    expect(overview.headers.get("cache-control")).toBe("no-store");
    const warm = await api.send(overviewPath, "POST", { knownSnapshot: result.snapshot });
    expect(warm.status).toBe(200);
    expect(await warm.json()).toEqual({ unchanged: true, snapshot: result.snapshot });
    expect(overviewCalls).toBe(1);
    expect((await api.send(overviewPath, "POST", { knownSnapshot: "not-a-token" })).status).toBe(
      400,
    );
    expect(overviewCalls).toBe(1);
    const updatedLab = await api.send("/api/patients/" + first.id + "/labs", "POST", {
      analyte: "glucose",
      value: 102,
      unit: "mg/dL",
    });
    expect(updatedLab.status).toBe(201);
    const changed = await api.send(overviewPath, "POST", { knownSnapshot: result.snapshot });
    expect(changed.status).toBe(200);
    expect(
      Schema.decodeUnknownSync(patientOverviewSummarySchema)(await changed.json()).snapshot,
    ).not.toBe(result.snapshot);
    expect(overviewCalls).toBe(2);
    overviewSource = 9999;
    expect((await api.send(overviewPath, "POST")).ok).toBe(false);
    overviewSource = 1;
    const created = await api.send(threads, "POST", {
      title: "Conversa clínica sintética",
      consultationId: consultation.id,
    });
    expect(created.status).toBe(201);
    const thread = decodeThread(await created.json());
    expect(thread.patientId).toBe(first.id);
    const path = threads + "/" + thread.id;
    const requestStream = (content: string) =>
      fetch(api.origin + path + "/messages", {
        method: "POST",
        headers: {
          Origin: api.origin,
          Cookie: api.cookie,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({ content }),
      });

    const streamed = await requestStream(privateMessage);
    expect(streamed.status).toBe(200);
    expect(streamed.headers.get("content-type")).toContain("text/event-stream");
    expect(streamed.headers.get("cache-control")).toBe("no-store");
    const frames = await streamed.text();
    expect(frames).toContain("event: delta");
    expect(frames).toContain(privateReply);
    expect(frames).toContain("event: done");
    const afterSse = decodeThread(await (await api.send(path)).json());
    expect(afterSse.messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(afterSse.messages[1]?.citations[0]?.excerpt).toContain("Nota manual atual");

    async function interruptGeneration(cancel: () => Promise<Response>) {
      const pending = await requestStream("Solicitação para interromper");
      const reader = pending.body!.pipeThrough(new TextDecoderStream()).getReader();
      try {
        let emitted = "";
        while (!emitted.includes(privateReply)) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("Geração terminou antes do primeiro trecho.");
          emitted += chunk.value;
        }
        expect((await cancel()).status).toBe(200);
        let remaining = "";
        for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
          remaining += chunk.value;
        expect(remaining).toContain("Geração interrompida");
      } finally {
        await reader.cancel();
      }
    }
    await interruptGeneration(() => api.send(path + "/cancel", "POST"));

    expect(decodeThread(await (await api.send(path)).json()).messages).toHaveLength(2);

    const json = await api.send(path + "/messages", "POST", { content: "Solicitação JSON" });
    expect(json.status).toBe(201);
    expect(decodeThread(await json.json()).messages).toHaveLength(4);
    expect((await api.send(path, "PATCH", { title: "Conversa para restauração" })).status).toBe(
      200,
    );
    expect((await api.send(path, "DELETE")).status).toBe(200);
    expect((await api.send(path)).status).toBe(404);
    expect(decodeThreads(await (await api.send(threads)).json())).toHaveLength(0);
    expect(decodeThreads(await (await api.send(threads + "?trashed=true")).json())[0]?.id).toBe(
      thread.id,
    );
    const restored = await api.send(path + "/restore", "POST");
    expect(restored.status).toBe(200);
    expect(decodeThread(await restored.json()).messages[0]?.content).toBe(privateMessage);

    const beforeDocument = await (await api.send("/api/consultations/" + consultation.id)).text();
    expect(
      (
        await api.send("/api/vital-signs", "POST", {
          patientId: first.id,
          consultationId: consultation.id,
          bloodPressure: "128/82",
          heartRateBpm: 76,
        })
      ).status,
    ).toBe(201);
    const proposal = await api.send("/api/assistant/improve-document", "POST", {
      consultationId: consultation.id,
      documentTitle: "Evolução",
      currentText: "Rascunho original",
      instruction: "Revise a pontuação",
    });
    expect(proposal.status).toBe(200);
    expect(await proposal.json()).toEqual({
      proposedText: "Rascunho revisado.",
      summary: "Pontuação.",
      citations: [],
    });
    const semanticProposal = await api.send("/api/assistant/improve-document", "POST", {
      consultationId: consultation.id,
      documentTitle: "Relatório",
      currentText: "Texto fixo",
      instruction: "Informe PA e FC.",
      templateField: { label: "Sinais vitais", instruction: "Informe PA e FC." },
    });
    expect(semanticProposal.status).toBe(200);
    expect(await semanticProposal.json()).toMatchObject({
      fieldStatus: "filled",
      proposedText: "PA 128/82 mmHg, FC 76 bpm.",
    });
    expect(semanticStep).toBe(2);
    expect(await (await api.send("/api/consultations/" + consultation.id)).text()).toBe(
      beforeDocument,
    );

    for (const role of ["viewer", "clinician"]) {
      const account = {
        name: "Profissional sintético",
        email: role + "-assistant@example.invalid",
        crm: "CRM/PR 556677",
        specialty: "Clínica Geral",
        password: "SYNTHETIC_ASSISTANT_USER_e961",
        pin: "6543",
        role,
      };
      const userResult = await api.send("/api/users", "POST", account);
      expect(userResult.status).toBe(201);
      const user = Schema.decodeUnknownSync(userListOutputSchema)(await userResult.json()).users[0];
      const login = await api.send(
        "/api/auth/sign-in/pin",
        "POST",
        { userId: user?.id, pin: account.pin },
        "",
      );
      expect(login.status).toBe(200);
      const cookie = login.headers
        .getSetCookie()
        .map((header) => header.split(";")[0])
        .join("; ");
      expect(
        (await api.send(path + "/messages", "POST", { content: "Acesso indevido" }, cookie)).status,
      ).toBe(role === "viewer" ? 403 : 404);
    }
    await interruptGeneration(() => api.send("/api/vault/lock", "POST", {}));
    expect(
      (await api.send("/api/vault/unlock", "POST", { passphrase: nativeSyntheticPassphrase }, ""))
        .status,
    ).toBe(200);
    const relogin = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: api.admin.email, password: api.admin.password },
      "",
    );
    expect(relogin.status).toBe(200);
    const renewedCookie = relogin.headers
      .getSetCookie()
      .map((header) => header.split(";")[0])
      .join("; ");
    const reopened = decodeThread(
      await (await api.send(path, "GET", undefined, renewedCookie)).json(),
    );
    expect(reopened.messages.map(({ content }) => content)).toEqual([
      privateMessage,
      privateReply + " [1]",
      "Solicitação JSON",
      privateReply,
    ]);
    for (const name of readdirSync(api.directory).filter((value) =>
      value.startsWith("clinic.plumavault"),
    )) {
      const bytes = readFileSync(join(api.directory, name));
      expect(bytes.includes(privateMessage)).toBe(false);
      expect(bytes.includes(privateReply)).toBe(false);
    }
  } finally {
    await api.close();
  }
}, 30000);

const nextAssistantGate = () => ({
  entered: Promise.withResolvers<void>(),
  finish: Promise.withResolvers<void>(),
});
const readConsultation = async (r: Response) =>
  Schema.decodeUnknownSync(consultationOutputSchema)(await r.json()).consultation;

test("linked assistant publishes no late turn after a changed AI choice or revoked login", async () => {
  const late = "SYNTHETIC_LATE_RESPONSE";
  let gate = nextAssistantGate();
  let calls = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const stage = gate;
      calls++;
      stage.entered.resolve();
      await stage.finish.promise;
      return { content: [{ type: "text", text: late }], finishReason, usage, warnings: [] };
    },
    doStream: async () => {
      const stage = gate;
      calls++;
      return {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "turn" });
            stage.entered.resolve();
            await stage.finish.promise;
            controller.enqueue({ type: "text-delta", id: "turn", delta: late });
            controller.enqueue({ type: "text-end", id: "turn" });
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.close();
          },
        }),
      };
    },
  });
  const api = await createNativeHttpFixture({ models: { models: { scribe: model } } });
  try {
    const patient = await api.patient();
    let encounter = await readConsultation(
      await api.send("/api/consultations/start", "POST", { patientId: patient.id }),
    );
    const setChoice = async (aiPreference: "informed" | "declined") => {
      encounter = await readConsultation(
        await api.send("/api/consultations/" + encounter.id, "PATCH", {
          aiPreference,
          expectedUpdatedAt: encounter.updatedAt,
        }),
      );
    };
    const thread = decodeThread(
      await (
        await api.send(threads, "POST", {
          title: "Conversa sintética",
          consultationId: encounter.id,
        })
      ).json(),
    );
    const path = threads + "/" + thread.id;
    const input = { content: "Solicitação sintética" };
    expect((await api.send(path + "/messages", "POST", input)).status).toBe(409);
    expect(calls).toBe(0);
    await setChoice("informed");
    const streaming = fetch(api.origin + path + "/messages", {
      method: "POST",
      headers: {
        Cookie: api.cookie,
        Origin: api.origin,
        Accept: "text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });
    await gate.entered.promise;
    await setChoice("declined");
    await setChoice("informed");
    gate.finish.resolve();
    const frames = await (await streaming).text();
    expect(frames).toContain("event: error");
    expect(frames).not.toContain(late);
    expect(decodeThread(await (await api.send(path)).json()).messages).toHaveLength(0);

    gate = nextAssistantGate();
    const pending = api.send(path + "/messages", "POST", input);
    await gate.entered.promise;
    expect((await api.send("/api/auth/sign-out", "POST", {})).ok).toBe(true);
    const relogin = await api.send("/api/auth/sign-in/password", "POST", {
      email: api.admin.email,
      password: api.admin.password,
    });
    expect(relogin.ok).toBe(true);
    const cookie = relogin.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    gate.finish.resolve();
    expect((await pending).status).toBe(401);
    expect(
      decodeThread(await (await api.send(path, "GET", undefined, cookie)).json()).messages,
    ).toHaveLength(0);
    expect(calls).toBe(2);
  } finally {
    gate.finish.resolve();
    await api.close();
  }
});

test("closing and reopening cannot revive linked assistant requests or paired QR grants", async () => {
  const late = "SYNTHETIC_LATE_CLOSED_CHART";
  let gate = nextAssistantGate();
  let calls = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      const stage = gate;
      calls++;
      stage.entered.resolve();
      await stage.finish.promise;
      return { content: [{ type: "text", text: late }], finishReason, usage, warnings: [] };
    },
    doStream: async () => {
      const stage = gate;
      calls++;
      return {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "turn" });
            stage.entered.resolve();
            await stage.finish.promise;
            controller.enqueue({ type: "text-delta", id: "turn", delta: late });
            controller.enqueue({ type: "text-end", id: "turn" });
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.close();
          },
        }),
      };
    },
  });
  const api = await createNativeHttpFixture({ models: { models: { scribe: model } } });
  try {
    const patient = await api.patient();
    let encounter = await readConsultation(
      await api.send("/api/consultations/start", "POST", {
        patientId: patient.id,
        aiPreference: "informed",
      }),
    );
    const encounterPath = "/api/consultations/" + encounter.id;
    encounter = await readConsultation(
      await api.send(encounterPath, "PATCH", {
        expectedUpdatedAt: encounter.updatedAt,
        reasonForEncounter: "Motivo sintético",
        assessment: "Avaliação sintética",
        plan: "Conduta sintética",
        aiDecisionSupportNote: "Registro anterior permanece no histórico",
      }),
    );
    const capturePath = "/api/encounters/" + encounter.id + "/capture-session";
    const capture = async () =>
      Schema.decodeUnknownSync(EncounterCaptureSession)(
        await (await api.send(capturePath, "POST", {})).json(),
      );
    const identity = (token: string) =>
      api.runtime.runPromise(
        Effect.flatMap(EncounterCollaboration, (service) =>
          service.captureIdentity(token, encounter.id),
        ),
      );
    const initialGrant = await capture();
    const initialChoice = encounter.aiPreferenceRecordedAt;
    expect((await identity(initialGrant.token)).scope.aiChoiceAt).toBe(initialChoice);
    const thread = decodeThread(
      await (
        await api.send(threads, "POST", {
          title: "Conversa sintética de conclusão",
          consultationId: encounter.id,
        })
      ).json(),
    );
    const path = threads + "/" + thread.id;
    const input = { content: "Solicitação sintética" };
    const complete = async () => {
      encounter = await readConsultation(
        await api.send(encounterPath + "/complete", "POST", {
          expectedUpdatedAt: encounter.updatedAt,
        }),
      );
      expect(encounter.status).toBe("completed");
    };
    const reopen = async () => {
      const oldChoice = encounter.aiPreferenceRecordedAt;
      encounter = await readConsultation(
        await api.send(encounterPath + "/reopen", "POST", {
          expectedUpdatedAt: encounter.updatedAt,
          reason: "Revisão manual sintética",
        }),
      );
      expect(encounter.status).toBe("in_progress");
      expect(encounter.aiPreference).toBeUndefined();
      expect(encounter.aiPreferenceRecordedAt).toBeUndefined();
      expect(encounter.aiPreferenceRecordedByUserId).toBeUndefined();
      expect(encounter.aiDecisionSupportNote).toBe("Registro anterior permanece no histórico");
      expect((await api.send(capturePath, "POST", {})).status).toBe(409);
      encounter = await readConsultation(
        await api.send(encounterPath, "PATCH", {
          expectedUpdatedAt: encounter.updatedAt,
          aiPreference: "informed",
        }),
      );
      expect(encounter.aiPreferenceRecordedAt).not.toBe(oldChoice);
      expect(encounter.aiPreferenceRecordedByUserId).toBe(encounter.createdByUserId);
    };

    const json = api.send(path + "/messages", "POST", input);
    await gate.entered.promise;
    await complete();
    await expect(identity(initialGrant.token)).rejects.toThrow();
    gate.finish.resolve();
    expect((await json).status).toBe(409);
    expect((await api.send(path + "/messages", "POST", input)).status).toBe(409);
    expect(
      (
        await api.send("/api/assistant/improve-document", "POST", {
          consultationId: encounter.id,
          documentTitle: "Documento sintético",
          currentText: "Texto sintético",
          instruction: "Revisar",
        })
      ).status,
    ).toBe(409);
    const history = decodeThread(await (await api.send(path)).json());
    expect(history.messages).toHaveLength(0);
    expect(calls).toBe(1);
    await reopen();
    await expect(identity(initialGrant.token)).rejects.toThrow();

    const secondGrant = await capture();
    expect((await identity(secondGrant.token)).scope.aiChoiceAt).toBe(
      encounter.aiPreferenceRecordedAt,
    );
    gate = nextAssistantGate();
    const streaming = fetch(api.origin + path + "/messages", {
      method: "POST",
      headers: {
        Origin: api.origin,
        Cookie: api.cookie,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(input),
    });
    await gate.entered.promise;
    await complete();
    await reopen();
    gate.finish.resolve();
    const frames = await (await streaming).text();
    expect(frames).toContain("event: error");
    expect(frames).not.toContain(late);
    expect(decodeThread(await (await api.send(path)).json()).messages).toHaveLength(0);
    expect(calls).toBe(2);
    await expect(identity(secondGrant.token)).rejects.toThrow();
    expect((await identity((await capture()).token)).scope.aiChoiceAt).toBe(
      encounter.aiPreferenceRecordedAt,
    );
  } finally {
    gate.finish.resolve();
    await api.close();
  }
}, 30_000);

const openSourceGate = (early: boolean) => ({
  early,
  began: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
});

test("queued clinical output validates original sources before each frame without buffering unlinked chats", async () => {
  const first = "SYNTHETIC_EARLY_CHUNK",
    last = "SYNTHETIC_LATE_CHUNK";
  let gate = openSourceGate(false);
  const model = new MockLanguageModelV4({
    doStream: async () => {
      const g = gate;
      return {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "response" });
            if (g.early) controller.enqueue({ type: "text-delta", id: "response", delta: first });
            g.began.resolve();
            await g.release.promise;
            controller.enqueue({ type: "text-delta", id: "response", delta: last });
            controller.enqueue({ type: "text-end", id: "response" });
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.close();
          },
        }),
      };
    },
  });
  const api = await createNativeHttpFixture({ models: { models: { scribe: model } } });
  try {
    const one = await api.patient(),
      two = await api.patient("52998224725");
    const create = async (patientId: string | null) => {
      const r = await api.send(threads, "POST", { title: "Conversa sintética", patientId });
      expect(r.status).toBe(201);
      return threads + "/" + decodeThread(await r.json()).id;
    };
    const clinical = await create(one.id),
      generic = await create(null);
    const request = (path: string) =>
      fetch(api.origin + path + "/messages", {
        method: "POST",
        headers: {
          Origin: api.origin,
          Cookie: api.cookie,
          Accept: "text/event-stream",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: "Teste sintético" }),
      });
    const addLab = (id: string) =>
      api.send("/api/patients/" + id + "/labs", "POST", {
        requestId: crypto.randomUUID(),
        analyte: "urea",
        value: 5,
        unit: "mmol/L",
        measuredAt: "2025-12-01",
      });
    // First case: no token yet. Second: one valid early frame already visible, later frame denied.
    // Another patient's change and a generic conversation keep progressive delivery.
    for (const [path, early, editPatient, allowed] of [
      [clinical, false, one.id, false],
      [clinical, true, one.id, false],
      [clinical, true, two.id, true],
      [generic, true, one.id, true],
    ] as const) {
      gate = openSourceGate(early);
      const savedBefore = decodeThread(await (await api.send(path)).json()).messages.length;
      const pending = request(path);
      await gate.began.promise;
      const read = async (reader: ReadableStreamDefaultReader<string>, stopEarly = false) => {
        let text = "";
        while (true) {
          const part = await reader.read();
          if (part.done) return text;
          text += part.value;
          if (stopEarly && text.includes(first)) return text;
        }
      };
      let prior = "",
        rest = "";
      if (early) {
        const reader = (await pending).body!.pipeThrough(new TextDecoderStream()).getReader();
        prior = await read(reader, true);
        expect(prior).toContain("event: delta");
        expect(prior).toContain(first);
        expect((await addLab(editPatient)).status).toBe(201);
        gate.release.resolve();
        rest = await read(reader);
      } else {
        expect((await addLab(editPatient)).status).toBe(201);
        gate.release.resolve();
        rest = await (await pending).text();
      }
      if (allowed) {
        expect(rest).toContain(last);
        expect(rest).toContain("event: done");
        expect(rest).not.toContain("event: error");
      } else {
        expect(rest).not.toContain(last);
        expect(rest).not.toContain("event: delta");
        expect(rest).not.toContain("event: done");
        expect(rest).toContain("event: error");
      }
      expect(decodeThread(await (await api.send(path)).json()).messages.length).toBe(
        savedBefore + (allowed ? 2 : 0),
      );
    }
  } finally {
    gate.release.resolve();
    await api.close();
  }
}, 60000);

test("clinical assistant reads clinician-corrected transcript wording instead of raw ASR text", async () => {
  const seenPrompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      seenPrompts.push(JSON.stringify(prompt));
      return {
        content: [{ type: "text", text: "Registro confirmado." }],
        finishReason,
        usage,
        warnings: [],
      };
    },
  });
  const api = await createNativeHttpFixture({ models: { models: { scribe: model } } });
  try {
    const patient = await api.patient();
    const consultation = await readConsultation(
      await api.send("/api/consultations/start", "POST", {
        patientId: patient.id,
        aiPreference: "informed",
      }),
    );
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() => {
            const { id, name, role } = readVaultSession(
              vault,
              new Headers({ Cookie: api.cookie }),
            )!.user;
            vault.append(
              prepareTranscriptFinal(
                { id, name, role },
                {
                  factType: "transcript_final",
                  turnId: crypto.randomUUID(),
                  streamId: crypto.randomUUID(),
                  encounterId: consultation.id,
                  patientId: patient.id,
                  sequence: 0,
                  text: "Paciente usa dipirona 600 mg.",
                  speaker: "unknown",
                  segment: { id: "1-1", speakerId: "1", revision: 1 },
                  startedAtMs: 0,
                  endedAtMs: 1200,
                  diarizationReconciled: false,
                  recordedAt: new Date().toISOString(),
                  uncertainties: [
                    {
                      id: "u1",
                      kind: "substitution",
                      surfaceText: "dipirona",
                      startChar: 13,
                      endChar: 21,
                      startMs: 300,
                      endMs: 700,
                      alternatives: [
                        { text: "ibuprofeno", supportCount: 1, beamSize: 4, deltaScore: 0.05 },
                      ],
                      wordConfidence: 0.65,
                      triggerReasons: ["tight_beam_tie"],
                    },
                  ],
                },
                crypto.randomUUID(),
              ),
              nativeVaultReducer,
            );
          }),
        ),
      ),
    );
    const resolved = await api.send(
      `/api/encounters/${consultation.id}/uncertainties/u1`,
      "PATCH",
      {
        status: "edited_manual",
        chosenText: "ibuprofeno",
        reviewTimeMs: 400,
      },
    );
    expect(resolved.status).toBe(200);
    const created = await api.send(threads, "POST", {
      title: "Revisão de transcrição",
      consultationId: consultation.id,
    });
    expect(created.status).toBe(201);
    const thread = decodeThread(await created.json());
    const reply = await api.send(`${threads}/${thread.id}/messages`, "POST", {
      content: "Qual medicamento foi relatado?",
    });
    expect(reply.status).toBe(201);
    expect(seenPrompts.some((p) => p.includes("ibuprofeno 600 mg"))).toBe(true);
    expect(seenPrompts.some((p) => p.includes("dipirona 600 mg"))).toBe(false);
  } finally {
    await api.close();
  }
}, 20_000);
