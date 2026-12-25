import { CarePlanPanel } from "./care-plan-panel";
import type {
  PatientExtendedProfile,
  UpsertPatientExtendedProfileInput,
} from "@pluma/contracts/clinical/workspace-ops";
import { newId } from "@pluma/shared/ids";
import { Dialog, keyedJsonItems, useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "../../components/confirm-dialog";
import { DiscardConfirmation } from "../../components/discard-confirmation";
import { PanelSkeleton } from "../../components/page-skeleton";
import {
  Button,
  Field,
  Input,
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";
import { GroupMembershipDialog } from "../patients/patient-groups";
import type { Patient } from "./types";

export function PatientExtendedPanel({
  patient,
  canWrite,
}: {
  patient: Patient;
  canWrite: boolean;
}) {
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
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <Panel>
        <SectionHeader title="Perfil ampliado" />
        <p className="mb-3 text-sm text-clinical-muted">
          Telefone, e-mail e endereço são editados no cadastro acima. Exportações ficam no menu do
          cabeçalho do prontuário.
        </p>
        {profileQuery.error && (
          <div className="mb-3 text-sm" role="alert">
            {profileQuery.error.message}{" "}
            <Button variant="ghost" onClick={() => profileQuery.refetch()}>
              Tentar novamente
            </Button>
          </div>
        )}
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <strong className="text-sm">Como conheceu</strong>
            {profileQuery.isPending ? (
              <PanelSkeleton rows={1} label="Carregando perfil" />
            ) : (
              <span className="break-words text-sm text-clinical-muted">
                {acquisitionLabel || "Não informado"}
              </span>
            )}
            {canWrite && (profile || profileQuery.isPending) && (
              <Button variant="ghost" disabled={!profile} onClick={() => setAcquisitionOpen(true)}>
                Editar como conheceu
              </Button>
            )}
          </div>
          {keyedJsonItems(profile?.additionalPhones ?? []).length ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <strong className="text-sm">Telefones adicionais</strong>
              {keyedJsonItems(profile?.additionalPhones ?? []).map(({ item: phone, key }) => (
                <span key={key} className="text-sm text-clinical-muted">
                  {phone.countryCode} {phone.number}
                  {phone.note && ` · ${phone.note}`}
                </span>
              ))}
            </div>
          ) : null}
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
        <>
          <CarePlanPanel key={patient.id} patientId={patient.id} canWrite={canWrite} />
          <ProfileSections profile={profile} canWrite={canWrite} />
        </>
      ) : null}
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
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const dirty = channel !== profile.acquisitionChannel || details !== profile.acquisitionDetails;
  if (confirmingDiscard)
    return (
      <Dialog open title="Como conheceu" onClose={() => setConfirmingDiscard(false)}>
        <div className="p-5">
          <DiscardConfirmation
            description="As alterações em \u201cComo conheceu\u201d ainda não foram salvas e serão perdidas."
            onContinue={() => setConfirmingDiscard(false)}
            onDiscard={onClose}
          />
        </div>
      </Dialog>
    );
  return (
    <Dialog
      open
      title="Como conheceu"
      onClose={() => {
        if (save.isPending) return;
        if (dirty) setConfirmingDiscard(true);
        else onClose();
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
          Salvar como conheceu
        </Button>
      </form>
    </Dialog>
  );
}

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
    "familyHistory" | "consentNotes" | "companions" | "vaccines"
  >;
  const [draft, setDraft] = useState<{
    base: ProfileDraftBase;
    changes: Partial<Fields>;
  } | null>(null);
  const { familyHistory, consentNotes, companions, vaccines } = draft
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
  const blocker = useBlocker({
    shouldBlockFn: () => canWrite && Boolean(draft),
    enableBeforeUnload: () => canWrite && Boolean(draft),
    withResolver: true,
  });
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
                  lang="pt-BR"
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
            Descartar alterações e recarregar perfil
          </Button>
        </output>
      )}
      {save.error && <p role="alert">{save.error.message}</p>}
      {canWrite && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={!draft || Boolean(stale) || save.isPending}>
            {save.isPending ? "Salvando perfil clínico..." : "Salvar perfil clínico"}
          </Button>
          <span className="text-sm text-clinical-muted">
            Salva histórico familiar, vacinas, acompanhantes, metas e consentimentos.
          </span>
        </div>
      )}
      <ConfirmDialog
        open={blocker.status === "blocked"}
        title="Descartar alterações do perfil clínico?"
        description="Há alterações no perfil clínico que ainda não foram salvas."
        confirmLabel="Descartar"
        tone="danger"
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      />
    </form>
  );
}

function replaceAt<T>(items: T[], index: number, patch: Partial<T>) {
  return items.map((item, i) => (index === i ? { ...item, ...patch } : item));
}
