import { Schema } from "effect";
import type { CreatePatientInput } from "@pluma/contracts/patient";
import {
  createPatientInputSchema,
  PatientSexSchema,
  isValidCpf,
  normalizeCpf,
} from "@pluma/contracts/patient";
import { CalculatorDateInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateInput.tsx";
import { Field, Input, Select, Textarea } from "./ui/primitives";

export const emptyPatient: CreatePatientInput = {
  fullName: "",
  dateOfBirth: "",
  sexGender: "not_disclosed",
  documentId: "",
  phone: "",
  email: "",
  address: "",
  notes: "",
};

export const validPatientBirthDate = Schema.is(createPatientInputSchema.fields.dateOfBirth);

export function PatientForm({
  form,
  setForm,
  minimal = false,
  ageYears,
}: {
  form: CreatePatientInput;
  setForm: (next: CreatePatientInput) => void;
  // Quick registration: identity only (name, birth, sex/gender, CPF).
  // Contact/address/notes live in the Cadastro tab, not in this step.
  minimal?: boolean;
  ageYears?: number | null;
}) {
  return (
    <div className="grid gap-3">
      <Field label="Nome completo">
        <Input
          value={form.fullName}
          required
          minLength={2}
          maxLength={200}
          onChange={(event) => setForm({ ...form, fullName: event.target.value })}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <CalculatorDateInput
          label="Nascimento"
          value={form.dateOfBirth}
          required
          helperText={
            minimal ? (
              <span className="block min-h-4">
                {ageYears !== null && ageYears !== undefined && ageYears >= 0
                  ? `Idade: ${ageYears} anos`
                  : "\u00a0"}
              </span>
            ) : undefined
          }
          error={
            form.dateOfBirth && !validPatientBirthDate(form.dateOfBirth)
              ? "Informe uma data de nascimento válida até hoje."
              : undefined
          }
          onChange={(dateOfBirth) => setForm({ ...form, dateOfBirth })}
        />
        <Field label="Sexo/gênero">
          <Select
            value={form.sexGender}
            onChange={(event) =>
              setForm({
                ...form,
                sexGender: Schema.decodeUnknownSync(PatientSexSchema)(event.target.value),
              })
            }
          >
            <option value="not_disclosed">Não informado pelo paciente</option>
            <option value="female">Feminino</option>
            <option value="male">Masculino</option>
            <option value="intersex">Intersexo</option>
            <option value="other">Outro</option>
            <option value="unknown">Desconhecido (sem registro)</option>
          </Select>
        </Field>
      </div>
      <Field label="CPF">
        <Input
          value={form.documentId}
          placeholder="000.000.000-00"
          required
          aria-invalid={Boolean(form.documentId) && !isValidCpf(form.documentId)}
          onChange={(event) => setForm({ ...form, documentId: formatCpf(event.target.value) })}
        />
        {form.documentId && !isValidCpf(form.documentId) ? (
          <span className="text-xs font-normal text-clinical-danger-ink">
            Informe um CPF válido.
          </span>
        ) : null}
      </Field>
      {!minimal ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Telefone">
              <Input
                value={form.phone}
                onChange={(event) => setForm({ ...form, phone: event.target.value })}
              />
            </Field>
            <Field label="E-mail">
              <Input
                value={form.email}
                type="email"
                onChange={(event) => setForm({ ...form, email: event.target.value })}
              />
            </Field>
          </div>
          <Field label="Endereço">
            <Textarea
              value={form.address}
              onChange={(event) => setForm({ ...form, address: event.target.value })}
            />
          </Field>
          <Field label="Notas/alertas">
            <Textarea
              value={form.notes}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
            />
          </Field>
        </>
      ) : null}
    </div>
  );
}

export function formatCpf(value: string): string {
  const digits = normalizeCpf(value).slice(0, 11);
  return digits
    .replace(/^(\d{3})(\d)/u, "$1.$2")
    .replace(/^(\d{3})\.(\d{3})(\d)/u, "$1.$2.$3")
    .replace(/^(\d{3})\.(\d{3})\.(\d{3})(\d)/u, "$1.$2.$3-$4");
}
