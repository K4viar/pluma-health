import type { RichTextContent } from "@pluma/contracts/consultation";
import type { PatientSafetyEntry } from "@pluma/contracts/patient-safety";
import { expect, test } from "bun:test";
import type { Patient } from "../src/features/patient-detail/types";
import {
  clinicalVariableSource,
  CLINICAL_TEMPLATE_VARIABLES,
  buildClinicalEditorVariables,
  buildClinicalVariableMap,
  resolveTemplateVariables,
} from "@pluma/client-runtime/template-sections";

const patient: Patient = {
  id: "3c76142e-1d61-4d20-9619-b7148fd26db6",
  revision: { factId: "3c76142e-1d61-4d20-9619-b7148fd26db6", head: "A".repeat(43), version: 1 },
  fullName: "Joana da Silva",
  dateOfBirth: "1990-03-20",
  sexGender: "female",
  documentId: "00000000000",
  phone: "",
  email: "",
  address: "",
  notes: "",
  createdAt: "2025-01-10T12:00:00Z",
  updatedAt: "2025-01-10T12:00:00Z",
};

const safetyEntry: PatientSafetyEntry = {
  id: "3b84b48a-7e2a-4760-aeaa-9e507a5335b1",
  patientId: patient.id,
  category: "allergy",
  label: "  Látex  ",
  details: "",
  status: "active",
  onsetDate: null,
  resolvedAt: null,
  createdByUserId: null,
  updatedByUserId: null,
  createdAt: patient.createdAt,
  updatedAt: patient.updatedAt,
};

test("formats clinical variables and includes only active allergies and problems for the patient", () => {
  expect(
    buildClinicalVariableMap({
      patient,
      consultationDate: "2025-08-09",
      clinician: { name: "  Ana Lima ", crm: " 12345/SP " },
      safetyEntries: [
        safetyEntry,
        { ...safetyEntry, label: "Amendoim" },
        { ...safetyEntry, label: "Penicilina", status: "inactive" },
        { ...safetyEntry, label: "Hipertensão", category: "problem" },
        { ...safetyEntry, label: "Anemia", category: "problem" },
        { ...safetyEntry, label: "Fratura", category: "problem", status: "resolved" },
        { ...safetyEntry, label: "Losartana", category: "medication" },
        { ...safetyEntry, label: "Alergia de outro paciente", patientId: "outro-paciente" },
      ],
    }),
  ).toEqual({
    "paciente.nome": "Joana da Silva",
    "paciente.idade": "35 anos",
    "paciente.nascimento": "20/03/1990",
    "paciente.cpf": "000.000.000-00",
    data: "09/08/2025",
    profissional: "Ana Lima",
    crm: "12345/SP",
    alergias: "Látex, Amendoim",
    problemas: "Hipertensão, Anemia",
  });
});

test("handles optional date, clinician, CPF and safety entries", () => {
  const values = buildClinicalVariableMap({
    patient: { ...patient, documentId: "" },
    clinician: { name: null, crm: " " },
    consultationDate: "",
    safetyEntries: [
      { ...safetyEntry, status: "resolved" },
      { ...safetyEntry, category: "problem", label: " " },
    ],
  });
  expect(values).toMatchObject({
    "paciente.cpf": "",
    profissional: "",
    crm: "",
    alergias: "",
    problemas: "",
  });
  expect(values.data).toBe("");
  expect(buildClinicalVariableMap({ patient, clinician: null })).toMatchObject({
    profissional: "",
    crm: "",
    alergias: "",
    problemas: "",
  });
});

test("exposes each clinical variable and its resolved value to the editor", () => {
  const context = { patient, consultationDate: "2025-08-09", safetyEntries: [safetyEntry] };
  const values = buildClinicalVariableMap(context);
  expect(CLINICAL_TEMPLATE_VARIABLES).toEqual([
    { key: "paciente.nome", label: "Nome do paciente" },
    { key: "paciente.idade", label: "Idade do paciente" },
    { key: "paciente.nascimento", label: "Data de nascimento" },
    { key: "paciente.cpf", label: "CPF do paciente" },
    { key: "data", label: "Data clínica" },
    { key: "profissional", label: "Profissional" },
    { key: "crm", label: "CRM / UF" },
    { key: "alergias", label: "Alergias ativas" },
    { key: "problemas", label: "Problemas ativos" },
  ]);
  expect(buildClinicalEditorVariables(context)).toEqual(
    CLINICAL_TEMPLATE_VARIABLES.map((variable) => ({
      ...variable,
      value: values[variable.key] ?? "",
      source: clinicalVariableSource(variable.key),
    })),
  );
});

function documentWithText(text: string): RichTextContent {
  const paragraph = { type: "paragraph", content: [{ type: "text", text }] };
  return {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 2, textAlign: "center" },
        content: [
          {
            type: "text",
            text,
            marks: [
              { type: "bold" },
              { type: "link", attrs: { href: "https://example.test/{{data}}" } },
            ],
          },
        ],
      },
      { type: "bulletList", content: [{ type: "listItem", content: [paragraph] }] },
      {
        type: "taskList",
        content: [{ type: "taskItem", attrs: { checked: true }, content: [paragraph] }],
      },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type: "tableCell", attrs: { colspan: 1 }, content: [paragraph] }],
          },
        ],
      },
    ],
  };
}

test("resolves marked text in headings, nested lists, tasks and tables, preserving structure", () => {
  const input = documentWithText(
    "{{paciente.nome}} · {{ data }} · {{paciente.nome}} · {{desconhecida}}",
  );
  const resolved = resolveTemplateVariables(input, {
    "paciente.nome": "Joana",
    data: "09/08/2025",
  });
  expect(resolved).toEqual(documentWithText("Joana · 09/08/2025 · Joana · {{desconhecida}}"));
  expect(input).toEqual(
    documentWithText("{{paciente.nome}} · {{ data }} · {{paciente.nome}} · {{desconhecida}}"),
  );
});

test("preserves unresolved placeholders and treats replacement values as literal text", () => {
  const input: RichTextContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "{{crm}}", marks: [{ type: "bold" }] }],
      },
      { type: "paragraph", content: [{ type: "text", text: "{{profissional}} {{toString}}" }] },
      { type: "paragraph" },
    ],
  };
  expect(resolveTemplateVariables(input, { crm: "", profissional: "$& {{crm}}" })).toEqual({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "{{crm}}", marks: [{ type: "bold" }] }],
      },
      { type: "paragraph", content: [{ type: "text", text: "$& {{crm}} {{toString}}" }] },
      { type: "paragraph" },
    ],
  });
  expect(resolveTemplateVariables({ type: "doc" }, {})).toEqual({ type: "doc" });

  const started = performance.now();
  const adversarial = "{{" + " ".repeat(2000);
  expect(
    resolveTemplateVariables(
      {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: adversarial }] }],
      },
      { "paciente.nome": "Joana" },
    ),
  ).toEqual({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: adversarial }] }],
  });
  expect(performance.now() - started).toBeLessThan(100);
});
