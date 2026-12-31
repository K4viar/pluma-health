import { test as sharedTest } from "@playwright/test";
import { assistantThreadSchema } from "@pluma/contracts/ai/assistant";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { manualFollowup as scenario } from "../seed/fixtures/manual-followup";
import { Schema } from "effect";
import { ScribeDecisionResult } from "@pluma/contracts/ai/scribe-decision";
import {
  clinicalFormDraftOutputSchema,
  consultationOutputSchema,
} from "@pluma/contracts/consultation";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import { EncounterServerMessage } from "@pluma/contracts/realtime/protocol";
import {
  AcceptedEncounterScore,
  EncounterCaptureSession,
  EncounterTranscript,
  PatientLongitudinalContext,
} from "@pluma/contracts/realtime/encounter-api";
import { YjsSnapshotCommit } from "@pluma/contracts/realtime/yjs-sync";
import {
  apiBaseUrl,
  createPatientAndOpen,
  installSyntheticMicrophone,
  openMainNavigation,
  setupFirstAdmin,
  signIn,
  signInAsAdmin,
  vaultMasterPassphrase,
} from "./helpers";
import { expect, test } from "./native-fixture";
import { manualReason, startClinicalAiFixture, transcript } from "./clinical-ai-fixture";

test("mobile and desktop share an encounter with live audio and clinician-controlled chart writes", async ({
  browser,
  native,
}, testInfo) => {
  test.setTimeout(90_000);
  const ai = await startClinicalAiFixture();
  const context = await browser.newContext({
    baseURL: native.webUrl,
    viewport: { width: 1280, height: 800 },
  });
  const mobileContext = await browser.newContext({
    baseURL: native.webUrl,
    viewport: { width: 390, height: 844 },
  });
  try {
    context.setDefaultTimeout(10_000);
    const desktop = await context.newPage();
    const api = (path: string) => native.apiUrl + path;
    const headers = { Origin: native.webUrl };
    await setupFirstAdmin(desktop, { auditOnboarding: false });
    await signInAsAdmin(desktop);
    await openMainNavigation(desktop, "Configurações");
    await desktop.getByRole("button", { name: "Cofre e segurança", exact: true }).click();
    await desktop.getByRole("button", { name: "Trancar cofre", exact: true }).click();
    await desktop.getByLabel("Senha mestra do cofre", { exact: true }).fill(vaultMasterPassphrase);
    await desktop.getByRole("button", { name: "Destrancar cofre", exact: true }).click();
    await expect(desktop.getByRole("heading", { name: "Configurações" })).toBeVisible();

    const clinician = {
      name: "Dra. Colaboração E2E",
      email: "clinical-flow@example.invalid",
      password: "synthetic-clinical-flow-password",
      role: "clinician",
    };
    const invitation = await desktop.request.post(api("/api/users"), { headers, data: clinician });
    expect(invitation.status(), await invitation.text()).toBe(201);
    await desktop.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
    await expect(desktop).toHaveURL(/\/login$/u);
    await signIn(desktop, clinician);

    const localModel = (model: string) => ({ kind: "local", baseUrl: ai.baseUrl, model });
    const settings = await desktop.request.put(api("/api/settings/ai"), {
      headers,
      data: {
        stt: localModel("whisper"),
        scribe: localModel("scribe"),
        score_extractor: { ...localModel("score"), calculatorTools: "structured" },
        rx_selector: localModel("rx"),
      },
    });
    expect(settings.status(), await settings.text()).toBe(200);

    await createPatientAndOpen(desktop, {
      name: "Paciente Colaboração E2E",
      cpf: "529.982.247-25",
      dateOfBirth: `${new Date().getUTCFullYear() - 70}-01-01`,
    });
    await desktop.getByRole("button", { name: "Adicionar alergia/alerta" }).click();
    await desktop.getByLabel("Nome").fill("Penicilina");
    await desktop.getByLabel("Detalhes").fill("Reação imediata documentada");
    await desktop.getByRole("button", { name: "Adicionar alergia", exact: true }).click();
    await expect(desktop.getByText("Alergias: Penicilina")).toBeVisible();
    const patientUrl = new URL(desktop.url());
    patientUrl.searchParams.set("tab", "consulta");
    await desktop.goto(patientUrl.href);
    const [startResponse] = await Promise.all([
      desktop.waitForResponse(api("/api/consultations/start")),
      desktop.getByRole("button", { name: "Iniciar atendimento" }).click(),
    ]);
    expect(startResponse.status()).toBe(201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await startResponse.json(),
    );
    const { id: encounterId, patientId } = consultation;
    await desktop.getByText("Uso de IA · Escolha não registrada", { exact: true }).click();
    await desktop.getByLabel("Escolha sobre IA neste atendimento").selectOption("informed");
    await expect(
      desktop.getByText("Uso de IA · Paciente informado sobre o uso de IA", { exact: true }),
    ).toBeVisible();
    const encounterApi = api(`/api/encounters/${encounterId}`);
    const startRecording = desktop.getByRole("button", { name: "Iniciar gravação", exact: true });
    await expect(startRecording).toBeEnabled();
    await expect(startRecording).toBeInViewport();
    await desktop.screenshot({ path: testInfo.outputPath("atendimento-inicio.png") });
    const colleague = await context.newPage();
    await colleague.setViewportSize({ width: 390, height: 844 });
    await colleague.addInitScript(() => localStorage.setItem("theme", "dark"));
    await colleague.goto(patientUrl.href);
    const colleagueEditor = colleague
      .getByTestId("clinical-editor-yjs")
      .locator("[contenteditable=true]");
    await expect(colleagueEditor).toBeEditable();
    await expect(desktop.getByTestId("desktop-remote-mic-start")).toHaveCount(0);
    await expect(
      colleague.getByRole("button", { name: "Revisar e concluir", exact: true }),
    ).toBeInViewport();
    await colleague.getByRole("button", { name: "Revisar propostas", exact: true }).focus();
    await expect(
      colleague.getByRole("button", { name: "Revisar propostas", exact: true }),
    ).toBeFocused();
    expect(await colleague.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await colleague.screenshot({ path: testInfo.outputPath("atendimento-movel-escuro.png") });
    await colleague.getByRole("button", { name: "Revisar propostas", exact: true }).click();
    await expect(colleague.getByTestId("scribe-merge-button")).toBeInViewport({ ratio: 1 });
    const choose = colleague.getByRole("button", { name: "Escolher calculadora", exact: true });
    await choose.click();
    const search = colleague.getByRole("searchbox", { name: "Buscar calculadora", exact: true });
    await expect(search).toBeFocused();
    await search.fill("ckd epi");
    await expect(
      colleague.getByRole("button", { name: "CKD-EPI 2021", exact: true }),
    ).toBeInViewport();
    await colleague.keyboard.press("Escape");
    await expect(choose).toBeFocused();
    const readPatientRecord = async () => {
      const response = await desktop.request.get(api(`/api/patients/${patientId}/longitudinal`));
      expect(response.status()).toBe(200);
      return Schema.decodeUnknownSync(PatientLongitudinalContext)(await response.json());
    };

    const issued = await desktop.request.post(encounterApi + "/capture-session", {
      headers,
      data: {},
    });
    expect(issued.status()).toBe(201);
    const { token, expiresAt } = Schema.decodeUnknownSync(EncounterCaptureSession)(
      await issued.json(),
    );
    const mobile = await mobileContext.newPage();
    await installSyntheticMicrophone(mobile);
    await mobile.goto(`/capture/${encounterId}?captureToken=${token}`);

    const quickNotes = mobile.getByTestId("mobile-quick-notes");
    const editor = desktop.getByTestId("clinical-editor-yjs").locator("[contenteditable=true]");
    await expect(quickNotes).toBeEditable();
    await expect(desktop.getByTestId("desktop-remote-mic-start")).toBeEnabled();
    await expect(editor).toBeEditable();
    const mobileNote = "Sintomas registrados no celular.";
    const desktopNote = "Exame registrado no computador.";
    const manualAssessment = "Sem dispneia em repouso.";
    const assessment = desktop.getByRole("textbox", { name: "Avaliação", exact: true });
    await quickNotes.pressSequentially(mobileNote);
    await mobile.keyboard.press("Enter");
    const paragraphs = editor.locator("p");
    await expect(paragraphs).toHaveCount(2);
    await expect(paragraphs.first()).toHaveText(mobileNote);
    await expect(paragraphs.last()).toBeEmpty();
    await desktop.bringToFront();
    await paragraphs.last().click({ position: { x: 3, y: 5 } });
    await desktop.keyboard.type(desktopNote);
    await expect(quickNotes).toContainText(desktopNote);
    await expect(quickNotes).toContainText(mobileNote);
    await desktop.getByLabel("Motivo do atendimento").fill(manualReason);
    await assessment.fill(manualAssessment);

    const recording = desktop.getByTestId("live-recording-indicator");
    const feed = desktop.getByTestId("live-transcript-feed");
    const toggle = mobile.getByTestId("mobile-audio-toggle");
    await mobile.bringToFront();
    await toggle.click();
    await expect(recording).toHaveAttribute("data-recording", "true");
    await expect(feed.getByText(`Prévia — ${transcript}`, { exact: false })).toBeVisible();
    const mobileFeed = mobile.getByTestId("mobile-transcript-preview");
    await expect(mobileFeed).toContainText(transcript);
    await toggle.click();
    await expect(feed.getByRole("listitem").getByText(transcript, { exact: true })).toBeVisible();
    await expect(recording).toHaveAttribute("data-recording", "false");
    const transcripts = await desktop.request.get(encounterApi + "/transcripts");
    expect(transcripts.status()).toBe(200);
    expect(
      Schema.decodeUnknownSync(Schema.Array(EncounterTranscript))(await transcripts.json()),
    ).toMatchObject([{ factType: "transcript_final", text: transcript, patientId, encounterId }]);

    await desktop.bringToFront();
    await expect(desktop.getByTestId("encounter-proposal-generation")).toHaveText(
      /Propostas prontas para revisão/u,
    );
    const replayedRx = Promise.withResolvers<string>();
    desktop.on("websocket", (socket) => {
      if (!new URL(socket.url()).pathname.endsWith(`/encounters/${encounterId}`)) return;
      socket.on("framereceived", ({ payload }) => {
        if (typeof payload !== "string" || !payload.includes('"type":"proposal"')) return;
        const message = Schema.decodeUnknownSync(EncounterServerMessage)(JSON.parse(payload));
        if (message.type !== "proposal" || message.payload.kind !== "rx") return;
        const proposal = message.payload.proposal;
        expect(proposal).toMatchObject({
          protocolId: "pneumonia-comunitaria",
          blocked: true,
          alerts: expect.arrayContaining([
            expect.objectContaining({ code: "cross_reactive_allergy", severity: "blocking" }),
          ]),
        });
        replayedRx.resolve(proposal.proposalId);
      });
    });
    await desktop.reload();
    await desktop.getByRole("button", { name: "Revisar propostas", exact: true }).click();
    await expect(
      desktop.getByRole("heading", { name: "Rascunho clínico para revisão" }),
    ).toBeVisible();
    await desktop.screenshot({ path: testInfo.outputPath("atendimento-revisao.png") });
    const conflict = desktop
      .getByTestId("source-conflict-badge")
      .filter({ hasText: manualAssessment });
    await expect(conflict).toContainText("Mantido texto manual");
    await expect(editor).not.toContainText("Apresenta tosse seca relatada durante a consulta.");
    await desktop.keyboard.press("Control+k");
    await desktop.getByLabel("Comando", { exact: true }).fill("calcular CURB-65");
    const stalled = ai.holdNextScore();
    await desktop.getByRole("button", { name: "CURB-65 / CRB-65", exact: true }).click();
    await stalled.started;
    await desktop.getByRole("button", { name: "Cancelar cálculo", exact: true }).click();
    await expect(desktop.getByText("Cálculo cancelado.", { exact: true })).toBeVisible();
    await stalled.stopped;
    await expect(
      desktop.getByRole("button", { name: "CURB-65 / CRB-65", exact: true }),
    ).toBeEnabled();
    await desktop.getByRole("button", { name: "CURB-65 / CRB-65", exact: true }).click();
    await expect(
      desktop.getByText("Revise a proposta no painel de IA.", { exact: false }),
    ).toBeVisible();
    await desktop.getByRole("button", { name: "Voltar à consulta" }).click();
    const scoreCard = desktop.getByTestId("embedded-score-card");
    await expect(scoreCard).toHaveAttribute("data-card-kind", "computable");
    await expect(scoreCard).toContainText("CURB-65");
    const discoveryPath = api("/api/settings/ai/calculator-discovery");
    const [disabledDiscovery] = await Promise.all([
      desktop.waitForResponse(
        (response) => response.url() === discoveryPath && response.request().method() === "PATCH",
      ),
      desktop
        .getByRole("button", { name: "Não sugerir esta calculadora automaticamente", exact: true })
        .click(),
    ]);
    expect(disabledDiscovery.status()).toBe(200);
    expect(await disabledDiscovery.json()).toEqual({ enabled: true, excludedIds: ["curb-65"] });
    await expect(
      desktop.getByRole("button", { name: "Voltar a sugerir automaticamente", exact: true }),
    ).toBeVisible();

    // The peer changes the shared note after generation. The old review may not be
    // retried against the changed input; even the edited choice needs an explicit new decision.
    const peerUpdate = "Complemento manual do colega.";
    const lastManual = colleagueEditor.locator("p").last();
    await expect(lastManual).toHaveText(desktopNote);
    await lastManual.click();
    await colleague.keyboard.press("End");
    await expect
      .poll(() =>
        lastManual.evaluate((last) => {
          const selection = window.getSelection();
          if (!selection?.isCollapsed || !selection.rangeCount) return false;
          const caret = selection.getRangeAt(0);
          if (!last.contains(caret.endContainer)) return false;
          const tail = document.createRange();
          tail.selectNodeContents(last);
          tail.setStart(caret.endContainer, caret.endOffset);
          return !tail.toString();
        }),
      )
      .toBe(true);
    await colleague.keyboard.press("Enter");
    await colleague.keyboard.type(peerUpdate);
    await expect(editor.locator("p")).toHaveText([mobileNote, desktopNote, peerUpdate]);
    const reviewCough = async () => {
      const held = desktop.getByTestId("scribe-claim").filter({
        has: desktop.getByText(
          "Texto proposto: Apresenta tosse seca relatada durante a consulta.",
          { exact: true },
        ),
      });
      await expect(held.getByRole("option", { name: "Aceitar para rascunho" })).toHaveCount(0);
      await held.getByRole("combobox").selectOption("reject");
      const supported = desktop.getByTestId("scribe-claim").filter({
        has: desktop.getByText("Texto proposto: Paciente refere tosse seca.", { exact: true }),
      });
      await supported.getByRole("combobox").selectOption("edit");
      await supported
        .getByLabel("Texto de sua autoria")
        .fill("Apresenta tosse seca relatada durante a consulta.");
      const [response] = await Promise.all([
        desktop.waitForResponse(
          (r) => r.url() === encounterApi + "/scribe/decisions" && r.request().method() === "POST",
        ),
        desktop.getByRole("button", { name: "Confirmar decisões selecionadas" }).click(),
      ]);
      return response;
    };
    const staleReview = await reviewCough();
    expect(staleReview.status(), await staleReview.text()).toBe(409);
    await expect(desktop.getByText(/A proposta mudou ou já foi revisada/u)).toBeVisible();
    await expect(editor).not.toContainText("Apresenta tosse seca relatada durante a consulta.");
    const [regenerated] = await Promise.all([
      desktop.waitForResponse(encounterApi + "/scribe/propose"),
      desktop.getByRole("button", { name: "Gerar rascunho clínico", exact: true }).click(),
    ]);
    expect(regenerated.status(), await regenerated.text()).toBe(200);
    const draftUrl = api(`/api/consultations/${encounterId}/draft`);
    const [reviewResponse, echoedDraft] = await Promise.all([
      reviewCough(),
      desktop.waitForResponse(
        (r) =>
          r.url() === draftUrl &&
          r.request().method() === "PATCH" &&
          (r.request().postData() ?? "").includes("scribeDecisionId") &&
          (r.request().postData() ?? "").includes(
            "Apresenta tosse seca relatada durante a consulta.",
          ),
      ),
    ]);
    expect(echoedDraft.ok(), await echoedDraft.text()).toBe(true);
    expect(reviewResponse.ok(), await reviewResponse.text()).toBe(true);
    const { receipt } = Schema.decodeUnknownSync(ScribeDecisionResult)(await reviewResponse.json());
    const edited = receipt.items.find((item) => item.action === "edit");
    if (!edited) throw new Error("Expected a confirmed clinician edit");
    expect(echoedDraft.request().postDataJSON()).toMatchObject({
      richTextContentJson: {
        content: expect.arrayContaining([
          expect.objectContaining({
            type: "paragraph",
            attrs: expect.objectContaining({
              scribeDecisionId: receipt.id,
              scribeClaimId: edited.claimId,
            }),
          }),
        ]),
      },
    });
    await expect(
      desktop.getByText("Texto inserido no rascunho desta consulta.", { exact: true }),
    ).toBeVisible();
    await expect(editor.getByRole("heading", { name: "exame" })).toBeVisible();
    await expect(editor).toContainText("Apresenta tosse seca relatada durante a consulta.");
    await expect(editor).not.toContainText("Paciente relata dispneia em repouso.");
    await expect(assessment).toHaveValue(manualAssessment);
    await expect(editor).toContainText(desktopNote);

    // Commit the Scribe content before later changes to clinical context (score, pregnancy).
    // The preceding awaited autosave mirrors the same note; it is not a clinical recording.
    const preSave = await desktop.request.get(encounterApi + "/scribe/decisions");
    expect(await preSave.json()).toMatchObject({
      receipts: [expect.objectContaining({ id: receipt.id, status: "draft_only" })],
    });
    const [scribeSnapshot] = await Promise.all([
      desktop.waitForResponse(encounterApi + "/yjs/snapshot"),
      desktop.getByRole("button", { name: "Salvar atendimento" }).click(),
    ]);
    expect(scribeSnapshot.status(), await scribeSnapshot.text()).toBe(201);
    await expect(desktop.getByText("Salvo no prontuário", { exact: true })).toBeVisible();
    const recorded = await desktop.request.get(encounterApi + "/scribe/decisions");
    expect(await recorded.json()).toMatchObject({
      receipts: [expect.objectContaining({ id: receipt.id, status: "recorded" })],
    });
    const insert = scoreCard.getByTestId("score-insert-button");
    await expect(insert).toHaveText("+ Inserir na evolução");
    expect((await readPatientRecord()).acceptedScores).toEqual([]);
    await expect(editor).not.toContainText("CURB-65");
    await expect(colleagueEditor).toContainText(
      "Apresenta tosse seca relatada durante a consulta.",
    );
    const [staleScore] = await Promise.all([
      desktop.waitForResponse(encounterApi + "/scores/approve"),
      insert.click(),
    ]);
    expect(staleScore.status(), await staleScore.text()).toBe(409);
    expect((await readPatientRecord()).acceptedScores).toEqual([]);

    await desktop.getByRole("button", { name: "Escolher calculadora", exact: true }).click();
    await desktop
      .getByRole("searchbox", { name: "Buscar calculadora", exact: true })
      .fill("curb 65");
    const [freshProposal] = await Promise.all([
      desktop.waitForResponse(encounterApi + "/scores/propose"),
      desktop.getByRole("button", { name: "CURB-65 / CRB-65", exact: true }).click(),
    ]);
    expect(freshProposal.status(), await freshProposal.text()).toBe(200);
    const [freshScore] = Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard))(
      await freshProposal.json(),
    );
    if (!freshScore) throw new Error("Expected an updated score proposal");
    expect(freshScore.calculatorId).toBe("curb-65");
    await expect(desktop.getByRole("dialog", { name: "Escolher calculadora" })).toBeHidden();
    expect((await readPatientRecord()).acceptedScores).toEqual([]);
    const [scoreResponse] = await Promise.all([
      desktop.waitForResponse(encounterApi + "/scores/approve"),
      scoreCard.last().getByTestId("score-insert-button").click(),
    ]);
    expect(scoreResponse.status(), await scoreResponse.text()).toBe(201);
    const accepted = Schema.decodeUnknownSync(AcceptedEncounterScore)(await scoreResponse.json());
    expect(accepted).toMatchObject({
      factType: "accepted_score",
      proposalId: freshScore.proposalId,
      numericScore: 1,
      patientId,
      encounterId,
    });
    expect((await readPatientRecord()).acceptedScores).toEqual([accepted]);
    const scoreText = `${accepted.calculatorName}: ${accepted.scoreDisplay}`;
    await expect(editor).toContainText(scoreText);

    const banner = desktop
      .locator('[data-rx-blocked="true"]')
      .getByTestId("rx-blocked-banner")
      .last();
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Possível reação cruzada com amoxicilina");
    await expect(desktop.getByTestId("rx-approve-button")).toHaveCount(0);
    const clinicalPath = api(`/api/consultations/${encounterId}`);
    const { consultation: currentEncounter } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await (await desktop.request.get(clinicalPath)).json(),
    );
    const { draft } = Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
      await (await desktop.request.get(clinicalPath + "/form-drafts/prescription")).json(),
    );
    const refused = await desktop.request.post(encounterApi + "/rx/preview", {
      headers,
      data: {
        proposalId: await replayedRx.promise,
        quantities: ["1 embalagem"],
        mode: "clinical_record",
        editorScope: {
          kind: "active",
          patientId,
          consultationId: encounterId,
          expectedEncounterUpdatedAt: currentEncounter.updatedAt,
          expectedDraftRevision: draft?.revision ?? null,
        },
      },
    });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "PrescriptionSafetyBlockedError" });
    await expect(desktop.getByLabel("Registros vinculados")).toHaveText(
      "Nenhum registro vinculado",
    );

    await desktop.getByRole("tab", { name: "Informações", exact: true }).click();
    const pregnancyReview = desktop.getByRole("combobox", { name: "Gestação", exact: true });
    await expect(pregnancyReview).toHaveValue("unknown");
    await pregnancyReview.focus();
    await pregnancyReview.press("End");
    await expect(pregnancyReview).toBeFocused();
    await expect(pregnancyReview).toHaveValue("absent");
    const [snapshotResponse] = await Promise.all([
      desktop.waitForResponse(encounterApi + "/yjs/snapshot"),
      desktop.getByRole("button", { name: "Salvar atendimento" }).click(),
    ]);
    expect(snapshotResponse.status(), await snapshotResponse.text()).toBe(201);
    const committed = Schema.decodeUnknownSync(YjsSnapshotCommit)(await snapshotResponse.json());
    await expect(desktop.getByText("Salvo no prontuário", { exact: true })).toBeVisible();
    const saved = await desktop.request.get(api(`/api/consultations/${encounterId}`));
    expect(saved.status()).toBe(200);
    const persisted = Schema.decodeUnknownSync(consultationOutputSchema)(
      await saved.json(),
    ).consultation;
    expect(persisted).toMatchObject({
      assessment: manualAssessment,
      clinicalReview: { pregnancy: "absent" },
      yjsSnapshotBlobId: committed.snapshotBlobId,
    });
    for (const text of [
      mobileNote,
      desktopNote,
      "<h2>exame</h2><p>Apresenta tosse seca relatada durante a consulta.</p>",
      scoreText,
    ])
      expect(persisted.renderedHtml).toContain(text);

    await colleague.getByRole("tab", { name: "Informações", exact: true }).click();
    await expect(colleague.getByRole("combobox", { name: "Gestação", exact: true })).toHaveValue(
      "absent",
    );
    expect(await colleague.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const dateField = colleague.getByLabel("Data clínica", { exact: true });
    await dateField.fill("2025-05-04");
    await expect(colleague.getByRole("combobox", { name: "Gestação", exact: true })).toHaveValue(
      "unknown",
    );
    await dateField.fill(persisted.consultationDate);
    await expect(colleague.getByRole("combobox", { name: "Gestação", exact: true })).toHaveValue(
      "absent",
    );
    await colleague.getByRole("textbox", { name: "Título", exact: true }).fill("Rascunho pessoal");
    await expect(colleague.locator("html")).toHaveClass(/\bdark\b/u);
    const discard = colleague.getByRole("button", { name: "Descartar rascunho pessoal" });
    await discard.scrollIntoViewIfNeeded();
    await expect(discard).toBeInViewport();
    await discard.focus();
    await expect(discard).toBeFocused();
    await discard.press("Enter");
    const discardDialog = colleague.getByRole("dialog", { name: "Descartar rascunho pessoal?" });
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole("button", { name: "Descartar rascunho", exact: true }).click();
    await expect(colleague.getByRole("textbox", { name: "Título", exact: true })).toHaveValue(
      persisted.title,
    );
    await colleague.getByRole("tab", { name: "Evolução principal", exact: true }).click();
    await expect(colleagueEditor).toContainText(desktopNote);
    await expect(editor).toContainText(desktopNote);
    await expect(quickNotes).toContainText(mobileNote);
    await expect(mobileFeed).toContainText(transcript);
    await mobileContext.setOffline(true);
    expect(await mobile.evaluate(() => navigator.onLine)).toBe(false);
    await mobile.clock.setFixedTime(Date.parse(expiresAt) + 1);
    await mobile.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(mobile.getByRole("alert")).toHaveText(
      "Sessão de captura expirada. Gere um novo QR Code no computador e escaneie novamente para continuar.",
    );
    await expect(quickNotes).toHaveCount(0);
    await expect(mobileFeed).toHaveCount(0);
    await expect(toggle).toHaveCount(0);
    await mobile.close();
    await desktop.reload();
    await expect(editor).toContainText(mobileNote);
    await expect(editor).toContainText(desktopNote);
    await expect(editor.getByRole("heading", { name: "exame" })).toBeVisible();
    await expect(editor).toContainText("Apresenta tosse seca relatada durante a consulta.");
    await expect(editor).toContainText(scoreText);
    const history = desktop.locator("details").filter({
      has: desktop.getByText("Histórico de revisão do Scribe", { exact: true }),
    });
    await history.locator("summary").click();
    await expect(
      history.getByText("Texto confirmado na evolução gravada.", { exact: true }),
    ).toBeVisible();
    await expect(
      history.getByText("Aceitas: 0 · Editadas: 1 · Rejeitadas: 1", { exact: true }),
    ).toBeVisible();
    await expect(assessment).toHaveValue(manualAssessment);
    await expect(feed.getByRole("listitem").getByText(transcript, { exact: true })).toBeVisible();
  } finally {
    await Promise.all([context.close(), mobileContext.close(), ai.close()]);
  }
});

