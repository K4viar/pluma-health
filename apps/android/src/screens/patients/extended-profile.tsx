import { invalidatePatientDirectory } from "../../directory-query";
import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { TransportError } from "@pluma/contracts/errors";
import {
  patientExtendedProfileSchema,
  upsertPatientExtendedProfileInputSchema,
  type PatientExtendedProfile,
  type UpsertPatientExtendedProfileInput,
} from "@pluma/contracts/clinical/workspace-ops";
import { formatUserError } from "@pluma/shared/errors";
import { formatDate } from "@pluma/shared/patient-display";
import { Action, ActionRow, Banner, Dialog, Field, Message, Section, SelectField } from "../../ui";
import { keyedContent } from "../../list-content";
import type { PatientPanelProps } from "./types";

const profileResponse = Schema.Struct({ profile: patientExtendedProfileSchema });
const okResponse = Schema.Struct({ ok: Schema.Literal(true) });
const profileFields = [
  ["cns", "CNS", 32],
  ["maritalStatus", "Estado civil", 60],
  ["cep", "CEP", 16],
  ["acquisitionChannel", "Canal de encaminhamento", 120],
  ["acquisitionDetails", "Detalhes do encaminhamento", 300],
  ["familyHistory", "Histórico familiar", 4000],
  ["consentNotes", "Notas de consentimento", 2000],
] as const;
const phoneKinds = [
  ["mobile", "Celular"],
  ["home", "Residencial"],
  ["work", "Trabalho"],
  ["whatsapp", "WhatsApp"],
  ["other", "Outro"],
] as const;
const goalStatuses = [
  ["active", "Em andamento"],
  ["achieved", "Atingida"],
  ["paused", "Pausada"],
] as const;

type FormRow<T> = { key: string; value: T };
type Profile = PatientExtendedProfile;
type ProfileDraft = Omit<Profile, "additionalPhones" | "companions" | "vaccines" | "careGoals"> & {
  additionalPhones: FormRow<Profile["additionalPhones"][number]>[];
  companions: FormRow<Profile["companions"][number]>[];
  vaccines: FormRow<Profile["vaccines"][number]>[];
  careGoals: FormRow<Profile["careGoals"][number]>[];
};

function beginDraft(profile: Profile): ProfileDraft {
  return {
    ...profile,
    additionalPhones: keyedContent(profile.additionalPhones),
    companions: keyedContent(profile.companions),
    vaccines: profile.vaccines.map((value) => ({ key: value.id, value })),
    careGoals: profile.careGoals.map((value) => ({ key: value.id, value })),
  };
}

function replaceRow<T>(rows: FormRow<T>[], key: string, patch: Partial<T>): FormRow<T>[] {
  const previous = rows.find((row) => row.key === key);
  if (!previous) return rows;
  const replacement = { key, value: { ...previous.value, ...patch } };
  return rows.map((row) => (row.key === key ? replacement : row));
}

function profileInput(draft: ProfileDraft): UpsertPatientExtendedProfileInput {
  return {
    expectedUpdatedAt: draft.updatedAt,
    cns: draft.cns.trim(),
    maritalStatus: draft.maritalStatus.trim(),
    cep: draft.cep.trim(),
    acquisitionChannel: draft.acquisitionChannel.trim(),
    acquisitionDetails: draft.acquisitionDetails.trim(),
    familyHistory: draft.familyHistory.trim(),
    consentNotes: draft.consentNotes.trim(),
    additionalPhones: draft.additionalPhones.map(({ value }) => ({
      countryCode: value.countryCode.trim(),
      number: value.number.trim(),
      kind: value.kind,
      note: value.note.trim(),
    })),
    companions: draft.companions.map(({ value }) => ({
      name: value.name.trim(),
      relationship: value.relationship.trim(),
      phone: value.phone.trim(),
    })),
    vaccines: draft.vaccines.map(({ value }) => ({
      id: value.id,
      name: value.name.trim(),
      dose: value.dose.trim(),
      administeredOn: value.administeredOn?.trim() || null,
      notes: value.notes.trim(),
    })),
    careGoals: draft.careGoals.map(({ value }) => ({
      id: value.id,
      title: value.title.trim(),
      status: value.status,
      targetDate: value.targetDate?.trim() || null,
      notes: value.notes.trim(),
    })),
  };
}

