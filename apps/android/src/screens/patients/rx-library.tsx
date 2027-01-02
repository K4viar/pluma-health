import type { RxProtocol } from "@pluma/contracts/rx/protocol";
import {
  filterRxCatalog,
  parsePediatricFields,
  pediatricFields,
  pediatricModes,
  pediatricResultText,
  pediatricRules,
  rxAuditLabel,
  rxSettingLabel,
  rxSettings,
  rxSpecialties,
} from "@pluma/client-runtime/rx-library";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Action, Divider, Field, Message, Section, SelectField } from "../../ui";
import type { PatientPanelProps } from "./types";
import { Skeleton } from "../../skeleton";
import { ClinicalReviewSection } from "./clinical-review-section";

const emptyCatalog: readonly RxProtocol[] = [];

export function RxLibrary(
  props: Pick<PatientPanelProps, "hub" | "patient" | "encounter" | "canWrite">,
) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.stack}>
      <Action
        secondary
        label={open ? "Fechar biblioteca de prescrições" : "Biblioteca de prescrições"}
        onPress={() => setOpen(!open)}
      />
      {open ? <Catalog {...props} /> : null}
    </View>
  );
}

function Catalog(props: Pick<PatientPanelProps, "hub" | "patient" | "encounter" | "canWrite">) {
  const { hub, canWrite } = props;
  const catalog = useQuery({ queryKey: ["rx-catalog"], queryFn: hub.prescriptions.listRxCatalog });
  const [setting, setSetting] = useState<(typeof rxSettings)[number][0]>("");
  const [specialty, setSpecialty] = useState("");
  const [query, setQuery] = useState("");
  const [drug, setDrug] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const all = catalog.data?.protocols ?? emptyCatalog;
  const matches = filterRxCatalog(all, { setting, specialty, query, drug });
  const selected = matches.find(({ protocolId }) => protocolId === selectedId);

  return (
    <View style={styles.catalog}>
      <Divider />
      <Field label="Buscar protocolo" value={query} onChangeText={setQuery} />
      <Action
        secondary
        label={filtersOpen ? "Recolher filtros" : "Filtrar"}
        onPress={() => setFiltersOpen(!filtersOpen)}
      />
      {filtersOpen && (
        <>
          <Field label="Buscar fármaco" value={drug} onChangeText={setDrug} />
          <SelectField label="Cenário" value={setting} onChange={setSetting} options={rxSettings} />
          <SelectField
            label="Especialidade"
            value={specialty}
            onChange={setSpecialty}
            options={[
              ["", "Todas as especialidades"],
              ...rxSpecialties(all).map((name) => [name, name] as const),
            ]}
          />
        </>
      )}
      {catalog.isPending ? <Skeleton format="list" rows={2} /> : null}
      {catalog.error ? <Message error>{catalog.error.message}</Message> : null}
      {catalog.isSuccess ? (
        <SelectField
          label="Protocolo"
          value={selected?.protocolId ?? ""}
          onChange={setSelectedId}
          options={[
            ["", matches.length ? "Selecione um protocolo" : "Nenhum protocolo encontrado"],
            ...matches.map(({ protocolId, name }) => [protocolId, name] as const),
          ]}
        />
      ) : null}
      {selected ? (
        <CatalogDetails
          key={selected.protocolId}
          protocol={selected}
          hub={hub}
          canWrite={canWrite}
        />
      ) : null}
      {canWrite ? (
        <Action
          secondary
          label={calculatorOpen ? "Fechar conferência pediátrica" : "Conferência pediátrica"}
          onPress={() => setCalculatorOpen(!calculatorOpen)}
        />
      ) : null}
      {canWrite && calculatorOpen ? (
        <PediatricCheck key={`${props.patient.id}:${props.encounter?.id}`} {...props} />
      ) : null}
    </View>
  );
}

