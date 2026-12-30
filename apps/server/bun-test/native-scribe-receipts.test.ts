import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import * as Y from "yjs";
import { prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import {
  ScribeDecisionReceipt,
  ScribeDecisionList,
  ScribeDecisionResult,
} from "@pluma/contracts/ai/scribe-decision";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import { documentTemplateSchema } from "@pluma/contracts/clinical/library";
import {
  type Consultation,
  encounterDraftOutputSchema,
  consultationOutputSchema,
} from "@pluma/contracts/consultation";
import { YjsSnapshotCommit } from "@pluma/contracts/realtime/yjs-sync";
import { readYjsNote, yjsChildren } from "@pluma/realtime-sync/browser";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { EncounterAiService } from "@pluma/server-runtime/encounter-ai";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { readVaultSession } from "@pluma/server-runtime/native-auth";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { publishSnapshot } from "@pluma/vault-store";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const authorized = "Tosse seca.",
  unsupported = "Apresenta febre.",
  denied = "Nega febre.";
const mock = (wait?: () => Promise<void>) =>
  new MockLanguageModelV4({
    doGenerate: async () => {
      await wait?.();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              sections: [
                {
                  section: "História",
                  content: authorized,
                  citations: [{ turnIndex: 0, excerpt: authorized }],
                },
                {
                  section: "História",
                  content: unsupported,
                  citations: [{ turnIndex: 1, excerpt: denied }],
                },
              ],
            }),
          },
        ],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 12, noCache: 12, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 6, text: 6, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
function sectionHeader(section: string) {
  return yjsChildren([
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: section }] },
  ]);
}

async function decode<A, I>(schema: Schema.Codec<A, I>, r: Response, status = 200) {
  expect(r.status).toBe(status);
  return Schema.decodeUnknownSync(schema)(await r.json());
}
type Api = Awaited<ReturnType<typeof createNativeHttpFixture>>;
const start = async (api: Api, id: string) =>
  (
    await decode(
      consultationOutputSchema,
      await api.send("/api/consultations/start", "POST", {
        patientId: id,
        aiPreference: "informed",
      }),
      201,
    )
  ).consultation;

async function encounter(api: Api) {
  const patient = await api.patient(),
    visit = await start(api, patient.id);
  const actor = await api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (life) =>
      life.withVault((v) =>
        Effect.sync(() => {
          const { id, name, role } = readVaultSession(v, new Headers({ Cookie: api.cookie }))!.user;
          const signer = { id, name, role };
          for (const [sequence, text] of [authorized, denied].entries())
            v.append(
              prepareTranscriptFinal(
                signer,
                {
                  factType: "transcript_final",
                  patientId: patient.id,
                  encounterId: visit.id,
                  turnId: crypto.randomUUID(),
                  streamId: crypto.randomUUID(),
                  sequence,
                  speaker: "patient",
                  text,
                  startedAtMs: sequence * 1600,
                  endedAtMs: sequence * 1600 + 1550,
                  diarizationReconciled: false,
                  recordedAt: new Date().toISOString(),
                },
                crypto.randomUUID(),
              ),
              nativeVaultReducer,
            );
          return signer;
        }),
      ),
    ),
  );
  const path = "/api/encounters/" + visit.id;
  return {
    patient,
    visit,
    actor,
    path,
    propose: (opts = {}) => api.send(path + "/scribe/propose", "POST", opts),
    decide: (command: unknown, cookie?: string) =>
      api.send(path + "/scribe/decisions", "POST", command, cookie),
  };
}
async function autosave(
  api: Api,
  visit: Consultation,
  doc: Y.Doc,
  expectedRevision: string | null,
  clinicalReview?: Consultation["clinicalReview"],
) {
  const { draft } = await decode(
    encounterDraftOutputSchema,
    await api.send("/api/consultations/" + visit.id + "/draft", "PATCH", {
      expectedRevision,
      title: visit.title,
      consultationDate: visit.consultationDate,
      reasonForEncounter: visit.reasonForEncounter,
      assessment: visit.assessment,
      plan: visit.plan,
      ...(clinicalReview && { clinicalReview }),
      richTextContentJson: readYjsNote(doc),
    }),
  );
  if (!draft) throw new Error("Expected synthetic persisted draft");
  return draft.revision;
}

