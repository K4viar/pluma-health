import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import type { DocumentLayoutSnapshot } from "@pluma/contracts/clinical/document-review";
export function decorativeLetterhead(record: ClinicalRecord<"letterhead">): DocumentLayoutSnapshot {
  const { entity } = record;
  return {
    letterheadId: entity.id,
    sourceHead: record.revision.head,
    name: entity.name,
    clinicName: entity.clinicName,
    hasLogo: !!entity.logoDataUrl,
    marginMm: entity.marginMm,
  };
}