function validDate(value: string | null) {
  return (
    value === null ||
    (/^\d{4}-\d{2}-\d{2}$/u.test(value) &&
      Number.isFinite(Date.parse(value + "T12:00:00Z")) &&
      new Date(value + "T12:00:00Z").toISOString().slice(0, 10) === value)
  );
}

function DateField({
  label,
  value,
  disabled,
  change,
}: {
  label: string;
  value: string | null;
  disabled: boolean;
  change: (value: string | null) => void;
}) {
  return (
    <Field
      label={label}
      value={value ?? ""}
      editable={!disabled}
      maxLength={10}
      placeholder="AAAA-MM-DD"
      helper="Deixe em branco se a data não for conhecida."
      error={validDate(value) ? undefined : "Informe uma data real no formato AAAA-MM-DD."}
      onChangeText={(text) => change(text || null)}
    />
  );
}

function Collection({
  title,
  empty,
  addLabel,
  disabled,
  canWrite,
  onAdd,
  children,
}: {
  title: string;
  empty: boolean;
  addLabel: string;
  disabled: boolean;
  canWrite: boolean;
  onAdd: () => void;
  children: ReactNode;
}) {
  return (
    <Section
      title={title}
      action={
        canWrite ? (
          <Action
            label={addLabel}
            icon="plus"
            size="sm"
            variant="secondary"
            disabled={disabled}
            onPress={onAdd}
          />
        ) : undefined
      }
    >
      {empty ? <Message>Nenhum registro.</Message> : children}
    </Section>
  );
}