async function reviewList(api: Api, path: string) {
  return decode(ScribeDecisionList, await api.send(path + "/scribe/decisions"));
}
async function exportUses(api: Api, patient: string) {
  return (
    await decode(
      chartExportSchema,
      await api.send("/api/exports/patients/" + patient + "/chart", "POST", {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Continuidade sintética.",
      }),
    )
  ).recordedScribeUses;
}
const receiptTest =
  "only a confirmed Yjs revision records a reviewed Scribe use and restores its evidence";
test(
  receiptTest,
  async () => {
    const api = await createNativeHttpFixture({ models: { models: { scribe: mock() } } });
    const doc = new Y.Doc();
    try {
      const { patient, visit, actor, path, propose, decide } = await encounter(api);
      const room = await api.runtime.runPromise(
        Effect.gen(function* () {
          const c = yield* EncounterCollaboration,
            scope = yield* c.check(actor, visit.id, true);
          return yield* c.joinRoom(actor, scope, {
            clientId: doc.clientID,
            deviceKind: "desktop",
            send: () => {},
          });
        }),
      );
      try {
        Y.applyUpdate(doc, room.diff.payload);
        const live = doc.getXmlFragment("default");
        const appendManual = (text: string) =>
          live.push(yjsChildren([{ type: "paragraph", content: [{ type: "text", text }] }]));
        appendManual("Primeira nota manual.");
        await api.runtime.runPromise(room.applyUpdate(Y.encodeStateAsUpdate(doc)));
        const reviewHead = await autosave(api, visit, doc, null);
        appendManual("Contribuição documentada de outro profissional.");
        await api.runtime.runPromise(room.applyUpdate(Y.encodeStateAsUpdate(doc)));
        const draft = await decode(ScribeDraftProposal, await propose());
        const ok = draft.grounding?.claims.find(
            (c) => c.text === authorized && c.status === "supported",
          ),
          held = draft.grounding?.claims.find((c) => c.text === unsupported && c.status === "held");
        if (!ok || !held) throw new Error("Missing sourced or held synthetic claims");
        const list = () => reviewList(api, path);
        expect(await list()).toMatchObject({
          generations: [{ id: draft.proposalId, claimCount: draft.grounding?.claims.length }],
          receipts: [],
        });
        expect(await exportUses(api, patient.id)).toEqual([]);
        const command = {
          requestId: crypto.randomUUID(),
          proposalId: draft.proposalId,
          decisions: [
            { claimId: ok.id, action: "edit", text: "Relata tosse seca hoje." },
            { claimId: held.id, action: "reject" },
          ],
        };
        expect((await decide(command, "")).status).toBe(401);
        const login = await api.send(
          "/api/auth/sign-in/password",
          "POST",
          { email: api.admin.email, password: api.admin.password },
          "",
        );
        expect(login.status).toBe(200);
        const second = login.headers
          .getSetCookie()
          .map((v) => v.split(";")[0])
          .join("; ");
        expect((await decide(command, second)).status).toBe(409);
        for (const action of ["accept", "edit"])
          expect(
            (
              await decide({
                ...command,
                decisions: [
                  { claimId: held.id, action, ...(action === "edit" && { text: "Teste" }) },
                ],
              })
            ).status,
          ).toBe(409);
        const other = await api.patient("52998224725"),
          otherVisit = await start(api, other.id);
        expect(
          (
            await api.send(
              "/api/encounters/" + otherVisit.id + "/scribe/decisions",
              "POST",
              command,
            )
          ).status,
        ).toBe(409);
        const { receipt, replayed, insertions } = await decode(
          ScribeDecisionResult,
          await decide(command),
        );
        expect(replayed).toBe(false);
        expect(receipt.status).toBe("draft_only");
        expect(receipt.recordedRevision).toBeUndefined();
        expect(insertions).toEqual([
          { claimId: ok.id, section: ok.section, text: "Relata tosse seca hoje." },
        ]);
        expect(JSON.stringify(receipt)).not.toContain(unsupported);
        expect(
          receipt.items.every((i) => i.evidence.every((e) => !Object.hasOwn(e, "excerpt"))),
        ).toBe(true);
        expect(await decode(ScribeDecisionResult, await decide(command))).toEqual({
          receipt,
          replayed: true,
          insertions: [],
        });
        expect((await decide({ ...command, requestId: crypto.randomUUID() })).status).toBe(409);
        expect(
          (await decide({ ...command, decisions: [{ claimId: ok.id, action: "reject" }] })).status,
        ).toBe(409);
        expect(await exportUses(api, patient.id)).toEqual([]);
        const node = new Y.XmlElement("paragraph");
        node.setAttribute("scribeDecisionId", receipt.id);
        node.setAttribute("scribeClaimId", ok.id);
        const fragment = doc.getXmlFragment("default");
        fragment.insert(fragment.length, [...sectionHeader(ok.section), node]);
        const word = new Y.XmlText();
        node.insert(0, [word]);
        word.insert(0, insertions[0]!.text);
        await api.runtime.runPromise(room.applyUpdate(Y.encodeStateAsUpdate(doc)));
        expect((await list()).receipts).toEqual([receipt]);
        const echoHead = await autosave(api, visit, doc, reviewHead);
        expect(echoHead).not.toBe(reviewHead);
        const commit = await decode(
          YjsSnapshotCommit,
          await api.send(path + "/yjs/snapshot", "POST", {
            expectedUpdatedAt: visit.updatedAt,
            scribeReceiptIds: [receipt.id],
          }),
          201,
        );
        const recorded = await list();
        expect(recorded.receipts).toMatchObject([
          {
            id: receipt.id,
            status: "recorded",
            recordedRevision: { revisionId: commit.revisionId, recordedAt: commit.committedAt },
          },
        ]);
        const revision = (await api.clinicalFacts()).find(
          (f) => f.header.factId === commit.revisionId,
        );
        expect(recorded.receipts[0]?.recordedRevision?.sourceHead).toBe(revision?.contentHash);
        expect(revision?.header.previousStreamHash).toBe(receipt.noteSourceHead);
        expect(JSON.stringify(recorded)).not.toMatch(
          /sessionBinding|grantAt|clinicalStamp|draftBasis|claimOrigins|recordingRoom|recordedSnapshotDigest|Apresenta febre|Relata tosse/u,
        );
        const expectedUses = [
          Schema.decodeUnknownSync(ScribeDecisionReceipt)({
            ...recorded.receipts[0],
            items: receipt.items.filter((i) => i.action !== "reject"),
          }),
        ];
        expect(await exportUses(api, patient.id)).toEqual(expectedUses);
        expect(await exportUses(api, other.id)).toEqual([]);
        expect((await decode(ScribeDecisionResult, await decide(command))).insertions).toEqual([]);
        const snapshot = await api.runtime.runPromise(
          Effect.flatMap(VaultLifecycleService, (life) =>
            life.withVault((v) =>
              Effect.promise(() => publishSnapshot(v, api.directory, api.directory)),
            ),
          ),
        );
        const restored = await createNativeHttpFixture(undefined, {
          snapshot: snapshot.path,
          passphrase: nativeSyntheticPassphrase,
        });
        try {
          const reopened = new Y.Doc();
          const r = await restored.runtime.runPromise(
            Effect.gen(function* () {
              const collaboration = yield* EncounterCollaboration;
              const scope = yield* collaboration.check(actor, visit.id, true);
              return yield* collaboration.joinRoom(actor, scope, {
                clientId: reopened.clientID,
                deviceKind: "desktop",
                send: () => {},
              });
            }),
          );
          try {
            Y.applyUpdate(reopened, r.diff.payload);
            expect(readYjsNote(reopened)).toEqual(readYjsNote(doc));
          } finally {
            reopened.destroy();
            await restored.runtime.runPromise(r.disconnect());
          }
          expect(await reviewList(restored, path)).toEqual(recorded);
          expect(await exportUses(restored, patient.id)).toEqual(expectedUses);
        } finally {
          await restored.close();
        }
      } finally {
        await api.runtime.runPromise(room.disconnect());
      }
    } finally {
      doc.destroy();
      await api.close();
    }
  },
  30_000,
);

