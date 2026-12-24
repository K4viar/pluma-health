import { describe, expect, test } from "bun:test";
import {
  canApplyObservedMedicationEdit,
  legacyMedicationDraftLineage,
  applyMedicationReference,
  editMedicationRows,
  emptyMedication,
  invalidateMedicationSelection,
  prescriptionMedications,
  referenceTicket,
  restoreMedicationRows,
  selectMedication,
  withMedicationId,
} from "../src/rx-editor";

const filled = {
  medicationName: "Medicamento A",
  dosage: "Dose A",
  route: "Via A",
  frequency: "Frequência A",
  duration: "Duração A",
  quantity: "Quantidade A",
  instructions: "Linha 1\nLinha 2",
};
const reference = (name: string) => ({ name, presentationId: "ref-a", catalogVersion: "v1" });
const rows = () => [
  withMedicationId(filled, "A"),
  withMedicationId({ ...filled, medicationName: "Outro B" }, "B"),
  withMedicationId(filled, "C"),
];

describe("stable medication editor", () => {
  test("same-name rows remain distinct and updates cannot land on the last row", () => {
    const before = rows();
    const focus = selectMedication({ rowId: null, generation: 0 }, "A");
    const ticket = referenceTicket("scope", focus, before)!;
    const after = applyMedicationReference(
      before,
      "scope",
      focus,
      ticket,
      reference("Nome selecionado"),
    );
    expect(after[0]).toEqual({
      ...before[0]!,
      medicationName: "Nome selecionado",
      catalogSelection: { presentationId: "ref-a", catalogVersion: "v1" },
    });
    expect(after[1]).toBe(before[1]);
    expect(after[2]).toBe(before[2]);
    expect(prescriptionMedications(before)).toEqual([
      filled,
      { ...filled, medicationName: "Outro B" },
      filled,
    ]);
  });
  test("old responses after focus, ABA, term changes, access epoch and removal are not actionable", () => {
    const before = rows();
    const initial = selectMedication({ rowId: null, generation: 0 }, "A");
    const old = referenceTicket("epoch-1", initial, before)!;
    const b = selectMedication(initial, "B");
    const aba = selectMedication(b, "A");
    expect(applyMedicationReference(before, "epoch-1", b, old, reference("stale"))).toBe(before);
    expect(applyMedicationReference(before, "epoch-1", aba, old, reference("stale"))).toBe(before);
    expect(applyMedicationReference(before, "epoch-2", initial, old, reference("stale"))).toBe(
      before,
    );
    expect(
      applyMedicationReference(
        before,
        "epoch-1",
        invalidateMedicationSelection(initial),
        old,
        reference("stale"),
      ),
    ).toBe(before);
    const changed = editMedicationRows(before, {
      kind: "patch",
      id: "A",
      patch: { medicationName: "New" },
    });
    expect(applyMedicationReference(changed, "epoch-1", initial, old, reference("stale"))).toBe(
      changed,
    );
    const removed = editMedicationRows(before, { kind: "remove", id: "A" });
    expect(applyMedicationReference(removed, "epoch-1", initial, old, reference("stale"))).toBe(
      removed,
    );
    expect(editMedicationRows(removed, { kind: "patch", id: "A", patch: { dosage: "late" } })).toBe(
      removed,
    );
    const c = selectMedication(initial, "C");
    const cTicket = referenceTicket("epoch-1", c, before)!;
    const result = applyMedicationReference(
      removed,
      "epoch-1",
      c,
      cTicket,
      reference("C selecionado"),
    );
    expect(result.map((row) => row.medicationName)).toEqual(["Outro B", "C selecionado"]);
  });
  test("legacy IDs preserve exact content and avoid collisions, including duplicate persisted IDs", () => {
    const raw = [
      filled,
      withMedicationId(filled, "req:medication:0"),
      withMedicationId(filled, "req:medication:0"),
    ];
    const restored = restoreMedicationRows(raw, "req")!;
    expect(new Set(restored.map((r) => r.draftId)).size).toBe(3);
    expect(prescriptionMedications(restored)).toEqual([filled, filled, filled]);
    expect(restoreMedicationRows(raw, "req")).toEqual(restored);
    expect(restoreMedicationRows(restored, "req")).toEqual(restored);
    expect(restoreMedicationRows([], "req")).toBeNull();
    expect(restoreMedicationRows([{ medicationName: "Incomplete" }], "req")).toBeNull();
  });
  test("protocol insertion only replaces a fully blank row, never a partially edited or removed row", () => {
    const option = withMedicationId(filled, "new");
    const one = [withMedicationId({ ...emptyMedication, quantity: "1" }, "blank")];
    const appended = editMedicationRows(one, {
      kind: "apply-protocol",
      targetId: "blank",
      row: option,
    });
    expect(appended).toEqual([...one, option]);
    const blank = [withMedicationId(emptyMedication, "blank")];
    const replaced = editMedicationRows(blank, {
      kind: "apply-protocol",
      targetId: "blank",
      row: option,
    });
    expect(replaced).toEqual([withMedicationId(filled, "blank")]);
    expect(
      editMedicationRows(one, { kind: "apply-protocol", targetId: "removed", row: option }),
    ).toBe(one);
    expect(editMedicationRows(one, { kind: "remove", id: "blank" })).toBe(one);
  });
  test("catalog metadata persists while entering route, clears only on manual identity change or deliberate removal", () => {
    const before = rows();
    const focus = selectMedication({ rowId: null, generation: 0 }, "A");
    const ticket = referenceTicket("scope", focus, before)!;
    const chosen = applyMedicationReference(
      before,
      "scope",
      focus,
      ticket,
      reference("Apresentação A"),
    );
    expect(chosen[0]?.catalogSelection).toEqual({ presentationId: "ref-a", catalogVersion: "v1" });
    const route = editMedicationRows(chosen, { kind: "patch", id: "A", patch: { route: "VO" } });
    expect(route[0]?.catalogSelection).toEqual(chosen[0]?.catalogSelection);
    expect(restoreMedicationRows(route, "req")).toEqual(route);
    expect(prescriptionMedications(route)[0]?.catalogSelection).toEqual(route[0]?.catalogSelection);
    expect(
      editMedicationRows(route, { kind: "patch", id: "A", patch: { medicationName: "Outro" } })[0]
        ?.catalogSelection,
    ).toBeUndefined();
    expect(
      editMedicationRows(route, { kind: "clear-catalog", id: "A" })[0]?.catalogSelection,
    ).toBeUndefined();
  });
  test("legacy fallback IDs are scoped to exact observed payload and cannot target reordered rows", () => {
    const base = { requestId: "legacy", patientId: "p", consultationId: "c" };
    const original = {
      form: {
        ...base,
        medications: [
          { ...filled, dosage: "Dose one" },
          { ...filled, dosage: "Dose two" },
        ],
      },
    };
    const reordered = { form: { ...base, medications: original.form.medications.toReversed() } };
    expect(canApplyObservedMedicationEdit(original, original)).toBe(true);
    expect(canApplyObservedMedicationEdit(original, reordered)).toBe(false);
    const oldRows = restoreMedicationRows(original.form.medications, base.requestId)!;
    const newRows = restoreMedicationRows(reordered.form.medications, base.requestId)!;
    const oldScope = legacyMedicationDraftLineage(original)!;
    const newScope = legacyMedicationDraftLineage(reordered)!;
    expect(oldScope).not.toBe(newScope);
    const focus = selectMedication({ rowId: null, generation: 0 }, oldRows[0]!.draftId);
    const delayed = referenceTicket(oldScope, focus, oldRows)!;
    expect(applyMedicationReference(newRows, newScope, focus, delayed, reference("stale"))).toBe(
      newRows,
    );
    const durable = { form: { ...base, medications: oldRows } };
    const stableReordered = { form: { ...base, medications: oldRows.toReversed() } };
    expect(legacyMedicationDraftLineage(durable)).toBeNull();
    expect(canApplyObservedMedicationEdit(durable, stableReordered)).toBe(true);
    expect(canApplyObservedMedicationEdit(original, durable)).toBe(false);
    const duplicates = {
      form: {
        ...base,
        medications: [
          withMedicationId(filled, "dup"),
          withMedicationId({ ...filled, dosage: "other" }, "dup"),
        ],
      },
    };
    expect(legacyMedicationDraftLineage(duplicates)).not.toBeNull();
    expect(
      canApplyObservedMedicationEdit(duplicates, {
        form: { ...base, medications: duplicates.form.medications.toReversed() },
      }),
    ).toBe(false);
  });
});