function ProfileEntry({
  title,
  summary,
  initiallyOpen,
  canWrite,
  children,
}: {
  title: string;
  summary: string;
  initiallyOpen: boolean;
  canWrite: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  return (
    <Section
      title={title}
      description={summary || "Preencha os dados do novo registro."}
      subtle
      action={
        <Action
          label={`${expanded ? "Recolher" : canWrite ? "Editar" : "Ver"} ${title.toLocaleLowerCase("pt-BR")}`}
          size="sm"
          variant="ghost"
          onPress={() => setExpanded(!expanded)}
        />
      }
    >
      {expanded ? children : null}
    </Section>
  );
}

function ReviewPair({ label, previous, next }: { label: string; previous: string; next: string }) {
  if (previous === next) return null;
  return (
    <Section title={label} subtle>
      <Message>{`Antes: ${previous || "Não preenchido"}`}</Message>
      <Message>{`Depois: ${next || "Não preenchido"}`}</Message>
    </Section>
  );
}

function ReviewProfile({
  profile,
  input,
}: {
  profile: Profile;
  input: UpsertPatientExtendedProfileInput;
}) {
  const phones = (values: Profile["additionalPhones"]) =>
    values
      .map((item) =>
        `${item.countryCode} ${item.number} · ${phoneKinds.find(([kind]) => kind === item.kind)?.[1] ?? item.kind}${item.note ? " · " + item.note : ""}`.trim(),
      )
      .join("\n");
  const companions = (values: Profile["companions"]) =>
    values
      .map((item) => [item.name, item.relationship, item.phone].filter(Boolean).join(" · "))
      .join("\n");
  const vaccines = (values: Profile["vaccines"]) =>
    values
      .map((item) =>
        [
          item.name,
          item.dose,
          item.administeredOn ? formatDate(item.administeredOn) : "Data não informada",
          item.notes,
        ]
          .filter(Boolean)
          .join(" · "),
      )
      .join("\n");
  const goals = (values: Profile["careGoals"]) =>
    values
      .map((item) =>
        [
          item.title,
          goalStatuses.find(([status]) => status === item.status)?.[1] ?? item.status,
          item.targetDate ? formatDate(item.targetDate) : "Sem data-alvo",
          item.notes,
        ]
          .filter(Boolean)
          .join(" · "),
      )
      .join("\n");
  return (
    <>
      {profileFields.map(([key, label]) => (
        <ReviewPair
          key={key}
          label={label}
          previous={profile[key]}
          next={input[key] ?? profile[key]}
        />
      ))}
      <ReviewPair
        label="Telefones adicionais"
        previous={phones(profile.additionalPhones)}
        next={phones(input.additionalPhones ?? profile.additionalPhones)}
      />
      <ReviewPair
        label="Acompanhantes"
        previous={companions(profile.companions)}
        next={companions(input.companions ?? profile.companions)}
      />
      <ReviewPair
        label="Vacinas"
        previous={vaccines(profile.vaccines)}
        next={vaccines(input.vaccines ?? profile.vaccines)}
      />
      <ReviewPair
        label="Metas de cuidado"
        previous={goals(profile.careGoals)}
        next={goals(input.careGoals ?? profile.careGoals)}
      />
    </>
  );
}

export function ExtendedProfile({
  props,
  profile,
}: {
  props: PatientPanelProps;
  profile: Profile;
}) {
  const { hub, patient, canWrite } = props;
  const queries = useQueryClient();
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [review, setReview] = useState<UpsertPatientExtendedProfileInput | null>(null);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [reason, setReason] = useState("");
  const [archiving, setArchiving] = useState(false);
  const values = draft ?? beginDraft(profile);
  const stale = draft !== null && draft.updatedAt !== profile.updatedAt;
  const changed =
    draft !== null &&
    JSON.stringify(profileInput(draft)) !== JSON.stringify(profileInput(beginDraft(profile)));
  const base = `/api/patients/${encodeURIComponent(patient.id)}`;
  const refresh = async () => {
    await queries.invalidateQueries({ queryKey: ["chart", patient.id, "extended"] });
    await invalidatePatientDirectory(queries);
  };
  const change = useMutation({
    mutationFn: async ({
      input,
      epoch,
    }: {
      input: UpsertPatientExtendedProfileInput;
      epoch: number | null;
    }) => {
      if (epoch === null || hub.http.accessEpoch() !== epoch)
        throw new Error("O contexto de acesso mudou.");
      if (input.expectedUpdatedAt !== profile.updatedAt)
        throw new Error("O perfil foi alterado. Recarregue antes de salvar.");
      const validated = Schema.decodeUnknownResult(upsertPatientExtendedProfileInputSchema)(input);
      if (validated._tag === "Failure")
        throw new Error("Confira os dados do perfil antes de salvar.");
      return hub.request(`${base}/extended`, profileResponse, {
        method: "PUT",
        body: validated.success,
      });
    },
    onSuccess: async (result, { epoch }) => {
      if (epoch === null || hub.http.accessEpoch() !== epoch) return;
      queries.setQueryData(["chart", patient.id, "extended"], result);
      setDraft(null);
      setReview(null);
      setFailure("");
      setNotice("Perfil atualizado.");
      await refresh();
    },
    onError: async (error, { epoch }) => {
      if (
        error instanceof TransportError &&
        error.status === 409 &&
        epoch !== null &&
        hub.http.accessEpoch() === epoch
      ) {
        await queries.invalidateQueries({ queryKey: ["chart", patient.id, "extended"] });
      }
    },
  });
  const archive = useMutation({
    mutationFn: () =>
      hub.request(`${base}/archive`, profileResponse, {
        method: "POST",
        body: { reason: reason.trim() },
      }),
    onSuccess: async () => {
      setArchiving(false);
      setReason("");
      await refresh();
    },
  });
  const restore = useMutation({
    mutationFn: () =>
      hub.request("/api/trash/restore", okResponse, {
        method: "POST",
        body: { entityType: "patient", entityId: patient.id },
      }),
    onSuccess: refresh,
  });
  const busy = change.isPending || archive.isPending || restore.isPending;
  const disabled = !canWrite || busy || stale;
  function edit(update: (current: ProfileDraft) => ProfileDraft) {
    if (disabled) return;
    setDraft((current) => update(current ?? beginDraft(profile)));
    setFailure("");
    setNotice("");
  }
  function discard() {
    setDraft(null);
    setReview(null);
    setFailure("");
    setNotice("");
    change.reset();
  }
  function prepareReview() {
    if (!draft || disabled) return;
    const input = profileInput(draft);
    if (
      input.vaccines?.some((item) => !validDate(item.administeredOn)) ||
      input.careGoals?.some((item) => !validDate(item.targetDate))
    ) {
      setFailure("Confira as datas das vacinas e das metas de cuidado.");
      return;
    }
    const decoded = Schema.decodeUnknownResult(upsertPatientExtendedProfileInputSchema)(input);
    if (decoded._tag === "Failure") {
      setFailure(
        "Confira os campos obrigatórios: número do telefone, nome do acompanhante, nome da vacina e título da meta.",
      );
      return;
    }
    setReview(decoded.success);
  }
  return (
    <>
      <Section
        title="Perfil ampliado"
        description={
          canWrite
            ? "Revise as alterações antes de salvar o perfil."
            : "Dados complementares do paciente."
        }
      >
        {stale ? (
          <Banner tone="warning">
            O perfil foi alterado enquanto você editava. Suas alterações estão preservadas abaixo;
            recarregue para usar a versão atual.
          </Banner>
        ) : null}
        {profileFields.map(([field, label, maxLength]) => (
          <Field
            key={field}
            label={label}
            value={values[field]}
            maxLength={maxLength}
            multiline={maxLength >= 300}
            editable={!disabled}
            onChangeText={(value) => edit((current) => ({ ...current, [field]: value }))}
          />
        ))}
      </Section>
      <Collection
        title="Telefones adicionais"
        empty={!values.additionalPhones.length}
        addLabel="Adicionar telefone"
        disabled={disabled}
        canWrite={canWrite}
        onAdd={() => {
          const key = hub.newRequestId();
          edit((current) => ({
            ...current,
            additionalPhones: [
              ...current.additionalPhones,
              { key, value: { countryCode: "+55", number: "", kind: "mobile", note: "" } },
            ],
          }));
        }}
      >
        {values.additionalPhones.map(({ key, value: item }, index) => (
          <ProfileEntry
            key={key}
            title={`Telefone ${index + 1}`}
            summary={`${item.countryCode} ${item.number}`.trim()}
            initiallyOpen={!item.number}
            canWrite={canWrite}
          >
            <Field
              label="Código do país"
              value={item.countryCode}
              editable={!disabled}
              maxLength={8}
              keyboardType="phone-pad"
              onChangeText={(countryCode) =>
                edit((current) => ({
                  ...current,
                  additionalPhones: replaceRow(current.additionalPhones, key, { countryCode }),
                }))
              }
            />
            <Field
              label="Número do telefone"
              value={item.number}
              editable={!disabled}
              maxLength={40}
              keyboardType="phone-pad"
              error={
                item.number.trim().length >= 3 ? undefined : "Informe ao menos três caracteres."
              }
              onChangeText={(number) =>
                edit((current) => ({
                  ...current,
                  additionalPhones: replaceRow(current.additionalPhones, key, { number }),
                }))
              }
            />
            <SelectField
              label="Tipo de telefone"
              options={phoneKinds}
              value={item.kind}
              disabled={disabled}
              onChange={(kind) =>
                edit((current) => ({
                  ...current,
                  additionalPhones: replaceRow(current.additionalPhones, key, { kind }),
                }))
              }
            />
            <Field
              label="Observação do telefone"
              value={item.note}
              editable={!disabled}
              maxLength={160}
              onChangeText={(note) =>
                edit((current) => ({
                  ...current,
                  additionalPhones: replaceRow(current.additionalPhones, key, { note }),
                }))
              }
            />
            {canWrite ? (
              <Action
                label={`Remover telefone ${index + 1}`}
                size="sm"
                variant="danger"
                disabled={disabled}
                onPress={() =>
                  edit((current) => ({
                    ...current,
                    additionalPhones: current.additionalPhones.filter((row) => row.key !== key),
                  }))
                }
              />
            ) : null}
          </ProfileEntry>
        ))}
      </Collection>
      <Collection
        title="Acompanhantes"
        empty={!values.companions.length}
        addLabel="Adicionar acompanhante"
        disabled={disabled}
        canWrite={canWrite}
        onAdd={() => {
          const key = hub.newRequestId();
          edit((current) => ({
            ...current,
            companions: [
              ...current.companions,
              { key, value: { name: "", relationship: "", phone: "" } },
            ],
          }));
        }}
      >
        {values.companions.map(({ key, value: item }, index) => (
          <ProfileEntry
            key={key}
            title={`Acompanhante ${index + 1}`}
            summary={item.name}
            initiallyOpen={!item.name}
            canWrite={canWrite}
          >
            <Field
              label="Nome do acompanhante"
              value={item.name}
              editable={!disabled}
              maxLength={160}
              error={item.name.trim() ? undefined : "Informe o nome."}
              onChangeText={(name) =>
                edit((current) => ({
                  ...current,
                  companions: replaceRow(current.companions, key, { name }),
                }))
              }
            />
            <Field
              label="Vínculo com o paciente"
              value={item.relationship}
              editable={!disabled}
              maxLength={80}
              onChangeText={(relationship) =>
                edit((current) => ({
                  ...current,
                  companions: replaceRow(current.companions, key, { relationship }),
                }))
              }
            />
            <Field
              label="Telefone do acompanhante"
              value={item.phone}
              editable={!disabled}
              maxLength={40}
              keyboardType="phone-pad"
              onChangeText={(phone) =>
                edit((current) => ({
                  ...current,
                  companions: replaceRow(current.companions, key, { phone }),
                }))
              }
            />
            {canWrite ? (
              <Action
                label={`Remover acompanhante ${index + 1}`}
                size="sm"
                variant="danger"
                disabled={disabled}
                onPress={() =>
                  edit((current) => ({
                    ...current,
                    companions: current.companions.filter((row) => row.key !== key),
                  }))
                }
              />
            ) : null}
          </ProfileEntry>
        ))}
      </Collection>
      <Collection
        title="Vacinas"
        empty={!values.vaccines.length}
        addLabel="Adicionar vacina"
        disabled={disabled}
        canWrite={canWrite}
        onAdd={() => {
          const id = hub.newRequestId();
          edit((current) => ({
            ...current,
            vaccines: [
              ...current.vaccines,
              { key: id, value: { id, name: "", dose: "", administeredOn: null, notes: "" } },
            ],
          }));
        }}
      >
        {values.vaccines.map(({ key, value: item }, index) => (
          <ProfileEntry
            key={key}
            title={`Vacina ${index + 1}`}
            summary={[item.name, item.dose].filter(Boolean).join(" · ")}
            initiallyOpen={!item.name}
            canWrite={canWrite}
          >
            <Field
              label="Nome da vacina"
              value={item.name}
              editable={!disabled}
              maxLength={160}
              error={item.name.trim() ? undefined : "Informe o nome da vacina."}
              onChangeText={(name) =>
                edit((current) => ({
                  ...current,
                  vaccines: replaceRow(current.vaccines, key, { name }),
                }))
              }
            />
            <Field
              label="Dose"
              value={item.dose}
              editable={!disabled}
              maxLength={80}
              onChangeText={(dose) =>
                edit((current) => ({
                  ...current,
                  vaccines: replaceRow(current.vaccines, key, { dose }),
                }))
              }
            />
            <DateField
              label="Data da aplicação"
              value={item.administeredOn}
              disabled={disabled}
              change={(administeredOn) =>
                edit((current) => ({
                  ...current,
                  vaccines: replaceRow(current.vaccines, key, { administeredOn }),
                }))
              }
            />
            <Field
              label="Observações da vacina"
              value={item.notes}
              editable={!disabled}
              maxLength={300}
              multiline
              onChangeText={(notes) =>
                edit((current) => ({
                  ...current,
                  vaccines: replaceRow(current.vaccines, key, { notes }),
                }))
              }
            />
            {canWrite ? (
              <Action
                label={`Remover vacina ${index + 1}`}
                size="sm"
                variant="danger"
                disabled={disabled}
                onPress={() =>
                  edit((current) => ({
                    ...current,
                    vaccines: current.vaccines.filter((row) => row.key !== key),
                  }))
                }
              />
            ) : null}
          </ProfileEntry>
        ))}
      </Collection>
      <Collection
        title="Metas de cuidado"
        empty={!values.careGoals.length}
        addLabel="Adicionar meta"
        disabled={disabled}
        canWrite={canWrite}
        onAdd={() => {
          const id = hub.newRequestId();
          edit((current) => ({
            ...current,
            careGoals: [
              ...current.careGoals,
              { key: id, value: { id, title: "", status: "active", targetDate: null, notes: "" } },
            ],
          }));
        }}
      >
        {values.careGoals.map(({ key, value: item }, index) => (
          <ProfileEntry
            key={key}
            title={`Meta ${index + 1}`}
            summary={[item.title, goalStatuses.find(([status]) => status === item.status)?.[1]]
              .filter(Boolean)
              .join(" · ")}
            initiallyOpen={!item.title}
            canWrite={canWrite}
          >
            <Field
              label="Título da meta"
              value={item.title}
              editable={!disabled}
              maxLength={200}
              error={item.title.trim() ? undefined : "Informe o título da meta."}
              onChangeText={(title) =>
                edit((current) => ({
                  ...current,
                  careGoals: replaceRow(current.careGoals, key, { title }),
                }))
              }
            />
            <SelectField
              label="Situação da meta"
              options={goalStatuses}
              value={item.status}
              disabled={disabled}
              onChange={(status) =>
                edit((current) => ({
                  ...current,
                  careGoals: replaceRow(current.careGoals, key, { status }),
                }))
              }
            />
            <DateField
              label="Data-alvo"
              value={item.targetDate}
              disabled={disabled}
              change={(targetDate) =>
                edit((current) => ({
                  ...current,
                  careGoals: replaceRow(current.careGoals, key, { targetDate }),
                }))
              }
            />
            <Field
              label="Observações da meta"
              value={item.notes}
              editable={!disabled}
              maxLength={500}
              multiline
              onChangeText={(notes) =>
                edit((current) => ({
                  ...current,
                  careGoals: replaceRow(current.careGoals, key, { notes }),
                }))
              }
            />
            {canWrite ? (
              <Action
                label={`Remover meta ${index + 1}`}
                size="sm"
                variant="danger"
                disabled={disabled}
                onPress={() =>
                  edit((current) => ({
                    ...current,
                    careGoals: current.careGoals.filter((row) => row.key !== key),
                  }))
                }
              />
            ) : null}
          </ProfileEntry>
        ))}
      </Collection>
      {canWrite ? (
        <Section title="Salvar perfil">
          {failure ? <Message error>{failure}</Message> : null}
          {notice ? <Banner tone="success">{notice}</Banner> : null}
          {change.error ? <Message error>{change.error.message}</Message> : null}
          <ActionRow>
            <Action
              label="Revisar e salvar perfil"
              disabled={!changed || disabled}
              onPress={prepareReview}
            />
            {draft ? (
              <Action
                label={stale ? "Recarregar perfil" : "Descartar alterações"}
                variant="secondary"
                disabled={busy}
                onPress={discard}
              />
            ) : null}
          </ActionRow>
          {changed ? (
            <Message>As alterações serão gravadas somente após a confirmação.</Message>
          ) : null}
          {profile.archivedAt ? (
            <Action
              label="Restaurar cadastro"
              secondary
              disabled={busy || changed}
              onPress={() => restore.mutate()}
            />
          ) : (
            <Action
              label={archiving ? "Cancelar arquivamento" : "Arquivar cadastro"}
              secondary
              disabled={busy || changed}
              onPress={() => setArchiving(!archiving)}
            />
          )}
          {archiving && !profile.archivedAt ? (
            <>
              <Field
                label="Motivo do arquivamento"
                value={reason}
                editable={!busy}
                onChangeText={setReason}
              />
              <Action
                label="Confirmar arquivamento"
                disabled={busy || changed || reason.trim().length < 3}
                onPress={() => archive.mutate()}
              />
            </>
          ) : null}
          {archive.error ? <Message error>{formatUserError(archive.error)}</Message> : null}
          {restore.error ? <Message error>{formatUserError(restore.error)}</Message> : null}
        </Section>
      ) : null}
      {review ? (
        <Dialog
          title="Revisar alterações do perfil"
          subtitle={patient.fullName}
          onClose={() => {
            if (!change.isPending) setReview(null);
          }}
          footer={
            <ActionRow>
              <Action
                label="Voltar à edição"
                variant="secondary"
                disabled={change.isPending}
                onPress={() => setReview(null)}
              />
              <Action
                label="Confirmar e salvar"
                loading={change.isPending}
                disabled={disabled || review.expectedUpdatedAt !== profile.updatedAt}
                onPress={() => change.mutate({ input: review, epoch: hub.http.accessEpoch() })}
              />
            </ActionRow>
          }
        >
          {stale ? (
            <Banner tone="warning">
              O perfil foi alterado. Feche a revisão e recarregue antes de salvar.
            </Banner>
          ) : null}
          <ReviewProfile profile={profile} input={review} />
          {change.error ? <Message error>{change.error.message}</Message> : null}
        </Dialog>
      ) : null}
    </>
  );
}
