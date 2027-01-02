import { isValidCpf, PatientSexSchema } from "@pluma/contracts/patient";
import { CalculatorDateInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateInput.tsx";
import { validPatientBirthDate } from "../../components/patient-form";
import { useToast } from "@pluma/ui";
import { Schema } from "effect";
import { useMutation } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useState } from "react";
import { Save } from "lucide-react";
import { ConfirmDialog } from "../../components/confirm-dialog";
import {
  Button,
  Field,
  Input,
  Panel,
  Select,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import { formatCpf } from "@pluma/shared/patient-display";
import { updatePatient } from "../../lib/api";
import type { Patient } from "./types";
const readPatientSex = Schema.decodeUnknownSync(PatientSexSchema);

export function PatientEditPanel({
  canWrite,
  canEditNotes = true,
  patient,
  onSaved,
}: {
  canWrite: boolean;
  canEditNotes?: boolean;
  patient: Patient;
  onSaved: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState(() => patientForm(patient, canEditNotes));
  const [savedForm, setSavedForm] = useState(() => patientForm(patient, canEditNotes));
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(patient.updatedAt);
  const dirty = JSON.stringify(form) !== JSON.stringify(savedForm);

  const mutation = useMutation({
    mutationFn: () =>
      updatePatient(patient.id, {
        ...form,
        notes: canEditNotes ? form.notes : "",
        expectedUpdatedAt,
      }),
    onSuccess: async ({ patient: saved }) => {
      const next = patientForm(saved, canEditNotes);
      setForm(next);
      setSavedForm(next);
      setExpectedUpdatedAt(saved.updatedAt);
      toast({ title: "Cadastro atualizado", tone: "success" });
      await onSaved();
    },
  });
  const blocker = useBlocker({
    shouldBlockFn: () => canWrite && dirty,
    enableBeforeUnload: () => canWrite && dirty,
    withResolver: true,
  });
  const canSave =
    canWrite &&
    dirty &&
    form.fullName.trim().length >= 2 &&
    validPatientBirthDate(form.dateOfBirth) &&
    isValidCpf(form.documentId);

  return (
    <Panel>
      <SectionHeader
        title="Cadastro"
        description={
          canEditNotes
            ? "Identificação, contato e observações. Salva separado do perfil ampliado abaixo."
            : "Identificação e contato do paciente."
        }
      />
      {!canWrite ? <p className="text-sm text-clinical-muted">Modo somente leitura.</p> : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) {
            mutation.mutate();
          }
        }}
      >
        <fieldset className="grid gap-3" disabled={!canWrite || mutation.isPending}>
          <h3 className="text-sm font-semibold text-clinical-text">Identificação</h3>
          <Field label="Nome completo">
            <Input
              value={form.fullName}
              onChange={(event) => setForm({ ...form, fullName: event.target.value })}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <CalculatorDateInput
              label="Nascimento"
              value={form.dateOfBirth}
              required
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
                  setForm({ ...form, sexGender: readPatientSex(event.target.value) })
                }
              >
                <option value="not_disclosed">Não informado</option>
                <option value="female">Feminino</option>
                <option value="male">Masculino</option>
                <option value="intersex">Intersexo</option>
                <option value="other">Outro</option>
                <option value="unknown">Desconhecido (sem registro)</option>
              </Select>
            </Field>
            <Field label="CPF">
              <Input
                value={form.documentId}
                placeholder="000.000.000-00"
                aria-invalid={Boolean(form.documentId) && !isValidCpf(form.documentId)}
                onChange={(event) =>
                  setForm({ ...form, documentId: formatCpf(event.target.value) })
                }
              />
              {form.documentId && !isValidCpf(form.documentId) ? (
                <span className="text-xs font-normal text-clinical-danger-ink">
                  Informe um CPF válido.
                </span>
              ) : null}
            </Field>
          </div>
          <h3 className="border-t border-clinical-border pt-3 text-sm font-semibold text-clinical-text">
            Contato
          </h3>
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
          {canEditNotes ? (
            <>
              <h3 className="border-t border-clinical-border pt-3 text-sm font-semibold text-clinical-text">
                Observações
              </h3>
              <Field label="Alertas/notas do cadastro">
                <Textarea
                  value={form.notes}
                  onChange={(event) => setForm({ ...form, notes: event.target.value })}
                />
              </Field>
            </>
          ) : null}
          {dirty ? (
            <output className="block text-sm text-clinical-warning-ink">
              Alterações ainda não salvas.
            </output>
          ) : null}
          {mutation.error ? (
            <p className="text-sm text-clinical-danger-ink" role="alert">
              {mutation.error.message}
            </p>
          ) : null}
          {canWrite ? (
            <Button
              className="mt-1 sm:justify-self-end"
              type="submit"
              disabled={!canSave || mutation.isPending}
            >
              <Save size={16} />
              {mutation.isPending ? "Salvando..." : "Salvar cadastro"}
            </Button>
          ) : null}
        </fieldset>
      </form>
      <ConfirmDialog
        open={blocker.status === "blocked"}
        title="Descartar alterações cadastrais?"
        description="Há alterações no cadastro que ainda não foram salvas."
        confirmLabel="Descartar"
        tone="danger"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      />
    </Panel>
  );
}

function patientForm(patient: Patient, canEditNotes: boolean) {
  return {
    fullName: patient.fullName,
    dateOfBirth: patient.dateOfBirth,
    sexGender: patient.sexGender,
    documentId: formatCpf(patient.documentId),
    phone: patient.phone,
    email: patient.email,
    address: patient.address,
    notes: canEditNotes ? patient.notes : "",
  };
}
