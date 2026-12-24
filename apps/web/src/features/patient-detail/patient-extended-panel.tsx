import { invalidateWorkspaceKey } from "../../lib/invalidate-directory";
import type {
  PatientExtendedProfile,
  UpsertPatientExtendedProfileInput,
} from "@pluma/contracts/clinical/workspace-ops";
import { newId } from "@pluma/shared/ids";
import { Dialog, keyedJsonItems, useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus, X } from "lucide-react";
import { useState } from "react";
import { useConfirmDialog } from "../../components/confirm-dialog";
import { PanelSkeleton } from "../../components/page-skeleton";
import {
  Button,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { queryKeys, updatePatient } from "../../lib/api";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import { GroupMembershipDialog } from "../patients/patient-groups";
import type { Patient } from "./types";

const contactLabels = { phone: "Telefone", email: "E-mail", address: "Endereço" };
type Contact = keyof typeof contactLabels;
const contactFields = ["phone", "email", "address"] as const;

export function PatientExtendedPanel({
  patient,
  canWrite,
}: {
  patient: Patient;
  canWrite: boolean;
}) {
  const client = useQueryClient();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const { toast } = useToast();
  const [contact, setContact] = useState<Contact>();
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [acquisitionOpen, setAcquisitionOpen] = useState(false);
  const profileQuery = useQuery({
    queryKey: workspaceKey("profile", patient.id),
    queryFn: () => workspaceApi.getExtended(patient.id),
  });
  const groupsQuery = useQuery({
    queryKey: workspaceKey("groups"),
    queryFn: workspaceApi.listGroups,
  });
  const groups = groupsQuery.data?.groups ?? [];
  const assigned = groups.filter((group) => group.patientIds.includes(patient.id));
  const profile = profileQuery.data?.profile;
  const acquisitionLabel = profile
    ? [profile.acquisitionChannel, profile.acquisitionDetails].filter(Boolean).join(" · ")
    : "";
  const exportCase = useMutation({
    mutationFn: () => workspaceApi.exportCase(patient.id),
    onSuccess: (data) => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = "resumo-do-caso.json";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: "Resumo do caso exportado", tone: "success" });
    },
  });
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <Panel>
        <SectionHeader
          title="Perfil ampliado"
          action={
            canWrite && (
              <Button
                variant="secondary"
                disabled={exportCase.isPending}
                onClick={async () => {
                  if (
                    await confirm({
                      title: "Exportar resumo sem criptografia?",
                      description:
                        "O texto livre pode identificar o paciente. Revise o arquivo antes de compartilhá-lo.",
                      confirmLabel: "Exportar mesmo assim",
                      tone: "danger",
                    })
                  )
                    exportCase.mutate();
                }}
              >
                <Download size={16} />
                Exportar resumo do caso
              </Button>
            )
          }
        />
        {exportCase.error && (
          <p className="mb-3 text-sm" role="alert">
            {exportCase.error.message}
          </p>
        )}
        {profileQuery.error && (
          <div className="mb-3 text-sm" role="alert">
            {profileQuery.error.message}{" "}
            <Button variant="ghost" onClick={() => profileQuery.refetch()}>
              Tentar novamente
            </Button>
          </div>
        )}
        <div className="grid gap-2 sm:grid-cols-2">
          {contactFields.map((field) => (
            <div key={field} className="min-w-0 rounded-lg border border-clinical-border p-3">
              <p className="text-sm font-semibold">{contactLabels[field]}</p>
              <p className="mt-1 break-words text-sm text-clinical-muted">
                {patient[field] || "Não informado"}
              </p>
              {field === "phone" &&
                keyedJsonItems(profile?.additionalPhones ?? []).map(({ item: phone, key }) => (
                  <p key={key} className="text-sm text-clinical-muted">
                    {phone.countryCode} {phone.number}
                    {phone.note && ` · ${phone.note}`}
                  </p>
                ))}
              {canWrite && (
                <Button variant="ghost" className="mt-1" onClick={() => setContact(field)}>
                  {patient[field] ? "Editar" : "Adicionar"}{" "}
                  {contactLabels[field].toLocaleLowerCase("pt-BR")}
                </Button>
              )}
            </div>
          ))}
          <div className="rounded-lg border border-clinical-border p-3">
            <p className="text-sm font-semibold">Como conheceu</p>
            {profileQuery.isPending ? (
              <PanelSkeleton rows={1} label="Carregando perfil" />
            ) : (
              <p className="mt-1 break-words text-sm text-clinical-muted">
                {acquisitionLabel || "Não informado"}
              </p>
            )}
            {canWrite && (profile || profileQuery.isPending) && (
              <Button
                variant="ghost"
                className="mt-1"
                disabled={!profile}
                onClick={() => setAcquisitionOpen(true)}
              >
                Editar como conheceu
              </Button>
            )}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-clinical-border pt-3">
          <strong className="text-sm">Grupos</strong>
          {assigned.map((group) => (
            <span
              className="rounded-full bg-clinical-accent-surface px-2 py-1 text-xs"
              key={group.id}
            >
              {group.name}
            </span>
          ))}
          {!assigned.length && (
            <span className="text-sm text-clinical-muted">
              {groupsQuery.isError
                ? "Falha ao carregar grupos."
                : groupsQuery.isPending
                  ? "Carregando grupos…"
                  : "Nenhum grupo"}
            </span>
          )}
          {canWrite && groupsQuery.isSuccess && (
            <Button variant="ghost" onClick={() => setGroupsOpen(true)}>
              Editar grupos
            </Button>
          )}
        </div>
      </Panel>
      {profileQuery.isPending ? (
        <Panel>
          <PanelSkeleton rows={4} label="Carregando perfil ampliado" />
        </Panel>
      ) : profile ? (
        <ProfileSections profile={profile} canWrite={canWrite} />
      ) : null}
      {confirmDialog}
      {contact && (
        <ContactDialog
          patient={patient}
          field={contact}
          onClose={() => setContact(undefined)}
          onSaved={() => {
            void Promise.all([
              client.invalidateQueries({ queryKey: queryKeys.patient(patient.id) }),
              client.invalidateQueries({ queryKey: queryKeys.patientsRoot }),
              invalidateWorkspaceKey(client, workspaceKey("directory")),
            ]);
          }}
        />
      )}
      {groupsOpen && (
        <GroupMembershipDialog
          patientIds={[patient.id]}
          groups={groups}
          onClose={() => setGroupsOpen(false)}
        />
      )}
      {acquisitionOpen && profile && (
        <AcquisitionDialog profile={profile} onClose={() => setAcquisitionOpen(false)} />
      )}
    </div>
  );
}