test("a template revision during inference or before decision invalidates the exact Scribe evidence", async () => {
  const entered = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>();
  const api = await createNativeHttpFixture({
    models: {
      models: {
        scribe: mock(() => {
          entered.resolve();
          return finish.promise;
        }),
      },
    },
  });
  try {
    const { patient, path, visit, propose, decide } = await encounter(api);
    const templates = "/api/library/templates";
    const output = Schema.Struct({ template: documentTemplateSchema });
    const { template } = await decode(
      output,
      await api.send(templates, "POST", {
        title: "Modelo inicial",
        contentJson: {
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "História" }] },
          ],
        },
      }),
      201,
    );
    const options = { templateId: template.id };
    const generation = propose(options);
    await Promise.race([
      entered.promise,
      generation.then((r) => {
        throw new Error("Expected pending synthetic inference: " + r.status);
      }),
    ]);
    const rename = async (title: string) =>
      decode(output, await api.send(templates + "/" + template.id, "PATCH", { title }));
    try {
      await rename("Modelo alterado");
      await rename("Modelo inicial");
    } finally {
      finish.resolve();
    }
    expect((await generation).status).toBe(409);
    expect(await reviewList(api, path)).toEqual({ receipts: [], generations: [] });
    const next = async () => {
      const draft = await decode(ScribeDraftProposal, await propose(options));
      const claim = draft.grounding?.claims.find((c) => c.status === "supported");
      if (!claim) throw new Error("Missing synthetic source");
      return {
        requestId: crypto.randomUUID(),
        proposalId: draft.proposalId,
        decisions: [{ claimId: claim.id, action: "accept" }],
      };
    };
    const stale = await next();
    await rename("Modelo atual");
    expect((await decide(stale)).status).toBe(409);
    const labStale = await next();
    expect(
      (
        await api.send("/api/patients/" + patient.id + "/labs", "POST", {
          requestId: crypto.randomUUID(),
          analyte: "creatinine",
          value: 1.3,
          unit: "mg/dL",
          measuredAt: "2026-01-02",
        })
      ).status,
    ).toBe(201);
    expect((await decide(labStale)).status).toBe(409);
    const refusal = await next();
    const update = (expectedUpdatedAt: string, aiPreference: string) =>
      api.send("/api/consultations/" + visit.id, "PATCH", { expectedUpdatedAt, aiPreference });
    const declined = await decode(
      consultationOutputSchema,
      await update(visit.updatedAt, "declined"),
    );
    expect((await propose(options)).status).toBe(409);
    expect((await decide(refusal)).status).toBe(409);
    await decode(
      consultationOutputSchema,
      await update(declined.consultation.updatedAt, "informed"),
    );
    expect((await decide(refusal)).status).toBe(409);
    expect((await reviewList(api, path)).receipts).toEqual([]);
    expect(await exportUses(api, patient.id)).toEqual([]);
    const cleared = await next();
    await api.runtime.runPromise(Effect.flatMap(EncounterAiService, (service) => service.clear));
    expect((await decide(cleared)).status).toBe(409);
  } finally {
    finish.resolve();
    await api.close();
  }
}, 30_000);