function CatalogDetails({
  protocol,
  hub,
  canWrite,
}: {
  protocol: RxProtocol;
  hub: PatientPanelProps["hub"];
  canWrite: boolean;
}) {
  const [openSection, setOpenSection] = useState<string>();
  const [showAudit, setShowAudit] = useState(false);
  return (
    <Section subtle title={protocol.name}>
      <Message>{`v${protocol.version} · ${rxSettingLabel(protocol.careSetting)} · ${rxAuditLabel(protocol)}`}</Message>
      {protocol.sourcePages?.length ? (
        <Message>{`Páginas do guia ${protocol.sourcePages.map(({ page }) => page).join(", ")}`}</Message>
      ) : null}
      {protocol.medicationMentions?.length ? (
        <Message>{`Fármacos citados · ${protocol.medicationMentions.map(({ dcb }) => dcb).join(", ")}`}</Message>
      ) : null}
      {protocol.redFlags?.map((flag) => (
        <Message error key={flag}>
          {flag}
        </Message>
      ))}
      {protocol.drugs.map((drug) => (
        <Fragment key={drug.dcb}>
          <Message>{`${drug.dcb} · ${drug.dose.value} ${drug.dose.unit} · ${drug.route} · ${drug.frequency} · ${drug.duration}`}</Message>
          {drug.presentation ? <Message>{drug.presentation}</Message> : null}
          {drug.dilutionOrAdministration ? (
            <Message>{drug.dilutionOrAdministration}</Message>
          ) : null}
          {drug.infusionRate ? <Message>{drug.infusionRate}</Message> : null}
        </Fragment>
      ))}
      {protocol.consultationEntries?.map((entry) => (
        <Fragment key={entry.id}>
          <Action
            secondary
            label={entry.title}
            onPress={() => setOpenSection(openSection === entry.id ? undefined : entry.id)}
          />
          {openSection === entry.id ? (
            <Message>{entry.text || entry.quarantine?.reason}</Message>
          ) : null}
        </Fragment>
      ))}
      {protocol.auditItems?.length ? (
        <Action
          secondary
          label={showAudit ? "Fechar itens de auditoria" : "Itens de auditoria"}
          onPress={() => setShowAudit(!showAudit)}
        />
      ) : null}
      {showAudit
        ? protocol.auditItems?.map((item) => (
            <Fragment key={item.id}>
              <Message>{item.name}</Message>
              <Message>{`${item.result} · ${item.humanApproved ? "Aprovação humana registrada" : "Sem aprovação humana"}`}</Message>
              <Message>{`${item.guideLocation} · ${item.evidenceLocation}`}</Message>
              <Message>{item.scope}</Message>
            </Fragment>
          ))
        : null}
      <ClinicalReviewSection
        key={`${protocol.protocolId}/${protocol.version}`}
        hub={hub}
        canWrite={canWrite}
        itemKind="rx_protocol"
        itemId={protocol.protocolId}
        currentVersion={protocol.version}
        consultativeOnly={!protocol.issuanceEligible}
        embedded
        defaultSourceReference={protocol.references[0]}
      />
    </Section>
  );
}

function PediatricCheck({
  hub,
  patient,
  encounter,
}: Pick<PatientPanelProps, "hub" | "patient" | "encounter">) {
  const weight = useQuery({
    queryKey: ["chart", patient.id, "pediatric-weight", encounter?.id],
    queryFn: () => hub.prescriptions.getPediatricWeight(patient.id, encounter?.id),
  });
  const [kind, setKind] = useState<(typeof pediatricModes)[number][0]>("medication");
  const [rule, setRule] = useState<(typeof pediatricRules)[number][0]>("per_dose");
  const [fields, setFields] = useState<Record<string, string>>({});
  const recordedWeight = weight.data?.weightKg;
  const manualWeight = fields.weightKg !== undefined;
  const values = { ...fields, weightKg: fields.weightKg ?? String(recordedWeight ?? "") };
  const check = useMutation({
    mutationKey: ["pediatric-check", values.weightKg],
    mutationFn: async (input: typeof values) =>
      hub.prescriptions.checkPediatric(parsePediatricFields(kind, rule, input)),
  });
  const weightReady = manualWeight || (!weight.isFetching && !weight.isError);
  const currentCheck = weightReady && check.variables?.weightKg === values.weightKg;
  const useChartWeight = () => {
    const next = { ...fields };
    delete next.weightKg;
    setFields(next);
    check.reset();
  };
  return (
    <Section subtle title="Conferência pediátrica">
      <Message>
        Conferência aritmética. Confirme o peso atual e os limites em uma fonte aplicável.
      </Message>
      <SelectField
        label="Tipo de cálculo"
        value={kind}
        options={pediatricModes}
        onChange={(next) => {
          setKind(next);
          check.reset();
        }}
      />
      {kind === "medication" ? (
        <SelectField
          label="Regra da fonte"
          value={rule}
          options={pediatricRules}
          onChange={(next) => {
            setRule(next);
            check.reset();
          }}
        />
      ) : null}
      {weight.data?.measuredAt ? (
        <Message>{`Peso do prontuário: ${recordedWeight} kg, registrado em ${new Date(weight.data.measuredAt).toLocaleString("pt-BR")}.`}</Message>
      ) : null}
      {manualWeight ? (
        <>
          <Message>Peso informado manualmente para esta conferência.</Message>
          {recordedWeight != null ? (
            <Action secondary label="Usar peso do prontuário" onPress={useChartWeight} />
          ) : null}
        </>
      ) : null}
      {weight.error ? <Message error>{weight.error.message}</Message> : null}
      {pediatricFields(kind).map(([name, title, format]) => (
        <Field
          key={name}
          label={title}
          keyboardType={format === "decimal" ? "decimal-pad" : format === "url" ? "url" : "default"}
          value={name === "weightKg" ? values.weightKg : (fields[name] ?? "")}
          onChangeText={(value) => {
            setFields({ ...fields, [name]: value });
            check.reset();
          }}
        />
      ))}
      <Action
        label={check.isPending ? "Conferindo cálculo…" : "Conferir cálculo"}
        loading={check.isPending}
        disabled={!weightReady || check.isPending}
        onPress={() => check.mutate(values)}
      />
      {currentCheck && check.error ? <Message error>{check.error.message}</Message> : null}
      {currentCheck && check.data ? (
        <Message error={check.data.kind === "blocked"}>{pediatricResultText(check.data)}</Message>
      ) : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  catalog: { gap: 12, paddingTop: 2 },
});
