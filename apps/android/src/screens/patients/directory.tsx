import { invalidatePatientDirectory, patientDirectoryPrefix } from "../../directory-query";
import {
  createPatientInputSchema,
  isValidCpf,
  type CreatePatientInput,
  type Patient,
} from "@pluma/contracts/patient";
import { formatCpf, pagePatientGroups } from "@pluma/shared/patient-display";
import { NativePatientSearchResultSchema } from "@pluma/contracts/native-patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  patientCompletenessSummarySchema,
  patientGroupSchema,
  type PatientGroup,
} from "@pluma/contracts/clinical/workspace-ops";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useDeferredValue, useMemo, useState } from "react";
import { View } from "react-native";
import type { ScreenProps } from "../../navigation";
import {
  Action,
  EmptyState,
  Badge,
  Dialog,
  SelectField,
  Field,
  FilterChip,
  ListScreen,
  Message,
  Screen,
  SearchField,
  Section,
} from "../../ui";
import { DateField } from "../../date-field";
import { Load, Row } from "../controls";
import { PatientImportDialog } from "./import";

const sexes = [
  ["female", "Feminino"],
  ["male", "Masculino"],
  ["intersex", "Intersexo"],
  ["other", "Outro"],
  ["unknown", "Desconhecido"],
  ["not_disclosed", "Não informado"],
] satisfies ReadonlyArray<readonly [CreatePatientInput["sexGender"], string]>;

const demographicFields = [
  ["fullName", "Nome completo"],
  ["documentId", "CPF"],
  ["dateOfBirth", "Nascimento"],
  ["phone", "Telefone"],
  ["email", "E-mail"],
  ["address", "Endereço"],
  ["notes", "Observações cadastrais"],
] as const;

export const patientGroupsSchema = Schema.Struct({ groups: Schema.Array(patientGroupSchema) });
export const patientGroupResponseSchema = Schema.Struct({ group: patientGroupSchema });

export function PatientDemographics({
  initial,
  editable,
  canEditNotes = true,
  save,
  onSaved,
}: {
  initial?: Patient;
  editable: boolean;
  canEditNotes?: boolean;
  save: (value: CreatePatientInput) => Promise<{ patient: Patient }>;
  onSaved: (patient: Patient) => void;
}) {
  const [form, setForm] = useState(() => ({
    fullName: initial?.fullName ?? "",
    documentId: initial?.documentId ?? "",
    dateOfBirth: initial?.dateOfBirth ?? "",
    sexGender: initial?.sexGender ?? "not_disclosed",
    phone: initial?.phone ?? "",
    email: initial?.email ?? "",
    address: initial?.address ?? "",
    notes: canEditNotes ? (initial?.notes ?? "") : "",
  }));
  const visibleFields = canEditNotes
    ? demographicFields
    : demographicFields.filter(([key]) => key !== "notes");
  const saving = useMutation({
    mutationFn: async () => {
      const result = Schema.decodeUnknownResult(createPatientInputSchema)({
        ...form,
        notes: canEditNotes ? form.notes : "",
        fullName: form.fullName.trim(),
      });
      if (result._tag === "Failure") throw new Error("Confira o nome, o CPF, a data e o e-mail.");
      return save(result.success);
    },
    onSuccess: ({ patient }) => onSaved(patient),
  });
  return (
    <>
      {visibleFields.map(([key, label]) =>
        key === "dateOfBirth" ? (
          <DateField
            key={key}
            label={label}
            value={form[key]}
            disabled={!editable || saving.isPending}
            clearable={false}
            onChangeText={(value) => setForm((old) => ({ ...old, [key]: value }))}
          />
        ) : (
          <Field
            key={key}
            label={label}
            value={form[key]}
            editable={editable && !saving.isPending}
            keyboardType={
              key === "documentId" ? "number-pad" : key === "email" ? "email-address" : "default"
            }
            onChangeText={(value) => setForm((old) => ({ ...old, [key]: value }))}
          />
        ),
      )}
      {editable ? (
        <>
          <SelectField
            label="Sexo cadastrado"
            options={sexes}
            value={form.sexGender}
            disabled={saving.isPending}
            onChange={(value) => setForm((old) => ({ ...old, sexGender: value }))}
          />

          <Action
            label={
              saving.isPending
                ? initial
                  ? "Salvando cadastro…"
                  : "Cadastrando paciente…"
                : initial
                  ? "Salvar cadastro"
                  : "Cadastrar paciente"
            }
            loading={saving.isPending}
            disabled={
              saving.isPending ||
              !isValidCpf(form.documentId) ||
              form.fullName.trim().length < 2 ||
              !form.dateOfBirth
            }
            onPress={() => saving.mutate()}
          />
        </>
      ) : (
        <Message>{sexes.find(([key]) => key === form.sexGender)?.[1]}</Message>
      )}
      {editable &&
        !saving.isPending &&
        (!isValidCpf(form.documentId) || form.fullName.trim().length < 2 || !form.dateOfBirth) && (
          <Message muted>Confira nome, CPF válido e data de nascimento para salvar.</Message>
        )}
      {saving.error && <Message error>{saving.error.message}</Message>}
    </>
  );
}