test("retagging existing unsaved clinical wording or rejecting a claim never records a Scribe use", async () => {
  const api = await createNativeHttpFixture({ models: { models: { scribe: mock() } } });
  const doc = new Y.Doc();
  try {
    const { path, patient, actor, visit, propose, decide } = await encounter(api);
    const room = await api.runtime.runPromise(
      Effect.gen(function* () {
        const c = yield* EncounterCollaboration,
          scope = yield* c.check(actor, visit.id, true);
        return yield* c.joinRoom(actor, scope, {
          clientId: doc.clientID,
          deviceKind: "desktop",
          send: () => {},
        });
      }),
    );
    try {
      Y.applyUpdate(doc, room.diff.payload);
      const node = new Y.XmlElement("paragraph"),
        existing = "Texto médico já redigido.";
      const f = doc.getXmlFragment("default");
      f.insert(f.length, [...sectionHeader("História"), node]);
      const t = new Y.XmlText();
      node.insert(0, [t]);
      t.insert(0, existing);
      const sync = () => api.runtime.runPromise(room.applyUpdate(Y.encodeStateAsUpdate(doc)));
      await sync();
      const make = async () => {
        const draft = await decode(ScribeDraftProposal, await propose());
        const claim = draft.grounding?.claims.find((c) => c.status === "supported");
        if (!claim) throw new Error("Missing supported synthetic claim");
        return { requestId: crypto.randomUUID(), proposalId: draft.proposalId, claimId: claim.id };
      };
      const { claimId: rejected, ...first } = await make();
      const { receipt: rejection } = await decode(
        ScribeDecisionResult,
        await decide({ ...first, decisions: [{ claimId: rejected, action: "reject" }] }),
      );
      expect(rejection.status).toBe("reviewed_only");
      const { claimId, ...second } = await make();
      const { receipt } = await decode(
        ScribeDecisionResult,
        await decide({ ...second, decisions: [{ claimId, action: "edit", text: existing }] }),
      );
      expect(receipt.status).toBe("draft_only");
      node.setAttribute("scribeDecisionId", receipt.id);
      node.setAttribute("scribeClaimId", claimId);
      await sync();
      await decode(
        YjsSnapshotCommit,
        await api.send(path + "/yjs/snapshot", "POST", {
          expectedUpdatedAt: visit.updatedAt,
          scribeReceiptIds: [receipt.id, rejection.id],
        }),
        201,
      );
      const result = await reviewList(api, path);
      expect(result.receipts.find((r) => r.id === receipt.id)).toEqual(receipt);
      expect(result.receipts.find((r) => r.id === rejection.id)).toEqual(rejection);
      expect(await exportUses(api, patient.id)).toEqual([]);
    } finally {
      await api.runtime.runPromise(room.disconnect());
    }
  } finally {
    doc.destroy();
    await api.close();
  }
}, 30_000);