function ContactDialog({
  patient,
  field,
  onClose,
  onSaved,
}: {
  patient: Patient;
  field: Contact;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(patient[field]);
  const { toast } = useToast();
  const [expectedUpdatedAt] = useState(patient.updatedAt);
  const save = useMutation({
    mutationFn: () => updatePatient(patient.id, { [field]: value.trim(), expectedUpdatedAt }),
    onSuccess: () => {
      toast({ title: "Contato atualizado", tone: "success" });
      onSaved();
      onClose();
    },
  });
  return (
    <Dialog
      open
      title={contactLabels[field]}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
    >
      <form
        className="grid gap-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <Field label={contactLabels[field]}>
          {field === "address" ? (
            <Textarea
              value={value}
              maxLength={500}
              onChange={(event) => setValue(event.target.value)}
            />
          ) : (
            <Input
              type={field === "phone" ? "tel" : "email"}
              maxLength={field === "phone" ? 80 : 254}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          )}
        </Field>
        {save.error && <p role="alert">{save.error.message}</p>}
        <Button type="submit" disabled={save.isPending}>
          Salvar
        </Button>
      </form>
    </Dialog>
  );
}

function useSaveProfile(profile: PatientExtendedProfile, onSaved?: () => void) {
  const client = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (input: UpsertPatientExtendedProfileInput) =>
      workspaceApi.saveExtended(profile.patientId, input),
    onSuccess: (result) => {
      client.setQueryData(workspaceKey("profile", profile.patientId), result);
      toast({ title: "Perfil clínico salvo", tone: "success" });
      onSaved?.();
    },
  });
}

function AcquisitionDialog({
  profile,
  onClose,
}: {
  profile: PatientExtendedProfile;
  onClose: () => void;
}) {
  const [expectedUpdatedAt] = useState(profile.updatedAt);
  const [channel, setChannel] = useState(profile.acquisitionChannel);
  const [details, setDetails] = useState(profile.acquisitionDetails);
  const save = useSaveProfile(profile, onClose);
  return (
    <Dialog
      open
      title="Como conheceu"
      onClose={() => {
        if (!save.isPending) onClose();
      }}
    >
      <form
        className="grid gap-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate({
            expectedUpdatedAt,
            acquisitionChannel: channel.trim(),
            acquisitionDetails: details.trim(),
          });
        }}
      >
        <Field label="Canal">
          <Input
            value={channel}
            maxLength={120}
            onChange={(event) => setChannel(event.target.value)}
          />
        </Field>
        <Field label="Detalhes">
          <Textarea
            value={details}
            maxLength={300}
            onChange={(event) => setDetails(event.target.value)}
          />
        </Field>
        {save.error && <p role="alert">{save.error.message}</p>}
        <Button type="submit" disabled={save.isPending}>
          Salvar
        </Button>
      </form>
    </Dialog>
  );
}

