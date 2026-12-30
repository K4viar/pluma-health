import type { PrescriptionMedication } from "@pluma/contracts/prescription";
import { Schema } from "effect";
import { stableJsonStringify } from "@pluma/shared/json";
import {
  catalogSelectionSchema,
  type CatalogSelection,
} from "@pluma/contracts/rx/prescription-safety";

export const medicationDraftFields = Schema.Struct({
  medicationName: Schema.String,
  dosage: Schema.String,
  route: Schema.String,
  frequency: Schema.String,
  duration: Schema.String,
  quantity: Schema.String,
  instructions: Schema.String,
  draftId: Schema.optional(Schema.String),
  catalogSelection: Schema.optionalKey(catalogSelectionSchema),
});

const draftRowsSchema = Schema.Array(medicationDraftFields).check(Schema.isMinLength(1));

export type DraftMedication = PrescriptionMedication & { draftId: string };

export const emptyMedication: PrescriptionMedication = {
  medicationName: "",
  dosage: "",
  route: "",
  frequency: "",
  duration: "",
  quantity: "",
  instructions: "",
};

export function withMedicationId(
  medication: PrescriptionMedication,
  draftId: string,
): DraftMedication {
  return { ...medication, draftId };
}

export function restoreMedicationRows(value: unknown, requestId: string): DraftMedication[] | null {
  const decoded = Schema.decodeUnknownOption(draftRowsSchema)(value);
  if (decoded._tag === "None") return null;
  const reserved = new Set(decoded.value.map(({ draftId }) => draftId).filter(Boolean));
  const used = new Set<string>();
  return decoded.value.map((row, index) => {
    let id = row.draftId;
    if (!id?.trim() || used.has(id)) {
      id = `${requestId}:medication:${index}`;
      while (used.has(id) || reserved.has(id)) id += ":legacy";
    }
    used.add(id);
    return withMedicationId(row, id);
  });
}

export function prescriptionMedications(
  rows: readonly DraftMedication[],
): PrescriptionMedication[] {
  return rows.map(({ draftId: _draftId, ...medication }) => medication);
}

export type MedicationEdit =
  | { kind: "patch"; id: string; patch: Partial<PrescriptionMedication> }
  | { kind: "remove"; id: string }
  | { kind: "clear-catalog"; id: string }
  | { kind: "append"; row: DraftMedication }
  | { kind: "apply-protocol"; targetId: string | null; row: DraftMedication };

function patchMedication(
  row: DraftMedication,
  patch: Partial<PrescriptionMedication>,
): DraftMedication {
  if (
    !patch.catalogSelection &&
    patch.medicationName !== undefined &&
    patch.medicationName !== row.medicationName
  ) {
    const { catalogSelection: _catalogSelection, ...manual } = row;
    return { ...manual, ...patch };
  }
  return { ...row, ...patch };
}

