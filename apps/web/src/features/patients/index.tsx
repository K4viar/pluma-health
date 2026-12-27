import type { PatientGroup } from "@pluma/contracts/clinical/workspace-ops";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { Dialog, Skeleton } from "@pluma/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Upload, UserRoundPlus } from "lucide-react";
import { useState } from "react";
import { ListSkeleton, UpdatingNotice } from "../../components/page-skeleton";
import { Button, Field, Textarea } from "../../components/ui/primitives";
import { getSession, queryKeys } from "../../lib/api";
import { workspaceApi } from "../../lib/api/workspace-ops";
import { PatientDirectory } from "./patient-directory";
import { PatientFilters } from "./patient-filters";
import { GroupEditor, GroupMembershipDialog } from "./patient-groups";
import { PatientImportDialog } from "./patient-import-dialog";
import { RegistrationDrawer } from "./registration-drawer";
import { usePatientDirectory } from "./use-patient-directory";

export function PatientsPage({ newPatient }: { newPatient?: boolean } = {}) {
  const [register, setRegister] = useState(false);
  const [importing, setImporting] = useState(false);
  const [groupEditor, setGroupEditor] = useState<PatientGroup | "new" | null>(null);
  const [membership, setMembership] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; name: string } | null>(null);
  const [archiveReason, setArchiveReason] = useState("");
  const [archived, setArchived] = useState<{ id: string; name: string } | null>(null);
  const navigate = useNavigate();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const role = session.data?.user?.role ?? "viewer";
  const canWrite = roleHasPermission(role, "patients:write");
  const canReadClinical = roleHasPermission(role, "records:read");
  const canWriteClinical = roleHasPermission(role, "clinical:write");

  const directory = usePatientDirectory({ canReadGroups: canReadClinical });
  const { groups, refreshPatients, setGroupId, setOffset, total } = directory;

  const archive = useMutation({
    mutationFn: ({ id }: { id: string; name: string }) =>
      workspaceApi.archive(id, archiveReason.trim()),
    onSuccess: async (_, target) => {
      setArchiveTarget(null);
      setArchived(target);
      setSelected((previous) => previous.filter((id) => id !== target.id));
      setOffset(0);
      await refreshPatients();
    },
  });
  const restore = useMutation({
    mutationFn: (id: string) => workspaceApi.restore("patient", id),
    onSuccess: async () => {
      setArchived(null);
      await refreshPatients();
    },
  });
  const openPatient = (patientId: string) =>
    navigate({ to: "/patients/$patientId", params: { patientId } });
  const closeRegistration = () => {
    setRegister(false);
    if (newPatient) void navigate({ to: "/patients", search: {}, replace: true });
  };

  return (
    <div className="grid w-full gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div>
            <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
              Pacientes
            </h1>
            <p className="flex min-h-5 items-center gap-2 text-sm text-clinical-muted">
              {directory.patientsQuery.isPending ? (
                <Skeleton className="h-4 w-24" />
              ) : directory.patientsQuery.isError && !directory.patientsQuery.data ? (
                <span>Não foi possível carregar a lista.</span>
              ) : (
                <span>
                  {total} {total === 1 ? "paciente" : "pacientes"}
                </span>
              )}
              {directory.patientsQuery.isFetching && !directory.patientsQuery.isPending ? (
                <UpdatingNotice />
              ) : null}
            </p>
          </div>
        </div>
        {canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => setImporting(true)}>
              <Upload size={16} aria-hidden="true" />
              Importar pacientes
            </Button>
            <Button onClick={() => setRegister(true)}>
              <UserRoundPlus size={17} />
              Novo paciente
            </Button>
          </div>
        )}
      </header>

      <PatientFilters
        directory={directory}
        canReadGroups={canReadClinical}
        canWrite={canWriteClinical}
        setGroupEditor={setGroupEditor}
      />
      {directory.patientsQuery.isPending ? (
        <section
          aria-label="Lista de pacientes"
          className="rounded-2xl border border-clinical-border bg-clinical-surface px-5"
        >
          <ListSkeleton rows={6} />
        </section>
      ) : (
        <div aria-busy={directory.patientsQuery.isFetching || undefined}>
          <PatientDirectory
            directory={directory}
            canWrite={canWriteClinical}
            selected={selected}
            setSelected={setSelected}
            setMembership={setMembership}
            openPatient={openPatient}
            openArchive={(target) => {
              setArchiveReason("");
              archive.reset();
              setArchiveTarget(target);
            }}
          />
        </div>
      )}

      {canWrite && importing && (
        <PatientImportDialog
          onClose={() => setImporting(false)}
          onImported={() => refreshPatients()}
        />
      )}
      {canWrite && (register || newPatient) && (
        <RegistrationDrawer
          onClose={closeRegistration}
          onCreated={({ id }) => {
            setRegister(false);
            void refreshPatients();
            void openPatient(id);
          }}
          onRegistered={() => void refreshPatients()}
        />
      )}
      {groupEditor && (
        <GroupEditor
          group={groupEditor === "new" ? null : groupEditor}
          onClose={() => setGroupEditor(null)}
          onSaved={(id) => {
            const created = groupEditor === "new";
            setGroupEditor(null);
            // A brand-new group is empty: filtering to it makes the list
            // "disappear". Only follow the filter when editing a group.
            if (!created && id) {
              setGroupId(id);
              setOffset(0);
            }
          }}
        />
      )}
      {membership.length > 0 && (
        <GroupMembershipDialog
          patientIds={membership}
          groups={groups}
          onClose={() => setMembership([])}
        />
      )}
      {archiveTarget && (
        <Dialog
          open
          title="Enviar paciente para a lixeira"
          onClose={() => {
            if (!archive.isPending) setArchiveTarget(null);
          }}
        >
          <form
            className="grid gap-4 p-5"
            onSubmit={(event) => {
              event.preventDefault();
              archive.mutate(archiveTarget);
            }}
          >
            <p className="text-sm text-clinical-muted">
              {archiveTarget.name} sairá da lista de pacientes. Você poderá restaurar o cadastro
              pela lixeira.
            </p>
            <Field label="Motivo">
              <Textarea
                required
                minLength={3}
                maxLength={500}
                value={archiveReason}
                onChange={(event) => setArchiveReason(event.target.value)}
              />
            </Field>
            {archive.error && <p role="alert">{archive.error.message}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={archive.isPending}
                onClick={() => setArchiveTarget(null)}
              >
                Cancelar
              </Button>
              <Button
                variant="danger"
                type="submit"
                disabled={archive.isPending || archiveReason.trim().length < 3}
              >
                Enviar para lixeira
              </Button>
            </div>
          </form>
        </Dialog>
      )}
      {archived && (
        <div className="fixed inset-x-3 bottom-3 z-30 mx-auto max-w-lg rounded-xl border border-clinical-border bg-clinical-surface-elevated p-4 shadow-lg">
          <output className="block text-sm font-semibold">
            Paciente enviado à lixeira: {archived.name}.
          </output>
          {restore.error && <p role="alert">{restore.error.message}</p>}
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              disabled={restore.isPending}
              onClick={() => restore.mutate(archived.id)}
            >
              Desfazer
            </Button>
            <a
              href="/settings/trash"
              className="rounded px-2 text-sm text-clinical-primary underline focus-visible:outline-2"
            >
              Ver lixeira
            </a>
            <Button variant="ghost" onClick={() => setArchived(null)}>
              Dispensar
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