test.each(["changed_review", "changed_source", "removed_claim", "other_session", "changed_manual"])(
  "a manual save survives %s after Scribe review without attributing stale use",
  async (kind) => {
    const api = await createNativeHttpFixture({ models: { models: { scribe: mock() } } }),
      doc = new Y.Doc();
    try {
      const { patient, visit, actor, path, propose, decide } = await encounter(api);
      const c = await api.runtime.runPromise(
        Effect.gen(function* () {
          const collaboration = yield* EncounterCollaboration,
            scope = yield* collaboration.check(actor, visit.id, true);
          return yield* collaboration.joinRoom(actor, scope, {
            clientId: doc.clientID,
            deviceKind: "desktop",
            send: () => {},
          });
        }),
      );
      try {
        Y.applyUpdate(doc, c.diff.payload);
        const live = doc.getXmlFragment("default");
        const originalIndex = live.length;
        const sync = () => api.runtime.runPromise(c.applyUpdate(Y.encodeStateAsUpdate(doc)));
        live.push(
          yjsChildren([
            { type: "paragraph", content: [{ type: "text", text: "Texto de origem." }] },
          ]),
        );
        await sync();
        const reviewHead = await autosave(api, visit, doc, null);
        const draft = await decode(ScribeDraftProposal, await propose());
        const supported = draft.grounding?.claims.find((x) => x.status === "supported");
        if (!supported) throw new Error("Expected a sourced synthetic claim");
        const input = {
          requestId: crypto.randomUUID(),
          proposalId: draft.proposalId,
          decisions: [{ claimId: supported.id, action: "accept" }],
        };
        const { receipt, insertions } = await decode(ScribeDecisionResult, await decide(input));
        const first = insertions[0];
        if (!first) throw new Error("Expected a reviewed insertion");
        live.push([
          ...sectionHeader(first.section),
          ...yjsChildren([
            {
              type: "paragraph",
              attrs: { scribeDecisionId: receipt.id, scribeClaimId: first.claimId },
              content: [{ type: "text", text: first.text }],
            },
          ]),
        ]);
        await sync();
        const echo = await autosave(api, visit, doc, reviewHead);
        let credentials: string | undefined;
        if (kind === "changed_review") {
          // A fresh clinical assertion is not an echo, even after reverting it to its original value.
          const changed = await autosave(api, visit, doc, echo, { pregnancy: "absent" });
          await autosave(api, visit, doc, changed);
        } else if (kind === "changed_source") {
          expect(
            (
              await api.send("/api/patients/" + patient.id + "/labs", "POST", {
                requestId: crypto.randomUUID(),
                analyte: "creatinine",
                value: 1.3,
                unit: "mg/dL",
                measuredAt: "2026-01-02",
              })
            ).status,
          ).toBe(201);
        } else if (kind === "other_session") {
          const second = await api.send(
            "/api/auth/sign-in/password",
            "POST",
            { email: api.admin.email, password: api.admin.password },
            "",
          );
          expect(second.status).toBe(200);
          credentials = second.headers
            .getSetCookie()
            .map((x) => x.split(";")[0])
            .join("; ");
        } else if (kind === "changed_manual") {
          live.delete(originalIndex, 1);
          await sync();
          await autosave(api, visit, doc, echo);
        } else {
          live.delete(live.length - 1, 1);
          await sync();
        }
        await decode(
          YjsSnapshotCommit,
          await api.send(
            path + "/yjs/snapshot",
            "POST",
            { expectedUpdatedAt: visit.updatedAt, scribeReceiptIds: [receipt.id] },
            credentials,
          ),
          201,
        );
        expect((await reviewList(api, path)).receipts).toEqual([receipt]);
        expect(await exportUses(api, patient.id)).toEqual([]);
        expect((await decode(ScribeDecisionResult, await decide(input))).insertions).toEqual([]);
      } finally {
        await api.runtime.runPromise(c.disconnect());
      }
    } finally {
      doc.destroy();
      await api.close();
    }
  },
  30_000,
);