export function editMedicationRows(
  rows: DraftMedication[],
  edit: MedicationEdit,
): DraftMedication[] {
  switch (edit.kind) {
    case "patch":
      return rows.some(({ draftId }) => draftId === edit.id)
        ? rows.map((row) => (row.draftId === edit.id ? patchMedication(row, edit.patch) : row))
        : rows;
    case "clear-catalog":
      return rows.map((row) => {
        if (row.draftId !== edit.id || !row.catalogSelection) return row;
        const { catalogSelection: _catalogSelection, ...manual } = row;
        return manual;
      });
    case "remove":
      return rows.length > 1 && rows.some(({ draftId }) => draftId === edit.id)
        ? rows.filter(({ draftId }) => draftId !== edit.id)
        : rows;
    case "append":
      return rows.some(({ draftId }) => draftId === edit.row.draftId) ? rows : [...rows, edit.row];
    case "apply-protocol": {
      const target =
        edit.targetId === null && rows.length === 1
          ? rows[0]
          : rows.find(({ draftId }) => draftId === edit.targetId);
      if (edit.targetId !== null && !target) return rows;
      if (
        target &&
        [
          target.medicationName,
          target.dosage,
          target.route,
          target.frequency,
          target.duration,
          target.quantity,
          target.instructions,
        ].every((value) => !value.trim())
      ) {
        return rows.map((row) =>
          row.draftId === target.draftId ? { ...edit.row, draftId: target.draftId } : row,
        );
      }
      return editMedicationRows(rows, { kind: "append", row: edit.row });
    }
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

export type MedicationSelection = { readonly rowId: string | null; readonly generation: number };

export function selectMedication(
  selection: MedicationSelection,
  rowId: string | null,
): MedicationSelection {
  return selection.rowId === rowId ? selection : { rowId, generation: selection.generation + 1 };
}

export function invalidateMedicationSelection(selection: MedicationSelection): MedicationSelection {
  return { ...selection, generation: selection.generation + 1 };
}

export type ReferenceTicket = {
  readonly scope: string;
  readonly rowId: string;
  readonly generation: number;
  readonly term: string;
};

export function referenceTicket(
  scope: string,
  selection: MedicationSelection,
  rows: readonly DraftMedication[],
): ReferenceTicket | null {
  const row = rows.find(({ draftId }) => draftId === selection.rowId);
  const term = row?.medicationName.trim() ?? "";
  return row && term.length >= 2
    ? { scope, rowId: row.draftId, generation: selection.generation, term }
    : null;
}

export function sameReferenceTicket(
  left: ReferenceTicket | null,
  right: ReferenceTicket | null,
): boolean {
  return Boolean(
    left &&
    right &&
    left.scope === right.scope &&
    left.rowId === right.rowId &&
    left.generation === right.generation &&
    left.term === right.term,
  );
}

export function applyMedicationReference(
  rows: DraftMedication[],
  scope: string,
  selection: MedicationSelection,
  ticket: ReferenceTicket,
  reference: { name: string } & CatalogSelection,
): DraftMedication[] {
  return sameReferenceTicket(ticket, referenceTicket(scope, selection, rows))
    ? editMedicationRows(rows, {
        kind: "patch",
        id: ticket.rowId,
        patch: {
          medicationName: reference.name,
          catalogSelection: {
            presentationId: reference.presentationId,
            catalogVersion: reference.catalogVersion,
          },
        },
      })
    : rows;
}

type ObservedMedicationDraft = {
  readonly editingId?: string | null | undefined;
  readonly editingUpdatedAt?: string | null | undefined;
  readonly form: {
    readonly requestId: string;
    readonly patientId: string;
    readonly consultationId: string | null;
    readonly medications: readonly (typeof medicationDraftFields.Type)[];
  };
};

function hasUniqueStoredIds(draft: ObservedMedicationDraft): boolean {
  const ids = draft.form.medications.map(({ draftId }) => draftId);
  return ids.length > 0 && ids.every((id) => !!id?.trim()) && new Set(ids).size === ids.length;
}

/** Position-derived IDs are only valid for the exact observed legacy payload. */
export function legacyMedicationDraftLineage(draft: ObservedMedicationDraft | null): string | null {
  return draft && !hasUniqueStoredIds(draft) ? stableJsonStringify(draft) : null;
}

export function canApplyObservedMedicationEdit(
  observed: ObservedMedicationDraft,
  current: ObservedMedicationDraft,
): boolean {
  if (
    observed.form.requestId !== current.form.requestId ||
    observed.form.patientId !== current.form.patientId ||
    observed.form.consultationId !== current.form.consultationId ||
    (observed.editingId ?? null) !== (current.editingId ?? null) ||
    (observed.editingUpdatedAt ?? null) !== (current.editingUpdatedAt ?? null)
  )
    return false;
  return (
    (hasUniqueStoredIds(observed) && hasUniqueStoredIds(current)) ||
    stableJsonStringify(observed) === stableJsonStringify(current)
  );
}