const goalLabels = { active: "Em andamento", achieved: "Atingida", paused: "Pausada" };

type CompanionRow = PatientExtendedProfile["companions"][number] & { rowId: string };
type ProfileDraftBase = Omit<PatientExtendedProfile, "companions"> & { companions: CompanionRow[] };

function ProfileSections({
  profile,
  canWrite,
}: {
  profile: PatientExtendedProfile;
  canWrite: boolean;
}) {
  type Fields = Pick<
    ProfileDraftBase,
    "familyHistory" | "consentNotes" | "companions" | "vaccines" | "careGoals"
  >;
  const [draft, setDraft] = useState<{
    base: ProfileDraftBase;
    changes: Partial<Fields>;
  } | null>(null);
  const { familyHistory, consentNotes, companions, vaccines, careGoals } = draft
    ? { ...draft.base, ...draft.changes }
    : {
        ...profile,
        companions: keyedJsonItems(profile.companions).map(({ item, key }) => ({
          rowId: key,
          name: item.name,
          relationship: item.relationship,
          phone: item.phone,
        })),
      };
  function edit<K extends keyof Fields>(field: K, value: Fields[K]) {
    setDraft((previous) => {
      const base = previous?.base ?? { ...profile, companions };
      const changes = { ...previous?.changes, [field]: value };
      if (base[field] === value) delete changes[field];
      return Object.keys(changes).length ? { base, changes } : null;
    });
  }
  const save = useSaveProfile(profile, () => setDraft(null));
  const stale = draft && draft.base.updatedAt !== profile.updatedAt;
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canWrite && draft && !stale)
          save.mutate({
            expectedUpdatedAt: draft.base.updatedAt,
            ...draft.changes,
            ...(draft.changes.companions && {
              companions: draft.changes.companions.map(({ name, relationship, phone }) => ({
                name,
                relationship,
                phone,
              })),
            }),
          });
      }}
    >
      <fieldset disabled={!canWrite || save.isPending} className="grid gap-4">
        <Panel>
          <SectionHeader title="Histórico familiar" />
          <Textarea
            aria-label="Histórico familiar"
            value={familyHistory}
            maxLength={4000}
            onChange={(event) => edit("familyHistory", event.target.value)}
          />
        </Panel>
        <Panel>
          <SectionHeader
            title="Vacinas"
            action={
              canWrite && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    edit("vaccines", [
                      ...vaccines,
                      { id: newId(), name: "", dose: "", administeredOn: null, notes: "" },
                    ])
                  }
                >
                  <Plus size={15} />
                  Adicionar vacina
                </Button>
              )
            }
          />
          {!vaccines.length && (
            <p className="text-sm text-clinical-muted">Nenhuma vacina registrada.</p>
          )}
          {vaccines.map((row, i) => (
            <div
              key={row.id}
              className="mb-3 grid gap-2 rounded-lg border border-clinical-border p-3 sm:grid-cols-2"
            >
              <Field label="Vacina">
                <Input
                  required
                  maxLength={160}
                  value={row.name}
                  onChange={(event) =>
                    edit("vaccines", replaceAt(vaccines, i, { name: event.target.value }))
                  }
                />
              </Field>
              <Field label="Dose">
                <Input
                  maxLength={80}
                  value={row.dose}
                  onChange={(event) =>
                    edit("vaccines", replaceAt(vaccines, i, { dose: event.target.value }))
                  }
                />
              </Field>
              <Field label="Data">
                <Input
                  type="date"
                  value={row.administeredOn ?? ""}
                  onChange={(event) =>
                    edit(
                      "vaccines",
                      replaceAt(vaccines, i, { administeredOn: event.target.value || null }),
                    )
                  }
                />
              </Field>
              <Field label="Observações">
                <Input
                  maxLength={300}
                  value={row.notes}
                  onChange={(event) =>
                    edit("vaccines", replaceAt(vaccines, i, { notes: event.target.value }))
                  }
                />
              </Field>
              {canWrite && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    edit(
                      "vaccines",
                      vaccines.filter((_, index) => index !== i),
                    )
                  }
                >
                  <X size={15} />
                  Remover vacina
                </Button>
              )}
            </div>
          ))}
        </Panel>
        <Panel>
          <SectionHeader
            title="Acompanhantes"
            action={
              canWrite && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    edit("companions", [
                      ...companions,
                      { rowId: newId(), name: "", relationship: "", phone: "" },
                    ])
                  }
                >
                  <Plus size={15} />
                  Adicionar acompanhante
                </Button>
              )
            }
          />
          {!companions.length && (
            <p className="text-sm text-clinical-muted">Nenhum acompanhante registrado.</p>
          )}
          {companions.map((row, i) => (
            <div
              key={row.rowId}
              className="mb-3 grid gap-2 rounded-lg border border-clinical-border p-3 sm:grid-cols-3"
            >
              <Field label="Nome">
                <Input
                  required
                  maxLength={160}
                  value={row.name}
                  onChange={(event) =>
                    edit("companions", replaceAt(companions, i, { name: event.target.value }))
                  }
                />
              </Field>
              <Field label="Vínculo">
                <Input
                  maxLength={80}
                  value={row.relationship}
                  onChange={(event) =>
                    edit(
                      "companions",
                      replaceAt(companions, i, { relationship: event.target.value }),
                    )
                  }
                />
              </Field>
              <Field label="Telefone">
                <Input
                  type="tel"
                  maxLength={40}
                  value={row.phone}
                  onChange={(event) =>
                    edit("companions", replaceAt(companions, i, { phone: event.target.value }))
                  }
                />
              </Field>
              {canWrite && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    edit(
                      "companions",
                      companions.filter((_, index) => index !== i),
                    )
                  }
                >
                  <X size={15} />
                  Remover acompanhante
                </Button>
              )}
            </div>
          ))}
        </Panel>
        <Panel>
          <SectionHeader
            title="Metas de cuidado"
            action={
              canWrite && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    edit("careGoals", [
                      ...careGoals,
                      { id: newId(), title: "", status: "active", targetDate: null, notes: "" },
                    ])
                  }
                >
                  <Plus size={15} />
                  Adicionar meta
                </Button>
              )
            }
          />
          {!careGoals.length && (
            <p className="text-sm text-clinical-muted">Nenhuma meta registrada.</p>
          )}
          {careGoals.map((row, i) => (
            <div
              key={row.id}
              className="mb-3 grid gap-2 rounded-lg border border-clinical-border p-3 sm:grid-cols-2"
            >
              <Field label="Meta">
                <Input
                  required
                  maxLength={200}
                  value={row.title}
                  onChange={(event) =>
                    edit("careGoals", replaceAt(careGoals, i, { title: event.target.value }))
                  }
                />
              </Field>
              <Field label="Situação">
                <Select
                  value={row.status}
                  onChange={(event) => {
                    const status = event.target.value;
                    if (status === "active" || status === "achieved" || status === "paused")
                      edit("careGoals", replaceAt(careGoals, i, { status }));
                  }}
                >
                  {Object.entries(goalLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Data-alvo">
                <Input
                  type="date"
                  value={row.targetDate ?? ""}
                  onChange={(event) =>
                    edit(
                      "careGoals",
                      replaceAt(careGoals, i, { targetDate: event.target.value || null }),
                    )
                  }
                />
              </Field>
              <Field label="Observações">
                <Input
                  maxLength={500}
                  value={row.notes}
                  onChange={(event) =>
                    edit("careGoals", replaceAt(careGoals, i, { notes: event.target.value }))
                  }
                />
              </Field>
              {canWrite && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    edit(
                      "careGoals",
                      careGoals.filter((_, index) => index !== i),
                    )
                  }
                >
                  <X size={15} />
                  Remover meta
                </Button>
              )}
            </div>
          ))}
        </Panel>
        <Panel>
          <SectionHeader title="Consentimentos" />
          <Textarea
            aria-label="Consentimentos"
            value={consentNotes}
            maxLength={2000}
            onChange={(event) => edit("consentNotes", event.target.value)}
          />
        </Panel>
      </fieldset>
      {stale && (
        <output className="block">
          O perfil mudou em outra sessão. Copie as alterações que deseja manter antes de recarregar.{" "}
          <Button type="button" variant="secondary" onClick={() => setDraft(null)}>
            Recarregar perfil
          </Button>
        </output>
      )}
      {save.error && <p role="alert">{save.error.message}</p>}
      {canWrite && (
        <Button
          type="submit"
          className="justify-self-start"
          disabled={!draft || Boolean(stale) || save.isPending}
        >
          Salvar perfil clínico
        </Button>
      )}
    </form>
  );
}

function replaceAt<T>(items: T[], index: number, patch: Partial<T>) {
  return items.map((item, i) => (index === i ? { ...item, ...patch } : item));
}
