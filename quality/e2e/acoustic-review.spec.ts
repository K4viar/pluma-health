import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { WebSocketRoute } from "@playwright/test";
import { Schema } from "effect";
import { AudioReviewTelemetry } from "@pluma/contracts/realtime/audio-stream";
import { EncounterTranscript } from "@pluma/contracts/realtime/encounter-api";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import { startClinicalAiFixture } from "./clinical-ai-fixture";
import { signIn } from "./helpers";
import { expect, test } from "./native-fixture";

test.use({ fixtureServer: "acoustic" });
test("reviewing the recorded word updates the draft, native score and encrypted review counters", async ({
  page,
  native,
}) => {
  test.setTimeout(105_000);
  const { credentials, patientId, encounterId } = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        credentials: Schema.Struct({ name: Schema.String, password: Schema.String }),
        patientId: Schema.String,
        encounterId: Schema.String,
      }),
    ),
  )(readFileSync(join(native.directory, "acoustic-fixture.json"), "utf8"));
  const base = native.apiUrl + "/api/encounters/" + encounterId;
  const ai = await startClinicalAiFixture(true);
  try {
    const local = (model: string) => ({ kind: "local", baseUrl: ai.baseUrl, model });
    await page.setViewportSize({ width: 1280, height: 850 });
    await signIn(page, credentials, native.webUrl);
    const settings = await page.request.put(native.apiUrl + "/api/settings/ai", {
      headers: { Origin: native.webUrl },
      data: {
        scribe: local("scribe"),
        score_extractor: { ...local("score"), calculatorTools: "structured" },
        rx_selector: local("rx"),
      },
    });
    expect(settings.status(), await settings.text()).toBe(200);
    // A validated first-person claim needs a clinician-identified speaker, not an ASR speaker guess.
    const turns = Schema.decodeUnknownSync(Schema.Array(EncounterTranscript))(
      await (await page.request.get(base + "/transcripts")).json(),
    );
    const first = turns.find((turn) => turn.uncertainties?.some((point) => point.id === "u-polar"));
    if (!first) throw new Error("Missing archived synthetic turn");
    expect(first.speaker).toBe("unknown");
    const speaker = await page.request.patch(base + "/transcripts/" + first.turnId, {
      headers: { Origin: native.webUrl },
      data: { speaker: "patient" },
    });
    expect(speaker.status(), await speaker.text()).toBe(200);
    expect(await speaker.json()).toMatchObject({ speaker: "patient", diarizationReconciled: true });
    const connected = Promise.withResolvers<WebSocketRoute>();
    await page.routeWebSocket(/\/ws\/encounters\//u, (socket) => {
      socket.connectToServer();
      connected.resolve(socket);
    });
    await page.goto(native.webUrl + "/patients/" + patientId + "?tab=consulta");
    const socket = await connected.promise;
    const presence = (recording: boolean) =>
      socket.send(
        JSON.stringify({
          version: 1,
          type: "presence",
          payload: {
            roomId: encounterId,
            clinicianId: "synthetic",
            clientId: 714,
            status: recording ? "active" : "disconnected",
            updatedAt: new Date().toISOString(),
            deviceKind: "mobile",
            isRecordingAudio: recording,
            cursor: null,
          },
        }),
      );
    const feed = page.getByTestId("live-transcript-feed");
    if (!(await feed.isVisible()))
      await page.getByRole("button", { name: "Transcrição", exact: true }).click();
    await expect(feed).toContainText("Sem gravação ativa");
    presence(true);
    await expect(page.getByTestId("live-recording-indicator")).toHaveAttribute(
      "data-recording",
      "true",
    );
    const common = {
      encounterId,
      patientId,
      streamId: crypto.randomUUID(),
      turnId: crypto.randomUUID(),
      sequence: 0,
      speaker: "unknown",
      startedAtMs: 0,
      endedAtMs: 1200,
      diarizationReconciled: false,
      recordedAt: new Date().toISOString(),
    };
    const transcript = (event: object) =>
      socket.send(
        JSON.stringify({ version: 1, type: "transcript", payload: { ...common, ...event } }),
      );
    transcript({
      kind: "final",
      segment: { speakerId: "1", id: "live", revision: 1 },
      text: "Áudio de monitor.",
    });
    await expect(feed.getByText("Áudio de monitor.", { exact: true })).toBeVisible();
    transcript({
      kind: "refined",
      segmentId: "live",
      speakerId: "1",
      revision: 2,
      text: "Áudio de monitoração.",
      uncertainties: [
        {
          id: "u-live",
          kind: "low_confidence",
          surfaceText: "Áudio",
          alternatives: [],
          wordConfidence: 0.8,
          startMs: 0,
          endMs: 300,
          triggerReasons: ["low_confidence_collapse"],
        },
      ],
    });
    await expect(feed.getByText("Áudio de monitoração.", { exact: true })).toBeVisible();
    await expect(feed.getByText("Áudio de monitor.", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /pontos? de áudio para confirmar/iu }),
    ).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    presence(false);
    await expect(page.getByTestId("live-recording-indicator")).toHaveAttribute(
      "data-recording",
      "false",
    );

    await page.getByRole("button", { name: "Revisar propostas", exact: true }).click();
    const ask = page.getByTestId("scribe-merge-button");
    await ask.click();
    const draft = page.getByTestId("scribe-review-document");
    await expect(draft).toContainText("Fico em segura para sair sozinha.");
    await page.keyboard.press("Control+k");
    await page.getByLabel("Comando", { exact: true }).fill("calcular CURB-65");
    const trigger = page.getByRole("button", { name: "CURB-65 / CRB-65", exact: true });
    const [originalResponse] = await Promise.all([
      page.waitForResponse(base + "/scores/propose"),
      trigger.click(),
    ]);
    expect(originalResponse.status(), await originalResponse.text()).toBe(200);
    const [original] = Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard))(
      await originalResponse.json(),
    );
    expect(original).toMatchObject({ kind: "computable", numericScore: 2 });
    await expect(
      page.getByText("Revise a proposta no painel de IA.", { exact: false }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Voltar à consulta" }).click();
    const count = page.getByRole("button", { name: /pontos? de áudio para confirmar/iu });
    await expect(count).toContainText("2 pontos");
    presence(true);
    await expect(count).toHaveCount(0);
    await expect(draft.locator("button[data-review-point]")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    presence(false);
    await expect(count).toContainText("2 pontos");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      localStorage.setItem("theme", "dark");
      document.documentElement.classList.add("dark");
    });
    const mark = draft.locator('button[data-review-point="u-polar"]');
    await mark.focus();
    await expect(mark).toBeFocused();
    await mark.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Revisar ponto de áudio" });
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toContainText(/\b\d+(?:[.,]\d+)?\s*%|probabilidade de acerto/iu);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const [clip] = await Promise.all([
      page.waitForResponse(base + "/uncertainties/u-polar/audio"),
      dialog.getByRole("button", { name: "Ouvir trecho", exact: true }).click(),
    ]);
    expect(clip.status()).toBe(200);
    expect((await clip.body()).subarray(0, 4).toString()).toBe("RIFF");
    const player = dialog.locator("audio");
    await expect
      .poll(() => player.evaluate((el) => (el instanceof HTMLAudioElement ? el.duration : 0)))
      .toBeCloseTo(1.38, 2);
    await dialog.getByRole("button", { name: "Ouvir novamente" }).click();
    await expect
      .poll(() => player.evaluate((el) => el instanceof HTMLAudioElement && el.currentTime > 0))
      .toBe(true);
    await test.info().attach("Revisão em tela móvel e tema escuro", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await dialog.getByRole("button", { name: "Próximo ponto" }).click();
    await expect(dialog).toContainText("FR 32 irpm.");
    await dialog.getByRole("button", { name: "Ponto anterior" }).click();
    const [choice] = await Promise.all([
      page.waitForResponse(base + "/uncertainties/u-polar"),
      dialog.getByRole("button", { name: "Trocar por insegura", exact: true }).click(),
    ]);
    expect(await choice.json()).toMatchObject({
      id: "u-polar",
      status: "replaced_with_alternative",
      chosenText: "insegura",
    });
    await expect(draft).toContainText("Fico insegura para sair sozinha.");
    await expect(count).toContainText("1 ponto");
    await page
      .getByTestId("embedded-score-card")
      .locator('button[data-review-point="u-fr"]')
      .first()
      .click();
    const [computed] = await Promise.all([
      page.waitForResponse(base + "/scores/review"),
      dialog.getByRole("button", { name: "Trocar por 22", exact: true }).click(),
    ]);
    expect(computed.status(), await computed.text()).toBe(200);
    expect(Schema.decodeUnknownSync(ScoreProposalCard)(await computed.json())).toMatchObject({
      kind: "computable",
      numericScore: 1,
      engineStamp: { engine: "medcalc-lean" },
    });
    await expect(count).toHaveCount(0);
    const reviewedClaim = page.getByTestId("scribe-claim").filter({
      has: page.getByText("Texto proposto: Fico insegura para sair sozinha.", { exact: true }),
    });
    await expect(reviewedClaim).toContainText("Entrada do profissional");
    await expect(reviewedClaim).toContainText("Transcrição · Falante: paciente");
    await expect(reviewedClaim).toContainText("Fico em segura para sair sozinha.");
    await reviewedClaim.getByRole("combobox").selectOption("accept");
    const [receipt] = await Promise.all([
      page.waitForResponse(base + "/scribe/decisions"),
      page.getByRole("button", { name: "Confirmar decisões selecionadas" }).click(),
    ]);
    expect(receipt.ok(), await receipt.text()).toBe(true);
    const editor = page.getByTestId("clinical-editor-yjs").locator("[contenteditable=true]");
    await expect(editor).toContainText("Fico insegura para sair sozinha.");
    const [rx] = await Promise.all([
      page.waitForResponse(base + "/rx/propose"),
      page.getByRole("button", { name: "Sugerir prescrições" }).click(),
    ]);
    expect(rx.status(), await rx.text()).toBe(200);
    const blocked = page.locator('[data-rx-blocked="true"]');
    await blocked.locator('button[data-review-point="u-allergy"]').click();
    await expect(dialog).toContainText("amitriptilina");
    const [updatedRx] = await Promise.all([
      page.waitForResponse(base + "/rx/propose"),
      dialog.getByRole("button", { name: "Ignorar", exact: true }).click(),
    ]);
    expect(await updatedRx.json()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          blocked: true,
          alerts: expect.arrayContaining([
            expect.objectContaining({ code: "renal_data_missing", severity: "blocking" }),
          ]),
        }),
      ]),
    );
    await expect(count).toHaveCount(0);
    await expect(blocked.getByTestId("rx-blocked-banner")).toBeVisible();
    await expect(blocked.getByTestId("rx-approve-button")).toHaveCount(0);
    const telemetry = Schema.decodeUnknownSync(AudioReviewTelemetry)(
      await (await page.request.get(base + "/audio-review/telemetry")).json(),
    );
    expect(telemetry).toMatchObject({
      funnel1Count: 3,
      funnel2PromotedCount: 3,
      replacedCount: 2,
      dismissedCount: 1,
    });
    expect(telemetry.avgReviewTimeMs).toBeGreaterThan(0);
    const saved = Schema.decodeUnknownSync(Schema.Array(EncounterTranscript))(
      await (await page.request.get(base + "/transcripts")).json(),
    );
    expect(saved.flatMap((turn) => turn.uncertainties ?? []).map((span) => span.status)).toEqual([
      "replaced_with_alternative",
      "replaced_with_alternative",
      "dismissed",
    ]);
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Revisar propostas", exact: true }),
    ).toBeVisible();
    await expect(count).toHaveCount(0);
  } finally {
    await ai.close();
  }
});