export function PatientDirectory({
  hub,
  user,
  open,
  startNew,
}: ScreenProps & { startNew?: boolean }) {
  const queryClient = useQueryClient();
  const canReadPatients = roleHasPermission(user.role, "patients:read");
  const canReadGroups = roleHasPermission(user.role, "records:read");
  const canWrite = roleHasPermission(user.role, "patients:write");
  const canManageGroups = roleHasPermission(user.role, "clinical:write");
  const [searchText, setSearch] = useState("");
  const search = useDeferredValue(searchText);
  const [registering, setRegistering] = useState(Boolean(startNew && canWrite));
  const [importing, setImporting] = useState(false);
  const [groupEditing, setGroupEditing] = useState<PatientGroup | "new" | null>(null);
  const [groupColor, setGroupColor] = useState("sage");
  const [groupDescription, setGroupDescription] = useState("");
  const [missing, setMissing] = useState<"birth" | "address" | "phone" | "email">();
  const [groupName, setGroupName] = useState("");
  const [groupId, setGroupId] = useState<string>();
  const [order, setOrder] = useState<"recent" | "name">("recent");
  const [limit, setLimit] = useState(25);
  const groups = useQuery({
    queryKey: ["patient-groups"],
    enabled: canReadGroups,
    queryFn: () => hub.request("/api/patient-groups", patientGroupsSchema),
  });
  const patients = useQuery({
    queryKey: [...patientDirectoryPrefix, search, groupId, order, missing, limit],
    enabled: canReadPatients,
    queryFn: ({ signal }) =>
      hub.request(
        "/api/patient-directory/search",
        NativePatientSearchResultSchema.pipe(
          Schema.fieldsAssign({
            completeness: Schema.optionalKey(patientCompletenessSummarySchema),
          }),
        ),
        {
          method: "POST",
          signal,
          body: {
            search: search.trim(),
            groupId,
            missing,
            order,
            includeCompleteness: true,
            limit,
            offset: 0,
          },
        },
      ),
  });
  const memberships = useMemo(
    () => pagePatientGroups(patients.data?.patients, groups.data?.groups),
    [patients.data?.patients, groups.data?.groups],
  );
  const counts = patients.data?.completeness;
  const addGroup = useMutation({
    mutationFn: () =>
      hub.request(
        groupEditing && groupEditing !== "new"
          ? `/api/patient-groups/${encodeURIComponent(groupEditing.id)}`
          : "/api/patient-groups",
        patientGroupResponseSchema,
        {
          method: groupEditing && groupEditing !== "new" ? "PATCH" : "POST",
          body: { name: groupName.trim(), color: groupColor, description: groupDescription },
        },
      ),
    onSuccess: async ({ group }) => {
      setGroupName("");
      setGroupId(group.id);
      setLimit(25);
      await queryClient.invalidateQueries({ queryKey: ["patient-groups"] });
      await invalidatePatientDirectory(queryClient);
    },
  });
  if (!canReadPatients)
    return (
      <Screen title="Pacientes" hideTitle>
        <Message error>Acesso indisponível.</Message>
      </Screen>
    );

  const total = patients.data?.total;
  const rows = patients.data?.patients ?? [];
  const hasFilters = Boolean(search.trim() || groupId || missing);
  const showDirectoryControls = total === undefined || total > 0 || hasFilters;
  return (
    <ListScreen
      title="Pacientes"
      hideTitle
      icon="users"
      subtitle={
        total === undefined ? undefined : `${total} ${total === 1 ? "paciente" : "pacientes"}`
      }
      action={
        canWrite ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Action
              secondary
              icon="file-text"
              label="Importar pacientes"
              onPress={() => setImporting(true)}
            />
            <Action icon="user-plus" label="Novo paciente" onPress={() => setRegistering(true)} />
          </View>
        ) : undefined
      }
      header={
        <>
          {importing && canWrite && (
            <PatientImportDialog
              hub={hub}
              canEditNotes={canManageGroups}
              onClose={() => setImporting(false)}
              onImported={() => invalidatePatientDirectory(queryClient)}
            />
          )}
          {registering && canWrite && (
            <Dialog title="Novo paciente" onClose={() => setRegistering(false)}>
              <PatientDemographics
                editable
                canEditNotes={canManageGroups}
                save={hub.patients.createPatient}
                onSaved={(patient) => {
                  void invalidatePatientDirectory(queryClient);
                  setRegistering(false);
                  open({ name: "chart", patientId: patient.id });
                }}
              />

              <Action secondary label="Cancelar" onPress={() => setRegistering(false)} />
            </Dialog>
          )}
          <Section>
            <SearchField
              label="Buscar paciente"
              placeholder="Buscar paciente…"
              value={searchText}
              maxLength={120}
              onChangeText={(value) => {
                setSearch(value);
                setLimit(25);
              }}
            />

            {showDirectoryControls ? (
              <>
                <SelectField
                  label="Ordenar pacientes"
                  options={[
                    ["recent", "Mais recentes primeiro"],
                    ["name", "Nome A–Z"],
                  ]}
                  value={order}
                  onChange={(next) => {
                    setOrder(next);
                    setLimit(25);
                  }}
                />

                {canReadGroups ? (
                  <>
                    {groups.error && <Message error>{groups.error.message}</Message>}
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      <FilterChip
                        label="Todos os grupos"
                        active={!groupId}
                        onPress={() => {
                          setGroupId(undefined);
                          setLimit(25);
                        }}
                      />

                      {groups.data?.groups.map((group) => (
                        <FilterChip
                          key={group.id}
                          label={group.name}
                          active={group.id === groupId}
                          onPress={() => {
                            setGroupId(group.id);
                            setLimit(25);
                          }}
                        />
                      ))}
                      {canManageGroups && (
                        <Action
                          size="sm"
                          variant="ghost"
                          icon="plus"
                          label="Novo grupo"
                          onPress={() => {
                            setGroupName("");
                            setGroupColor("sage");
                            setGroupDescription("");
                            setGroupEditing("new");
                          }}
                        />
                      )}
                      {canManageGroups &&
                      groupId &&
                      groups.data?.groups.find((group) => group.id === groupId) ? (
                        <Action
                          size="sm"
                          variant="secondary"
                          label="Editar grupo"
                          onPress={() => {
                            const group = groups.data?.groups.find((g) => g.id === groupId);
                            if (group) {
                              setGroupName(group.name);
                              setGroupColor(group.color);
                              setGroupDescription(group.description);
                              setGroupEditing(group);
                            }
                          }}
                        />
                      ) : null}
                    </View>
                  </>
                ) : null}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {(
                    [
                      ["birth", "Sem nascimento"],
                      ["address", "Sem endereço"],
                      ["phone", "Sem telefone"],
                      ["email", "Sem e-mail"],
                    ] as const
                  ).map(([field, label]) => (
                    <FilterChip
                      key={field}
                      label={label}
                      {...(counts ? { count: counts[field] } : {})}
                      active={missing === field}
                      onPress={() => {
                        if (counts) {
                          setMissing(missing === field ? undefined : field);
                          setLimit(25);
                        }
                      }}
                    />
                  ))}
                </View>
              </>
            ) : null}
            {canManageGroups && groupEditing && (
              <Dialog
                title={groupEditing === "new" ? "Novo grupo" : "Editar grupo"}
                onClose={() => setGroupEditing(null)}
              >
                <Field
                  label="Nome do grupo"
                  value={groupName}
                  onChangeText={setGroupName}
                  maxLength={120}
                />

                <Field
                  label="Descrição"
                  value={groupDescription}
                  onChangeText={setGroupDescription}
                  maxLength={300}
                />

                <Action
                  label="Salvar grupo"
                  disabled={!groupName.trim() || addGroup.isPending}
                  loading={addGroup.isPending}
                  onPress={() =>
                    addGroup.mutate(undefined, { onSuccess: () => setGroupEditing(null) })
                  }
                />

                {addGroup.error && <Message error>{addGroup.error.message}</Message>}
                <Action label="Cancelar" secondary onPress={() => setGroupEditing(null)} />
              </Dialog>
            )}
          </Section>
        </>
      }
      listTitle="Lista de pacientes"
      data={patients.isSuccess ? rows : []}
      extraData={memberships}
      keyExtractor={(patient) => patient.id}
      renderItem={({ item: patient, last }) => {
        const patientGroups = memberships.get(patient.id);
        return (
          <Row
            title={patient.fullName}
            avatar={patient.fullName}
            detail={[
              patient.dateOfBirth
                ? `Nascimento: ${patient.dateOfBirth.split("-").toReversed().join("/")}`
                : "Nascimento não informado",
              patient.documentId ? `CPF ${formatCpf(patient.documentId)}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            badge={
              patientGroups?.length ? (
                <View style={{ gap: 4, alignItems: "flex-end" }}>
                  {patientGroups.map((g) => (
                    <Badge key={g.id} tone="slate">
                      {g.name}
                    </Badge>
                  ))}
                </View>
              ) : undefined
            }
            last={last}
            onPress={() => open({ name: "chart", patientId: patient.id })}
          />
        );
      }}
      listBody={
        <Load query={patients}>
          {() => (
            <EmptyState
              icon="users"
              title={hasFilters ? "Nenhum paciente encontrado" : "Nenhum paciente cadastrado"}
            >
              {hasFilters
                ? "Revise os filtros ou cadastre um paciente."
                : "Cadastre o primeiro paciente para começar."}
            </EmptyState>
          )}
        </Load>
      }
      listFooter={
        total !== undefined && rows.length < total ? (
          <Action
            secondary
            label={`Mostrar mais pacientes (${rows.length} de ${total})`}
            onPress={() => setLimit(limit + 25)}
          />
        ) : undefined
      }
    />
  );
}
