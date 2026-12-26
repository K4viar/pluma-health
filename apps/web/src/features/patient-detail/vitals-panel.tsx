import { useToast } from "@pluma/ui";
import { useMutation } from "@tanstack/react-query";
import type { listVitalSigns } from "../../lib/api";
import { useId, useState, type ReactNode } from "react";
import { Activity } from "lucide-react";
import {
  Button,
  Field,
  Input,
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import { createVitalSigns } from "../../lib/api";
import { formatDateTime, numberOrNull } from "./helpers";
import { hasVitalRevision } from "@pluma/contracts/clinical-summary";
import { VitalCorrection } from "./vital-correction";
import { RecordList } from "./record-list";
import { clinicalFormDraftLabel, useClinicalFormDraft } from "./use-clinical-form-draft";

function VitalsShell({ embedded, children }: { embedded: boolean; children: ReactNode }) {
  return embedded ? <div className="grid gap-3">{children}</div> : <Panel>{children}</Panel>;
}

const emptyVitalsForm = {
  bloodPressure: "",
  heartRateBpm: "",
  respiratoryRateBpm: "",
  weightKg: "",
  heightCm: "",
  temperatureC: "",
  oxygenSaturationPercent: "",
  notes: "",
};

export function VitalsPanel({
  canWrite,
  patientId,
  consultationId = null,
  vitalSigns,
  onSaved,
  showHistory = true,
  embedded = false,
}: {
  canWrite: boolean;
  patientId: string;
  consultationId?: string | null;
  vitalSigns: Awaited<ReturnType<typeof listVitalSigns>>["vitalSigns"];
  onSaved: () => Promise<void>;
  showHistory?: boolean;
  embedded?: boolean;
}) {
  const { toast } = useToast();
  const respiratoryErrorId = useId();
  const [form, setForm] = useState(emptyVitalsForm);
  const [requestId, setRequestId] = useState<string>(() => crypto.randomUUID());
  const formDraft = useClinicalFormDraft({
    consultationId: canWrite ? consultationId : null,
    formType: "vitals",
    value: { form, requestId },
    onRestore: (payload) => {
      if (isStringRecord(payload.form)) {
        setForm({
          bloodPressure: payload.form.bloodPressure ?? "",
          heartRateBpm: payload.form.heartRateBpm ?? "",
          respiratoryRateBpm: payload.form.respiratoryRateBpm ?? "",
          weightKg: payload.form.weightKg ?? "",
          heightCm: payload.form.heightCm ?? "",
          temperatureC: payload.form.temperatureC ?? "",
          oxygenSaturationPercent: payload.form.oxygenSaturationPercent ?? "",
          notes: payload.form.notes ?? "",
        });
      }
      if (typeof payload.requestId === "string") {
        setRequestId(payload.requestId);
      }
    },
  });
  const mutation = useMutation({
    mutationFn: async () =>
      createVitalSigns({
        expectedDraftRevision: await formDraft.revisionForSave({ patientId, consultationId }),
        requestId,
        patientId,
        consultationId,
        bloodPressure: form.bloodPressure,
        heartRateBpm: numberOrNull(form.heartRateBpm),
        respiratoryRateBpm: numberOrNull(form.respiratoryRateBpm),
        weightKg: numberOrNull(form.weightKg),
        heightCm: numberOrNull(form.heightCm),
        temperatureC: numberOrNull(form.temperatureC),
        oxygenSaturationPercent: numberOrNull(form.oxygenSaturationPercent),
        notes: form.notes,
      }),
    onSuccess: async () => {
      toast({ title: "Sinais vitais registrados.", tone: "success" });
      const nextRequestId = crypto.randomUUID();
      setRequestId(nextRequestId);
      setForm(emptyVitalsForm);
      await formDraft.clear({ form: emptyVitalsForm, requestId: nextRequestId });
      await onSaved();
    },
  });
  const respiratoryRate = numberOrNull(form.respiratoryRateBpm);
  const invalidRespiratoryRate =
    form.respiratoryRateBpm !== "" &&
    (respiratoryRate === null ||
      !Number.isInteger(respiratoryRate) ||
      respiratoryRate < 4 ||
      respiratoryRate > 120);
  const hasData = Object.values(form).some((value) => value.trim().length > 0);

  if (canWrite && consultationId && !formDraft.ready) {
    return (
      <VitalsShell embedded={embedded}>
        <p
          className={
            formDraft.error ? "text-sm text-clinical-danger-ink" : "text-sm text-clinical-muted"
          }
          role={formDraft.error ? "alert" : "status"}
        >
          {formDraft.error ?? "Recuperando rascunho criptografado dos sinais vitais..."}
        </p>
        {formDraft.error ? (
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => void formDraft.retry().catch(() => undefined)}
          >
            Tentar novamente
          </Button>
        ) : null}
      </VitalsShell>
    );
  }

  return (
    <VitalsShell embedded={embedded}>
      {formDraft.discardDialog}
      {canWrite && !consultationId && (
        <p className="print:hidden text-xs text-clinical-muted">
          Fora de atendimento: o formulário só fica salvo após a confirmação do registro.
        </p>
      )}
      {embedded ? null : <SectionHeader title="Sinais vitais" />}
      {canWrite ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="PA">
              <Input
                value={form.bloodPressure}
                placeholder="Ex.: 120/80"
                onChange={(event) => setForm({ ...form, bloodPressure: event.target.value })}
              />
            </Field>
            <Field label="FC">
              <Input
                value={form.heartRateBpm}
                type="number"
                onChange={(event) => setForm({ ...form, heartRateBpm: event.target.value })}
              />
            </Field>
            <Field label="FR (irpm)">
              <Input
                value={form.respiratoryRateBpm}
                type="number"
                min={4}
                max={120}
                aria-invalid={invalidRespiratoryRate}
                aria-describedby={invalidRespiratoryRate ? respiratoryErrorId : undefined}
                onChange={(event) => setForm({ ...form, respiratoryRateBpm: event.target.value })}
              />
            </Field>
            <Field label="SpO2">
              <Input
                value={form.oxygenSaturationPercent}
                type="number"
                onChange={(event) =>
                  setForm({ ...form, oxygenSaturationPercent: event.target.value })
                }
              />
            </Field>
            <Field label="Peso kg">
              <Input
                value={form.weightKg}
                type="number"
                onChange={(event) => setForm({ ...form, weightKg: event.target.value })}
              />
            </Field>
            <Field label="Altura cm">
              <Input
                value={form.heightCm}
                type="number"
                onChange={(event) => setForm({ ...form, heightCm: event.target.value })}
              />
            </Field>
            <Field label="Temp C">
              <Input
                value={form.temperatureC}
                type="number"
                onChange={(event) => setForm({ ...form, temperatureC: event.target.value })}
              />
            </Field>
          </div>
          {invalidRespiratoryRate ? (
            <p
              id={respiratoryErrorId}
              role="alert"
              className="mt-2 text-xs text-clinical-danger-ink"
            >
              Informe uma frequência respiratória inteira entre 4 e 120 irpm.
            </p>
          ) : null}
          <Field label="Observações">
            <Textarea
              className="min-h-12!"
              value={form.notes}
              onChange={(event) => setForm({ ...form, notes: event.target.value })}
            />
          </Field>
          <Button
            className="mt-3"
            disabled={!hasData || invalidRespiratoryRate || mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            <Activity size={16} />
            {mutation.isPending ? "Salvando sinais..." : "Salvar sinais"}
          </Button>
          {mutation.error ? (
            <p className="mt-2 text-sm text-clinical-danger-ink" role="alert">
              Não foi possível salvar. Os dados e a chave contra duplicação foram mantidos.
            </p>
          ) : null}
          {formDraft.error ? (
            <div
              role="alert"
              className="mt-2 grid gap-2 rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-2.5 text-xs text-clinical-danger-ink"
            >
              <p>
                Não foi possível proteger o rascunho. Os valores digitados foram mantidos neste
                formulário.
              </p>
              <p>{formDraft.error}</p>
              <Button
                size="sm"
                variant="secondary"
                className="justify-self-start"
                onClick={() => void formDraft.retry().catch(() => undefined)}
              >
                Tentar proteger novamente
              </Button>
            </div>
          ) : null}
          {mutation.isSuccess && !hasData && !formDraft.error ? (
            <output className="mt-2 block text-sm text-clinical-success-ink">
              Sinais vitais salvos no prontuário.
            </output>
          ) : consultationId ? (
            <output
              className={`block mt-2 text-xs ${formDraft.status === "error" ? "text-clinical-danger-ink" : "text-clinical-muted"}`}
            >
              {clinicalFormDraftLabel(formDraft.status)}
            </output>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-clinical-muted">Modo somente leitura.</p>
      )}
      {showHistory ? (
        <RecordList
          title="Últimos sinais"
          empty="Nenhum sinal vital registrado."
          items={vitalSigns.map((item) => ({
            id: item.id,
            title: `${formatDateTime(item.takenAt)} · PA ${item.bloodPressure || "-"} · IMC ${item.bmi ?? "-"}`,
            subtitle: `FC ${item.heartRateBpm ?? "-"} · FR ${item.respiratoryRateBpm ?? "-"} irpm · Peso ${item.weightKg ?? "-"} kg · SpO2 ${item.oxygenSaturationPercent ?? "-"}`,
            body: (
              <>
                <p>{item.notes}</p>
                {item.revision !== undefined && item.revision > 1 && (
                  <p>Retificada · versão {item.revision}</p>
                )}
                {canWrite &&
                  (hasVitalRevision(item) ? (
                    <VitalCorrection measurement={item} onSaved={onSaved} />
                  ) : (
                    <p>Atualize o servidor para retificar esta aferição.</p>
                  ))}
              </>
            ),
          }))}
        />
      ) : null}
    </VitalsShell>
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string")
  );
}