sharedTest(
  "linked assistant dictation stops on refusal and closure; historical conversation and standalone use remain available",
  async ({ page }) => {
    test.setTimeout(65_000);
    await signInAsAdmin(page);
    const headers = { Origin: new URL(page.url()).origin };
    const created = await page.request.post(apiBaseUrl + "/api/patients", {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        demographics: {
          ...scenario.patient,
          fullName: "Paciente sintético IA contextual",
          documentId: syntheticCpf(),
        },
      },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
    const start = await page.request.post(apiBaseUrl + "/api/consultations/start", {
      headers,
      data: { patientId: patient.id, aiPreference: "informed" },
    });
    expect(start.ok(), await start.text()).toBe(true);
    let { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json());
    const path = apiBaseUrl + "/api/consultations/" + consultation.id;
    const save = async (fields: Record<string, unknown>) => {
      const response = await page.request.patch(path, {
        headers,
        data: {
          expectedUpdatedAt: consultation.updatedAt,
          ...fields,
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      ({ consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
        await response.json(),
      ));
    };
    await save({
      reasonForEncounter: "Motivo sintético",
      assessment: "Avaliação sintética",
      plan: "Conduta sintética",
    });
    const threadResponse = await page.request.post(apiBaseUrl + "/api/assistant/threads", {
      headers,
      data: { consultationId: consultation.id, title: "Conversa sintética vinculada" },
    });
    expect(threadResponse.ok(), await threadResponse.text()).toBe(true);
    const thread = Schema.decodeUnknownSync(assistantThreadSchema)(await threadResponse.json());
    await page.addInitScript(() => {
      Object.defineProperty(window, "SpeechRecognition", {
        configurable: true,
        value: class extends EventTarget {
          processLocally = false;
          static available() {
            return Promise.resolve("available");
          }
          start() {
            const n = Number(document.body.dataset.localDictationStarts ?? "0");
            document.body.dataset.localDictationStarts = String(n + 1);
          }
          stop() {
            const n = Number(document.body.dataset.localDictationStops ?? "0");
            document.body.dataset.localDictationStops = String(n + 1);
            this.dispatchEvent(new Event("end"));
          }
        },
      });
    });
    // Reopen the stored thread by ID only: no URL consultation context can be trusted.
    await page.goto("/chat?threadId=" + thread.id);
    const composer = page.getByRole("textbox", { name: "Mensagem para o Assistente Clínico" });
    const dictation = page.getByRole("button", { name: "Ditado por voz", exact: true });
    await expect(composer).toBeEnabled();
    await composer.fill("Texto manual não enviado");
    await dictation.click();
    await expect(page.locator("body")).toHaveAttribute("data-local-dictation-starts", "1");
    await save({ aiPreference: "declined" });
    await expect(composer).toBeDisabled({ timeout: 10_000 });
    await expect(dictation).toBeDisabled();
    await expect(page.locator("body")).toHaveAttribute("data-local-dictation-stops", "1");
    await expect(composer).toHaveValue("Texto manual não enviado");
    await expect(page.getByRole("button", { name: "Enviar mensagem" })).toBeDisabled();
    await save({ aiPreference: "informed" });
    await expect(composer).toBeEnabled({ timeout: 10_000 });
    await dictation.click();
    await expect(page.locator("body")).toHaveAttribute("data-local-dictation-starts", "2");
    const completed = await page.request.post(path + "/complete", {
      headers,
      data: { expectedUpdatedAt: consultation.updatedAt },
    });
    expect(completed.ok(), await completed.text()).toBe(true);
    await expect(composer).toBeDisabled({ timeout: 10_000 });
    await expect(page.locator("body")).toHaveAttribute("data-local-dictation-stops", "2");
    await page.goto("/capture/" + consultation.id);
    await expect(
      page.getByText("Este atendimento já foi concluído. Não é possível gravar nesta captura.", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Iniciar gravação" })).toHaveCount(0);
    await page.goto("/chat?new=1");
    await expect(composer).toBeEnabled();
    await expect(dictation).toBeEnabled();
  },
);
