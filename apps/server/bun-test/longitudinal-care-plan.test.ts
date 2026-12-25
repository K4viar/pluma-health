import { publishSnapshot } from "@pluma/vault-store";
import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import {
  carePlanCommandSchema,
  patientCareGoalSchema,
  carePlanViewSchema,
} from "@pluma/contracts/clinical/care-plan";
import { returnReviewSchema } from "@pluma/contracts/clinical/return-review";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import {
  patientSafetyEntryOutputSchema,
  patientSafetyListOutputSchema,
} from "@pluma/contracts/patient-safety";
import { clinicalRevisionListOutputSchema } from "@pluma/contracts/revision";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const uuid = () => crypto.randomUUID();
const make = (state: typeof carePlanViewSchema.Type, changes: unknown[]) => ({
  requestId: uuid(),
  confirmed: true,
  expectedProfileHead: state.profileHead,
  expectedProfileUpdatedAt: state.profileUpdatedAt,
  changes,
});
const add = (kind: string, item: unknown) => ({
  kind,
  item,
  operation: "create",
  reason: "Confirmado pelo profissional",
});
const readView = async (r: Response) => {
  expect(r.status).toBe(200);
  return Schema.decodeUnknownSync(carePlanViewSchema)(await r.json());
};
test("historical care goals remain byte-faithful while new writes require valid dates and non-blank titles", () => {
  const id = uuid(),
    goal = {
      id,
      title: "  ",
      status: "active" as const,
      targetDate: "2022-02-30",
      notes: "historical  ",
    };
  expect(Schema.decodeUnknownSync(patientCareGoalSchema)(goal)).toEqual(goal);
  const course = {
    source: { kind: "manual", basis: "not_specified" },
    purpose: "",
    plan: "",
    effectiveStartDate: null,
    effectiveEndDate: null,
  };
  const input = {
    expectedProfileHead: null,
    expectedProfileUpdatedAt: "2026-01-01T00:00:00.000Z",
    confirmed: true,
    requestId: uuid(),
    changes: [add("goal", { ...goal, course })],
  };
  expect(Schema.decodeUnknownResult(carePlanCommandSchema)(input)._tag).toBe("Failure");
  expect(
    Schema.decodeUnknownResult(carePlanCommandSchema)({
      ...input,
      changes: [add("goal", { ...goal, targetDate: null, course })],
    })._tag,
  ).toBe("Failure");
});
test("manual longitudinal care uses exact revisions; return reads never copy, close or infer outcomes", async () => {
  const api = await createNativeHttpFixture();
  try {
    const { id } = await api.patient(),
      other = await api.patient("52998224725");
    const path = "/api/patients/" + id,
      planPath = path + "/care-plan";
    const visit = async (patientId: string) =>
      Schema.decodeUnknownSync(consultationOutputSchema)(
        await (await api.send("/api/consultations/start", "POST", { patientId })).json(),
      ).consultation;
    const first = await visit(id),
      createDate = "2022-04-20";
    const base = Schema.decodeUnknownSync(carePlanViewSchema)(
      await (await api.send(planPath)).json(),
    );
    const course = {
      effectiveStartDate: createDate,
      effectiveEndDate: null,
      purpose: "Finalidade fictícia",
      plan: "Plano fictício",
      source: { kind: "manual", basis: "patient_report" },
    };
    const goal = {
      id: uuid(),
      title: "Meta fictícia",
      status: "active",
      course,
      targetDate: null,
      notes: "",
    };
    const problem = Schema.decodeUnknownSync(patientSafetyEntryOutputSchema)(
      await (
        await api.send("/api/patient-safety", "POST", {
          patientId: id,
          category: "problem",
          label: "Problema sintético",
          requestId: uuid(),
        })
      ).json(),
    ).entry;
    const intervention = {
      ...goal,
      id: uuid(),
      title: "Intervenção fictícia",
      status: "planned",
      goalId: goal.id,
      problemId: problem.id,
    };
    const command = make(base, [add("goal", goal), add("intervention", intervention)]);
    const post = (cmd: unknown) => api.send(planPath, "POST", cmd);
    const one = await readView(await post(command));
    expect(one.goals[0]?.course?.confirmedBy).toBe(first.createdByUserId);
    expect(one.interventions[0]?.goalId).toBe(goal.id);
    expect(
      (
        await api.send("/api/patient-safety/" + problem.id, "PATCH", {
          requestId: uuid(),
          expectedUpdatedAt: problem.updatedAt,
          category: "medication",
        })
      ).status,
    ).toBe(409);

    expect(await readView(await post(command))).toEqual(one);
    expect((await post({ ...command, requestId: uuid() })).status).toBe(409);
    expect(
      (await post({ ...command, changes: [add("goal", { ...goal, title: "Outro" })] })).status,
    ).toBe(409);
    expect(
      (
        await api.send(path + "/extended", "PUT", {
          expectedUpdatedAt: one.profileUpdatedAt,
          careGoals: [],
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await post(
          make(one, [
            add("goal", { ...goal, id: uuid() }),
            add("intervention", { ...intervention, id: uuid(), goalId: uuid() }),
          ]),
        )
      ).status,
    ).toBe(409);
    expect(await readView(await api.send(planPath))).toEqual(one);
    const invalidDates = make(one, [
      add("goal", { ...goal, id: uuid(), course: { ...course, effectiveEndDate: "2000-01-01" } }),
    ]);
    expect((await post(invalidDates)).status).toBe(400);
    expect(
      (await post(make(one, [add("goal", { ...goal, id: uuid(), targetDate: "2026-02-30" })])))
        .status,
    ).toBe(400);
    expect((await post({ ...command, confirmed: false })).status).toBe(400);
    const revised = Schema.decodeUnknownSync(consultationOutputSchema)(
      await (
        await api.send("/api/consultations/" + first.id, "PATCH", {
          expectedUpdatedAt: first.updatedAt,
          plan: "Plano anterior sintético",
          assessment: "Avaliação fictícia",
          reasonForEncounter: "Retorno fictício",
        })
      ).json(),
    ).consultation;
    expect(
      (
        await api.send("/api/consultations/" + first.id + "/complete", "POST", {
          expectedUpdatedAt: revised.updatedAt,
        })
      ).status,
    ).toBe(200);
    const next = await visit(id),
      otherVisit = await visit(other.id);
    const readReturn = async () =>
      Schema.decodeUnknownSync(returnReviewSchema)(
        await (await api.send(path + "/return-review?consultationId=" + next.id)).json(),
      );
    const initial = await readReturn();
    expect(initial.previous?.plan).toBe("Plano anterior sintético");
    expect(initial.changes).toEqual([]);
    expect((await api.send(path + "/return-review?consultationId=" + otherVisit.id)).status).toBe(
      409,
    );
    expect(
      (
        await post(
          make(one, [
            add("goal", {
              ...goal,
              id: uuid(),
              course: {
                ...course,
                source: {
                  kind: "encounter",
                  consultationId: otherVisit.id,
                  sourceHead: initial.consultationSourceHead,
                },
              },
            }),
          ]),
        )
      ).status,
    ).toBe(409);
    const second = await readView(
      await post(
        make(one, [
          {
            kind: "intervention",
            operation: "update",
            reason: "Execução confirmada",
            item: {
              ...intervention,
              status: "completed",
              course: { ...course, effectiveEndDate: "2024-05-10" },
            },
          },
        ]),
      ),
    );
    expect(second.goals[0]?.status).toBe("active");
    const sr = await api.send("/api/patient-safety", "POST", {
      patientId: id,
      category: "medication",
      label: "Medicamento fictício",
      course,
      requestId: uuid(),
    });
    expect(sr.status).toBe(201);
    const safety = Schema.decodeUnknownSync(patientSafetyListOutputSchema)(
      await (await api.send(path + "/safety")).json(),
    ).entries.find((row) => row.category === "medication")!;
    expect(safety.sourceHead).toBeTruthy();
    const stopped = {
      requestId: uuid(),
      status: "resolved",
      statusChangeReason: "Uso encerrado conforme relato",
      expectedSourceHead: safety.sourceHead,
      expectedUpdatedAt: safety.updatedAt,
      course: { ...course, effectiveEndDate: "2024-05-10" },
    };
    expect(
      (
        await api.send("/api/patient-safety/" + safety.id, "PATCH", {
          ...stopped,
          expectedSourceHead: initial.consultationSourceHead,
        })
      ).status,
    ).toBe(409);
    expect((await api.send("/api/patient-safety/" + safety.id, "PATCH", stopped)).status).toBe(200);
    const result = await readReturn();
    expect(
      result.changes.filter((c) => c.kind === "medication").map((c) => c.after?.status),
    ).toEqual(["active", "resolved"]);
    expect(result.changes.find((c) => c.kind === "intervention")?.before?.status).toBe("planned");
    expect(result.changes.some((c) => c.kind === "goal")).toBe(false);
    expect(await readReturn()).toEqual(result);
    expect(
      (
        await api.send(path + "/extended", "PUT", {
          expectedUpdatedAt: second.profileUpdatedAt,
          cns: "PRIVATE-SYNTHETIC-CNS",
        })
      ).status,
    ).toBe(200);
    expect((await readReturn()).changes).toEqual(result.changes);
    const history = await api.send("/api/revisions?entityType=patientCarePlan&entityId=" + id);
    expect(history.status).toBe(200);
    const revisions = Schema.decodeUnknownSync(clinicalRevisionListOutputSchema)(
      await history.json(),
    ).revisions;
    expect(revisions.length).toBe(2);
    expect(JSON.stringify(revisions)).not.toContain("PRIVATE-SYNTHETIC-CNS");
    expect(await readView(await post(command))).toEqual(one);
    const profileNow = await readView(await api.send(planPath));
    const renamed = await readView(
      await post(
        make(profileNow, [
          {
            operation: "update",
            kind: "goal",
            reason: "Título esclarecido",
            item: { ...goal, title: "Meta com nome revisado" },
          },
        ]),
      ),
    );
    const afterRename = await readReturn();
    expect(afterRename.changes.filter((c) => c.kind === "intervention")).toEqual(
      result.changes.filter((c) => c.kind === "intervention"),
    );
    expect(afterRename.changes.filter((c) => c.kind === "goal")).toHaveLength(1);
    const directory = mkdtempSync(join(api.directory, "synthetic-restore-"));
    const snapshot = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (s) =>
        s.withVault((vault) => Effect.promise(() => publishSnapshot(vault, directory, directory))),
      ),
    );
    const restored = await createNativeHttpFixture(undefined, {
      snapshot: snapshot.path,
      passphrase: nativeSyntheticPassphrase,
    });
    try {
      const check = await readView(await restored.send(planPath));
      expect(check.interventions).toEqual(second.interventions);
      expect(check.goals).toEqual(renamed.goals);
      const returned = Schema.decodeUnknownSync(returnReviewSchema)(
        await (await restored.send(path + "/return-review?consultationId=" + next.id)).json(),
      );
      expect(returned.changes).toEqual(afterRename.changes);
    } finally {
      await restored.close();
    }
  } finally {
    await api.close();
  }
}, 30_000);
