export {
  formatDate,
  formatDateTime,
  formatCpf,
  formatAge,
  nextReturnStartAt,
} from "@pluma/shared/patient-display";
import type { CreateMedicalCertificateInput } from "@pluma/contracts/certificate";
import type { CreatePrescriptionInput } from "@pluma/contracts/prescription";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";

export function createEmptyPrescriptionForm(
  patientId: string,
  consultationId: string | null = null,
): CreatePrescriptionInput {
  return {
    requestId: crypto.randomUUID(),
    patientId,
    consultationId,
    outsideEncounterReason: null,
    medications: [
      {
        medicationName: "",
        dosage: "",
        route: "",
        frequency: "",
        duration: "",
        quantity: "",
        instructions: "",
      },
    ],
    notes: "",
    warningOverride: null,
  };
}

export function createEmptyCertificateForm(
  patientId: string,
  consultationId: string | null = null,
): CreateMedicalCertificateInput {
  return {
    requestId: crypto.randomUUID(),
    patientId,
    consultationId,
    outsideEncounterReason: null,
    certificateType: "attendance",
    body: "",
    startDate: null,
    durationDays: null,
  };
}

export function numberOrNull(value: string): number | null {
  return value ? Number(value) : null;
}

export function formatFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
  }

  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener(
      "load",
      () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        resolve(result.includes(",") ? (result.split(",")[1] ?? "") : result);
      },
      { once: true },
    );
    reader.addEventListener("error", () => reject(new Error("Não foi possível ler o arquivo.")), {
      once: true,
    });
    reader.readAsDataURL(file);
  });
}

export function certificateLabel(type: string): string {
  return (
    {
      attendance: "Comparecimento",
      medical_leave: "Afastamento",
      accompaniment: "Acompanhamento",
      health_statement: "Atestado de saúde",
      fitness: "Aptidão",
      other: "Outro",
    }[type] ?? type
  );
}

export function safetyCategoryLabel(category: PatientSafetyEntry["category"]): string {
  return (
    {
      allergy: "Alergia",
      problem: "Problema",
      medication: "Medicamento",
      alert: "Alerta",
    }[category] ?? category
  );
}

export function safetyStatusLabel(status: PatientSafetyEntry["status"]): string {
  return (
    {
      active: "ativo",
      inactive: "inativo",
      resolved: "resolvido",
    }[status] ?? status
  );
}

export function consultationDraftLabel(
  status: "saved" | "unsaved" | "saving" | "autosaved" | "recovered" | "error",
  dirty: boolean,
): string {
  if (status === "recovered") {
    return "Rascunho criptografado recuperado";
  }
  if (status === "autosaved") {
    return "Rascunho salvo no servidor criptografado";
  }
  if (status === "saving") {
    return "Salvando rascunho criptografado...";
  }
  if (status === "error") {
    return "Falha ao proteger o rascunho";
  }
  if (dirty || status === "unsaved") {
    return "Alterações não salvas";
  }
  return "Sem alterações";
}

export function findLocalAllergyWarnings(
  entries: PatientSafetyEntry[],
  medicationNames: string[],
): string[] {
  const activeAllergies = entries.filter(
    (entry) => entry.category === "allergy" && entry.status === "active",
  );
  const normalizedMedications = medicationNames.map(normalizeClinicalLabel).filter(Boolean);
  return activeAllergies.flatMap((entry) => {
    const allergy = normalizeClinicalLabel(entry.label);
    return normalizedMedications.some(
      (medication) => medication.includes(allergy) || allergy.includes(medication),
    )
      ? [`Alergia ativa a ${entry.label}. Conferir antes de salvar a receita.`]
      : [];
  });
}

function normalizeClinicalLabel(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

export function downloadJson(fileName: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName.replace(/[^\w.-]+/gu, "-").toLowerCase();
  link.click();
  URL.revokeObjectURL(link.href);
}
