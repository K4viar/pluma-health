import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { prepareClinicalRecord } from "@pluma/clinical-facts/record";
import { assistantThreadSchema, type AssistantMessage } from "@pluma/contracts/ai/assistant";
import { validateDeltaGraph, validateNativeGraph } from "@pluma/projections/integrity";
import { getClinicalRecord } from "@pluma/projections/record";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { assistantHistoryMessages } from "@pluma/projections/assistant-history";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import {
  applyDelta,
  exportDelta,
  factBlob,
  inspectDelta,
  publishSnapshot,
  type Vault,
} from "@pluma/vault-store";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const decodeThread = Schema.decodeUnknownSync(assistantThreadSchema, { onExcessProperty: "error" });
type Fixture = Awaited<ReturnType<typeof createNativeHttpFixture>>;
function inVault<T>(api: Fixture, fn: (vault: Vault) => T | Promise<T>) {
  return api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (s) =>
      s.withVault((v) => Effect.promise(async () => fn(v))),
    ),
  );
}

test("large assistant turns append once, preserving legacy text, the last-12 prompt, encrypted snapshot and signed delta", async () => {
  let calls = 0;
  let failResponse = false;
  let lastPrompt = "";
  let duringModel: (() => Promise<void>) | undefined;
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      calls++;
      lastPrompt = JSON.stringify(prompt);
      await duringModel?.();
      return {
        content: [{ type: "text", text: failResponse ? "" : "RÉPLICA-SINTÉTICA-" + calls }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 10, text: 10, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  const api = await createNativeHttpFixture({ models: { models: { scribe: model } } });
  const peers: Fixture[] = [];
  try {
    const thread = decodeThread(
      await (
        await api.send("/api/assistant/threads", "POST", { title: "Teste de segmentos" })
      ).json(),
    );
    const path = "/api/assistant/threads/" + thread.id;
    const legacy: AssistantMessage[] = ["user", "assistant"].map((role, i) => ({
      role: i ? "assistant" : "user",
      id: crypto.randomUUID(),
      content: "SINTÉTICO-LEGADO-" + role,
      effort: "low",
      quickAction: "general",
      attachments: [],
      citations: [],
      createdAt: thread.createdAt,
    }));
    // Build a genuine old record: the only source is a signed v1 fact with an inline transcript.
    await inVault(api, (v) => {
      const previous = getClinicalRecord(v, "assistantThread", thread.id)!;
      v.append(
        prepareClinicalRecord(previous.actor, {
          previous,
          kind: "assistantThread",
          entityId: thread.id,
          entity: { ...thread, messages: legacy },
          requestId: crypto.randomUUID(),
          intent: null,
          reason: "Conversa antiga sintética",
        }),
        nativeVaultReducer,
      );
    });
    expect(decodeThread(await (await api.send(path)).json()).messages).toEqual(legacy);
    const expected = [...legacy];
    let snapshot: Awaited<ReturnType<typeof publishSnapshot>> | undefined;
    for (let i = 1; i <= 7; i++) {
      const content = "TURNO-SINTÉTICO-" + i;
      const attachments = Array.from({ length: 5 }, (_, j) => ({
        id: crypto.randomUUID(),
        name: j + ".txt",
        mimeType: "text/plain",
        excerpt: (i + "/" + j + ":").padEnd(40000, "ã"),
      }));
      // Each request depends on its predecessor; parallel generation is deliberately disallowed.
      // eslint-disable-next-line no-await-in-loop -- Exercise sequential committed turns.
      const response = await api.send(path + "/messages", "POST", { content, attachments });
      expect(response.status).toBe(201);
      // eslint-disable-next-line no-await-in-loop -- Verify exact per-turn HTTP content and order.
      const result = decodeThread(await response.json());
      expect(result.messages.slice(0, -2)).toEqual(expected);
      expect(result.messages.at(-2)).toMatchObject({ content, attachments, role: "user" });
      expect(result.messages.at(-1)?.content).toBe("RÉPLICA-SINTÉTICA-" + i);
      expected.push(...result.messages.slice(-2));
      if (i === 1) {
        // eslint-disable-next-line no-await-in-loop -- This verified bootstrap intentionally precedes later turns.
        snapshot = await inVault(api, (v) => publishSnapshot(v, api.directory, api.directory));
      }
    }
    expect(calls).toBe(7);
    expect(lastPrompt).not.toContain("SINTÉTICO-LEGADO");
    for (let i = 1; i <= 7; i++) expect(lastPrompt).toContain("TURNO-SINTÉTICO-" + i);
    // A failed generation never publishes a half-turn.
    failResponse = true;
    expect((await api.send(path + "/messages", "POST", { content: "resposta vazia" })).ok).toBe(
      false,
    );
    expect(decodeThread(await (await api.send(path)).json()).messages).toEqual(expected);
    failResponse = false;
    duringModel = async () => {
      expect((await api.send(path, "PATCH", { title: "Alterado durante a geração" })).status).toBe(
        200,
      );
    };
    expect(
      (await api.send(path + "/messages", "POST", { content: "Contexto desatualizado" })).status,
    ).toBe(409);
    duringModel = undefined;
    const renamed = await api.send(path, "PATCH", { title: "Título posterior" });
    expect(decodeThread(await renamed.json()).messages).toEqual(expected);
    expect((await api.send(path, "DELETE")).status).toBe(200);
    expect((await api.send(path)).status).toBe(404);
    const restored = await api.send(path + "/restore", "POST");
    expect(decodeThread(await restored.json()).messages).toEqual(expected);
    const items = Schema.decodeUnknownSync(Schema.Array(assistantThreadSchema), {
      onExcessProperty: "error",
    })(await (await api.send("/api/assistant/threads")).json());
    expect(items[0]?.messages).toEqual([]);
    const delta = await inVault(api, (v) => {
      const rec = getClinicalRecord(v, "assistantThread", thread.id)!;
      expect(rec.entity.messages).toEqual([]);
      expect(rec.entity.history?.count).toBe(16);
      const facts = v.readStream(rec.streamId);
      const appends = facts.filter((f) => f.content.type === "AssistantThreadTurnAppended.v1");
      expect(appends).toHaveLength(7);
      expect(
        appends
          .map((f) => Buffer.byteLength(JSON.stringify(f.content.payload)))
          .every((n) => n < 2048),
      ).toBe(true);
      expect(new Set(appends.map(factBlob)).size).toBe(7);
      expect(facts.slice(-3).map(factBlob)).toEqual(Array(3).fill(rec.entity.history!.blobId));
      expect(appends.every((f) => v.blobInfo(factBlob(f)!).scopeId === rec.scopeId)).toBe(true);
      expect(() =>
        assistantHistoryMessages(v, rec.scopeId, { ...rec.entity, ownerUserId: "other" }),
      ).toThrow();
      expect(() => assistantHistoryMessages(v, crypto.randomUUID(), rec.entity)).toThrow();
      expect(() =>
        assistantHistoryMessages(v, rec.scopeId, { ...rec.entity, patientId: crypto.randomUUID() }),
      ).toThrow();
      expect(() =>
        assistantHistoryMessages(v, rec.scopeId, {
          ...rec.entity,
          consultationId: crypto.randomUUID(),
        }),
      ).toThrow();
      expect(() =>
        assistantHistoryMessages(v, rec.scopeId, { ...rec.entity, id: crypto.randomUUID() }),
      ).toThrow();
      expect(() =>
        assistantHistoryMessages(v, rec.scopeId, {
          ...rec.entity,
          history: { ...rec.entity.history!, blobId: crypto.randomUUID() },
        }),
      ).toThrow();
      // A rejected metadata update rolls its already-written blob back in the same transaction.
      const orphan = crypto.randomUUID();
      expect(() =>
        v.transaction(() => {
          v.writeBlob(rec.scopeId, orphan, [Buffer.from("TESTE-DE-ROLLBACK")]);
          v.append(
            prepareClinicalRecord(rec.actor, {
              previous: rec,
              kind: "assistantThread",
              entityId: thread.id,
              entity: { ...rec.entity, history: { ...rec.entity.history!, blobId: orphan } },
              type: "AssistantThreadUpdated.v1",
              requestId: crypto.randomUUID(),
              intent: null,
              reason: "Atualização sintética incompatível",
            }),
            nativeVaultReducer,
          );
        }),
      ).toThrow();
      expect(() => v.blobInfo(orphan)).toThrow();
      expect(getClinicalRecord(v, "assistantThread", thread.id)?.revision.head).toBe(
        rec.revision.head,
      );
      validateNativeGraph(v);
      return exportDelta(v, { directory: api.directory });
    });
    const peer = await createNativeHttpFixture(undefined, {
      snapshot: snapshot!.path,
      passphrase: nativeSyntheticPassphrase,
    });
    peers.push(peer);
    expect(decodeThread(await (await peer.send(path)).json()).messages).toEqual(
      expected.slice(0, 4),
    );
    await inVault(peer, async (vault) => {
      const reducers = { projection: nativeVaultReducer, validate: validateDeltaGraph };
      const review = inspectDelta(vault, delta.path, reducers);
      await applyDelta(vault, delta.path, reducers, {
        ...review,
        confirmation: "APLICAR",
        safetyDirectory: peer.directory,
      });
      validateNativeGraph(vault);
    });
    expect(decodeThread(await (await peer.send(path)).json()).messages).toEqual(expected);
  } finally {
    await Promise.all(peers.map((peer) => peer.close()));
    await api.close();
  }
}, 60000);

test("a migration with a different same-length legacy prefix is refused on restore and divergent delta preflight", async () => {
  const api = await createNativeHttpFixture({ freshVault: true });
  let peer: Fixture | undefined;
  try {
    const thread = decodeThread(
      await (await api.send("/api/assistant/threads", "POST", { title: "Legado" })).json(),
    );
    const path = "/api/assistant/threads/" + thread.id;
    const message = (role: "user" | "assistant", content: string): AssistantMessage => ({
      id: crypto.randomUUID(),
      role,
      content,
      effort: "low",
      quickAction: "general",
      attachments: [],
      citations: [],
      createdAt: thread.createdAt,
    });
    const old: AssistantMessage[] = [message("user", "synthetic"), message("assistant", "legacy")];
    old[0]!.attachments = [
      { id: crypto.randomUUID(), name: "a.txt", mimeType: "text/plain", excerpt: "old" },
    ];
    const baseline = await inVault(api, (v) => {
      const previous = getClinicalRecord(v, "assistantThread", thread.id)!;
      v.append(
        prepareClinicalRecord(previous.actor, {
          previous,
          kind: "assistantThread",
          entityId: thread.id,
          entity: { ...thread, messages: old },
          requestId: crypto.randomUUID(),
          intent: null,
          reason: "Histórico sintético",
        }),
        nativeVaultReducer,
      );
      return publishSnapshot(v, api.directory, api.directory);
    });
    peer = await createNativeHttpFixture(undefined, {
      snapshot: baseline.path,
      passphrase: nativeSyntheticPassphrase,
    });
    expect((await peer.send(path, "PATCH", { title: "Alternativa local" })).status).toBe(200);
    const { snapshot, file } = await inVault(api, async (v) => {
      const previous = getClinicalRecord(v, "assistantThread", thread.id)!;
      // Accidental historical attachment replacement in an otherwise well-formed, authentic turn.
      // Simulate a writer bug below the service to exercise restore and import validation.
      const migrated = structuredClone(old);
      migrated[0]!.attachments[0]!.excerpt = "new";
      const blobId = crypto.randomUUID();
      v.transaction(() => {
        v.writeBlob(previous.scopeId, blobId, [
          Buffer.from(
            JSON.stringify({
              version: 1,
              threadId: thread.id,
              ownerUserId: thread.ownerUserId,
              patientId: null,
              consultationId: null,
              previous: null,
              messages: [...migrated, message("user", "next"), message("assistant", "reply")],
            }),
          ),
        ]);
        v.append(
          prepareClinicalRecord(previous.actor, {
            previous,
            kind: "assistantThread",
            entityId: thread.id,
            entity: {
              ...thread,
              messages: [],
              history: { blobId, previousBlobId: null, count: 4 },
            },
            type: "AssistantThreadTurnAppended.v1",
            requestId: crypto.randomUUID(),
            intent: null,
            reason: "Importação sintética",
          }),
          nativeVaultReducer,
        );
      });
      expect(() => validateNativeGraph(v)).toThrow("Histórico da conversa inválido");
      return {
        snapshot: await publishSnapshot(v, api.directory, api.directory),
        file: exportDelta(v, { directory: api.directory }),
      };
    });
    await expect(
      createNativeHttpFixture(undefined, {
        snapshot: snapshot.path,
        passphrase: nativeSyntheticPassphrase,
      }),
    ).rejects.toThrow();
    await inVault(peer, (v) => {
      expect(() =>
        inspectDelta(v, file.path, {
          projection: nativeVaultReducer,
          validate: validateDeltaGraph,
        }),
      ).toThrow();
      expect(getClinicalRecord(v, "assistantThread", thread.id)?.entity.title).toBe(
        "Alternativa local",
      );
    });
    expect(decodeThread(await (await peer.send(path)).json()).messages).toEqual(old);
  } finally {
    await peer?.close();
    await api.close();
  }
}, 30000);
