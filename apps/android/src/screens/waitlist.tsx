import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { waitlistEntrySchema, type WaitlistEntry } from "@pluma/contracts/clinical/schedule";
import type { ScreenProps } from "../navigation";
import {
  Action,
  ActionRow,
  Badge,
  EmptyState,
  Field,
  Message,
  Section,
  type BadgeTone,
} from "../ui";
import { Load, Row, Save } from "./controls";

const endpoint = "/api/schedule/waitlist";
const deleted = Schema.Struct({ deleted: Schema.Literal(true) });
const statusMeta: Record<WaitlistEntry["status"], { label: string; tone: BadgeTone }> = {
  waiting: { label: "Aguardando", tone: "amber" },
  offered: { label: "Horário oferecido", tone: "blue" },
  booked: { label: "Agendado", tone: "green" },
  cancelled: { label: "Cancelado", tone: "red" },
};

export function WaitingList({
  hub,
  open,
  canWrite,
  book,
}: Pick<ScreenProps, "hub" | "open"> & { canWrite: boolean; book: (e: WaitlistEntry) => void }) {
  const items = useQuery({
    queryKey: ["waitlist"],
    queryFn: () => hub.request(endpoint, Schema.Array(waitlistEntrySchema)),
  });
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const [patient, select] = useState<{ id: string; fullName: string } | null>(null);
  const [period, setPeriod] = useState("Qualquer horário");
  const [notes, setNotes] = useState("");
  const matches = useQuery({
    queryKey: ["waiting-patient", search],
    queryFn: () => hub.patients.listPatients(search.trim(), { limit: 10 }),
    enabled: creating && !patient && search.trim().length >= 2,
  });
  return (
    <Section
      title="Lista de espera"
      icon="clock-3"
      action={
        canWrite ? (
          <Action
            size="sm"
            variant="secondary"
            icon={creating ? "x" : "plus"}
            label={creating ? "Fechar" : "Adicionar"}
            onPress={() => setCreating(!creating)}
          />
        ) : undefined
      }
    >
      {creating ? (
        <Section subtle title="Adicionar paciente à espera">
          <Field
            label="Buscar paciente por nome"
            placeholder="Digite o nome do paciente"
            value={patient?.fullName ?? search}
            onChangeText={(v) => {
              select(null);
              setSearch(v);
            }}
          />
          {!patient &&
            matches.data?.patients.map((p, index) => (
              <Row
                key={p.id}
                avatar={p.fullName}
                title={p.fullName}
                detail={p.dateOfBirth}
                last={index === matches.data.patients.length - 1}
                onPress={() => select(p)}
              />
            ))}
          <Field label="Período preferido" value={period} onChangeText={setPeriod} />
          <Field label="Observações" value={notes} onChangeText={setNotes} multiline />
          {patient ? (
            <Save
              icon="check"
              label="Incluir na lista"
              run={() =>
                hub.request(endpoint, waitlistEntrySchema, {
                  method: "POST",
                  body: {
                    patientId: patient.id,
                    patientName: patient.fullName,
                    preferredPeriod: period,
                    notes,
                  },
                })
              }
              done={() => {
                setCreating(false);
                select(null);
                setSearch("");
                setNotes("");
              }}
            />
          ) : null}
        </Section>
      ) : null}
      <Load query={items}>
        {(rows) =>
          rows.length ? (
            <View style={styles.list}>
              {rows.map((entry) => {
                const badge = statusMeta[entry.status];
                return (
                  <Section key={entry.id} subtle>
                    <Row
                      avatar={entry.patientName}
                      title={entry.patientName}
                      detail={
                        entry.status === "waiting"
                          ? `${entry.preferredPeriod} · Aguardando`
                          : entry.preferredPeriod
                      }
                      badge={
                        entry.status !== "waiting" ? (
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        ) : undefined
                      }
                      last
                      onPress={() => open({ name: "chart", patientId: entry.patientId })}
                    />
                    {entry.notes ? <Message muted>{entry.notes}</Message> : null}
                    {canWrite ? (
                      <ActionRow>
                        {entry.status === "waiting" ? (
                          <Save
                            size="sm"
                            variant="soft"
                            label="Ofertar horário"
                            run={() =>
                              hub.request(endpoint + "/" + entry.id, waitlistEntrySchema, {
                                method: "PATCH",
                                body: { status: "offered" },
                              })
                            }
                          />
                        ) : null}
                        {entry.status === "waiting" || entry.status === "offered" ? (
                          <Action
                            size="sm"
                            variant="secondary"
                            icon="calendar-plus"
                            label="Agendar"
                            onPress={() => book(entry)}
                          />
                        ) : null}
                        <Save
                          size="sm"
                          variant="danger"
                          icon="trash-2"
                          label="Remover da lista de espera"
                          confirm={"Remover " + entry.patientName + " da lista de espera?"}
                          run={() =>
                            hub.request(endpoint + "/" + entry.id, deleted, { method: "DELETE" })
                          }
                        />
                      </ActionRow>
                    ) : null}
                  </Section>
                );
              })}
            </View>
          ) : (
            <EmptyState icon="clock-3" title="Lista de espera vazia">
              Nenhum paciente aguardando encaixe no momento.
            </EmptyState>
          )
        }
      </Load>
    </Section>
  );
}

const styles = StyleSheet.create({
  list: { gap: 10 },
});
