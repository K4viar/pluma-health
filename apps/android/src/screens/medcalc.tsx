import { useDeferredValue, useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Keyboard, Pressable, StyleSheet, Text, View, type ScrollView } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { normalizeSearchText } from "@pluma/medcalc-core/shared/lib/searchText";
import { createPresentationCatalog } from "@pluma/medcalc-presentation/registry";
import { formatInstrumentResultCopy } from "@pluma/medcalc-presentation/resultCopy";
import {
  hasSpecializedResult,
  presentInstrumentResult,
} from "@pluma/medcalc-presentation/resultPresentation";

import { roleHasPermission } from "@pluma/contracts/permissions";
import { useTheme } from "../theme";
import { ClinicalReviewSection } from "./patients/clinical-review-section";
import { Icon } from "../icons";
import { keyedContent } from "../list-content";
import { specializedLimitations } from "@pluma/medcalc-presentation/native-form";
import type { ScreenProps } from "../navigation";
import {
  Action,
  Badge,
  EmptyState,
  Banner,
  SelectField,
  Field,
  IconButton,
  ListScreen,
  Message,
  Screen,
  SearchField,
  Section,
  SegmentedControl,
} from "../ui";
import { DateField } from "../date-field";
import { Load, Row } from "./controls";
import { InstrumentChart } from "./medcalc/charts";
import { ResultDetails, ResultMetrics } from "./medcalc/result-layout";
import { ResultActions } from "./medcalc/result-actions";
import { FetalBiometryDetails } from "./medcalc/fetal-details";
import { MeasurementRecords } from "./medcalc/measurement-records";
import {
  precedingBhutaniSample,
  replaceMeasurement,
  type MeasurementRecord,
} from "./medcalc/measurement-history";
import { BilirubinAgeInput, GrowthAgeInput } from "./medcalc/age-input";
import { firstBhutaniSample } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/adapters";
import { bilirubinMeasurement } from "@pluma/medcalc-presentation/resultCharts";
import {
  buildInput,
  activeFieldPaths,
  compileForm,
  displayValue,
  fieldHints,
  isRecord,
  labelOf,
  numberOfItems,
  pediatricAgeGroup,
  pediatricFields,
  removeBranch,
  type Draft,
  type FieldNode,
} from "./medcalc/form";
import { BallardStimuli, NihssStimuli } from "./medcalc/stimuli";
import { calculatorEngine, type CalculatorEngine } from "./medcalc/engine";

const categories: Readonly<Record<string, string>> = {
  cardiovascular: "Cardiovascular",
  "thrombosis-bleeding": "Trombose, anticoagulação e sangramento",
  "critical-care-sepsis": "UTI, sepse e deterioração",
  "respiratory-oxygenation": "Respiratório e oxigenação",
  "renal-electrolytes-acid-base": "Rim, eletrólitos e ácido-base",
  "gastro-hepatology": "Gastroenterologia e fígado",
  "emergency-trauma": "Emergência, trauma e queimaduras",
  "neurology-stroke-coma": "Neurologia, AVC e coma",
  "obstetrics-fetal": "Obstetrícia e feto",
  "neonatal-pediatrics": "Pediatria e neonatologia",
  "pharmacology-dosing-conversions": "Farmacologia, doses e conversões",
  "oncology-hematology": "Oncologia e hematologia",
  "rheumatology-dermatology": "Reumatologia e dermatologia",
  "endocrine-metabolic-nutrition": "Endócrino, metabólico e nutrição",
  "perioperative-anesthesia": "Perioperatório e anestesia",
  "functional-palliative": "Funcionalidade e paliativos",
  "habits-screening-prevention": "Hábitos, rastreio e prevenção",
};

function categoryLabel(id: string) {
  return categories[id] ?? labelOf(id);
}

export function useMedcalcCatalog(engine: CalculatorEngine, enabled = true) {
  return useQuery({
    queryKey: ["medcalc", engine.key, "catalog"],
    enabled,
    queryFn: async ({ signal }) =>
      createPresentationCatalog(await engine.loadCatalog(signal)).map((entry) => ({
        ...entry,
        searchText: normalizeSearchText(
          [
            entry.descriptor.name,
            entry.descriptor.id,
            entry.descriptor.description,
            categoryLabel(entry.descriptor.category),
            ...entry.tags,
          ].join(" "),
        ),
      })),
    staleTime: 10 * 60_000,
    gcTime: 10 * 60_000,
    refetchOnMount: false,
  });
}

type CatalogEntry = NonNullable<ReturnType<typeof useMedcalcCatalog>["data"]>[number];
type Descriptor = CatalogEntry["descriptor"];

type Preferences = { favorites: readonly string[]; recent: readonly string[] };
const emptyPreferences: Preferences = { favorites: [], recent: [] };
const views: ReadonlyArray<readonly [string, string]> = [
  ["all", "Todas"],
  ["favorites", "Favoritas"],
  ["recent", "Recentes"],
];

function usePreferences(scope: string) {
  const cache = useQueryClient();
  const key = ["medcalc", scope, "preferences"];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => emptyPreferences,
    initialData: emptyPreferences,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const set = (update: (old: Preferences) => Preferences) =>
    cache.setQueryData<Preferences>(key, (old) => update(old ?? emptyPreferences));
  return {
    data,
    favorite: (id: string) =>
      set((old) => ({
        ...old,
        favorites: old.favorites.includes(id)
          ? old.favorites.filter((other) => other !== id)
          : [...old.favorites, id],
      })),
    visit: (id: string) =>
      set((old) => ({
        ...old,
        recent: [id, ...old.recent.filter((other) => other !== id)].slice(0, 25),
      })),
    clear: () => set((old) => ({ ...old, recent: [] })),
  };
}

export function CalculatorHub({ hub, open }: Pick<ScreenProps, "hub" | "open">) {
  const engine = useMemo(() => calculatorEngine(hub), [hub]);
  const catalog = useMedcalcCatalog(engine);
  const preferences = usePreferences(engine.key);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [category, setCategory] = useState("");
  const [view, setView] = useState("all");
  const [about, setAbout] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const favoriteSet = useMemo(
    () => new Set(preferences.data.favorites),
    [preferences.data.favorites],
  );
  const visible = useMemo(() => {
    const entries = catalog.data;
    if (!entries) return [];
    const terms = normalizeSearchText(deferredSearch).split(" ").filter(Boolean);
    const recent = new Map(preferences.data.recent.map((id, index) => [id, index]));
    const filtered = entries.filter(({ descriptor, searchText }) => {
      if (category && descriptor.category !== category) return false;
      if (view === "favorites" && !favoriteSet.has(descriptor.id)) return false;
      if (view === "recent" && !recent.has(descriptor.id)) return false;
      return terms.every((term) => searchText.includes(term));
    });
    if (view === "recent") {
      filtered.sort(
        (a, b) => (recent.get(a.descriptor.id) ?? 0) - (recent.get(b.descriptor.id) ?? 0),
      );
    }
    return filtered;
  }, [catalog.data, deferredSearch, category, view, favoriteSet, preferences.data.recent]);

  if (about)
    return (
      <Screen title="Sobre e privacidade">
        <Section title="Motor de cálculo">
          <Message>
            O MedCalc utiliza {engine.label}. O resultado depende dos dados informados e das regras
            e limitações de cada instrumento.
          </Message>
          <Message>
            Os formulários desta tela não gravam resultados no prontuário. Favoritas e recentes são
            mantidas durante a sessão.
          </Message>
          <Action secondary label="Voltar ao catálogo" onPress={() => setAbout(false)} />
        </Section>
      </Screen>
    );

  return (
    <ListScreen
      title="Calculadoras"
      hideTitle
      icon="calculator"
      header={
        <Section>
          <SearchField label="Buscar calculadoras" value={search} onChangeText={setSearch} />
          <SegmentedControl
            options={views}
            value={view}
            onChange={setView}
            label="Exibir calculadoras"
          />
          {view !== "all" && (
            <Message muted>{view === "favorites" ? "Favoritas" : "Recentes"} nesta sessão</Message>
          )}
          <Action
            secondary
            label={filtersOpen ? "Recolher filtros" : category ? "Filtrar · 1 ativo" : "Filtrar"}
            onPress={() => setFiltersOpen(!filtersOpen)}
          />
          {filtersOpen && (
            <>
              <SelectField
                label="Categoria"
                options={[["", "Todas as categorias"], ...Object.entries(categories)]}
                value={category}
                onChange={setCategory}
              />
              {view === "recent" && preferences.data.recent.length > 0 && (
                <Action secondary label="Limpar recentes" onPress={preferences.clear} />
              )}
            </>
          )}
          {(search !== "" || category !== "" || view !== "all") && (
            <Action
              secondary
              label="Limpar filtros"
              onPress={() => {
                setSearch("");
                setCategory("");
                setView("all");
              }}
            />
          )}
        </Section>
      }
      listTitle={
        catalog.isSuccess
          ? visible.length === 1
            ? "1 instrumento"
            : `${visible.length} instrumentos`
          : undefined
      }
      data={catalog.isSuccess ? visible : []}
      extraData={favoriteSet}
      keyExtractor={(entry) => entry.descriptor.id}
      renderItem={({ item: { descriptor }, last }) => (
        <Row
          title={descriptor.name}
          detail={categoryLabel(descriptor.category)}
          icon="calculator"
          last={last}
          badge={
            favoriteSet.has(descriptor.id) ? (
              <Badge tone="amber" icon="star">
                Favorita
              </Badge>
            ) : undefined
          }
          onPress={() => {
            preferences.visit(descriptor.id);
            open({ name: "calculator", calculatorId: descriptor.id });
          }}
        />
      )}
      listBody={
        <Load query={catalog}>
          {() => (
            <EmptyState icon="calculator" title="Nenhuma calculadora encontrada">
              Tente outro termo ou revise os filtros.
            </EmptyState>
          )}
        </Load>
      }
      footer={<Action secondary label="Sobre e privacidade" onPress={() => setAbout(true)} />}
    />
  );
}

export function CalculatorDetail({
  hub,
  user,
  back,
  calculatorId,
}: Pick<ScreenProps, "hub" | "user" | "back"> & { calculatorId: string }) {
  const engine = useMemo(() => calculatorEngine(hub), [hub]);
  const catalog = useMedcalcCatalog(engine);
  const canWrite = roleHasPermission(user.role, "clinical:write");
  return (
    <Load query={catalog}>
      {(entries) => {
        const entry = entries.find(({ descriptor }) => calculatorId === descriptor.id);
        if (!entry)
          return (
            <Screen title="Calculadora">
              <Message error>Instrumento não encontrado no catálogo.</Message>
              <Action label="Voltar" onPress={back} />
            </Screen>
          );

        return (
          <Instrument
            key={calculatorId}
            hub={hub}
            canWrite={canWrite}
            engine={engine}
            entry={entry}
            back={back}
          />
        );
      }}
    </Load>
  );
}

function Instrument({
  hub,
  canWrite,
  engine,
  entry,
  back,
}: {
  hub: ScreenProps["hub"];
  canWrite: boolean;
  engine: CalculatorEngine;
  entry: CatalogEntry;
  back: () => void;
}) {
  const preferences = usePreferences(engine.key);
  const { descriptor, renderer } = entry;
  const screenRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const form = useQuery({
    queryKey: [
      "medcalc",
      engine.key,
      "form",
      descriptor.id,
      descriptor.clinicalVersion,
      descriptor.engineVersion,
    ],

    queryFn: async () =>
      compileForm(
        descriptor.inputSchema,
        fieldHints(
          descriptor.id,
          renderer.kind === "specialized" ? undefined : await renderer.loadForm(),
          descriptor.inputSchema,
        ),
      ),
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    refetchOnMount: false,
  });
  const favorite = preferences.data.favorites.includes(descriptor.id);
  const [referencesOpen, setReferencesOpen] = useState(false);
  return (
    <Screen
      title={descriptor.name}
      icon="calculator"
      subtitle={descriptor.description}
      scrollRef={screenRef}
      action={
        <IconButton
          icon="star"
          label={favorite ? "Remover das favoritas" : "Favoritar calculadora"}
          active={favorite}
          onPress={() => preferences.favorite(descriptor.id)}
        />
      }
    >
      <Message muted>{categoryLabel(descriptor.category)}</Message>
      <Load query={form} skeleton="detail">
        {(node) => (
          <>
            {descriptor.id === "new-ballard-score" && <BallardStimuli root={node} />}
            <InstrumentForm
              key={descriptor.clinicalVersion + "/" + descriptor.engineVersion}
              engine={engine}
              descriptor={descriptor}
              root={node}
              navigate={() => screenRef.current?.scrollTo({ y: 0, animated: true })}
            />
          </>
        )}
      </Load>
      <Action
        secondary
        icon="book-open"
        label={referencesOpen ? "Recolher referências e verificação" : "Referências e verificação"}
        onPress={() => setReferencesOpen(!referencesOpen)}
      />
      {referencesOpen && (
        <Section title="Referências e verificação">
          {keyedContent(descriptor.references).map(({ key, value: reference }) => (
            <Message key={key}>{reference}</Message>
          ))}
          {descriptor.verification.provenProperties.length > 0 && (
            <>
              <Message strong>Propriedades verificadas</Message>
              {keyedContent(descriptor.verification.provenProperties).map(
                ({ key, value: property }) => (
                  <Message key={key}>{property}</Message>
                ),
              )}
            </>
          )}
          {descriptor.verification.unverifiedScope.length > 0 && (
            <>
              <Message strong>Escopo ainda não verificado</Message>
              {keyedContent(descriptor.verification.unverifiedScope).map(
                ({ key, value: scope }) => (
                  <Message key={key}>{scope}</Message>
                ),
              )}
            </>
          )}
        </Section>
      )}
      <ClinicalReviewSection
        key={`${descriptor.id}/${descriptor.clinicalVersion}`}
        hub={hub}
        canWrite={canWrite}
        itemKind="medcalc"
        itemId={descriptor.id}
        currentVersion={descriptor.clinicalVersion}
        defaultSourceReference={descriptor.references[0]}
        defaultAssociatedCalculatorId={descriptor.id}
      />
      <Action variant="ghost" icon="arrow-left" label="Voltar às calculadoras" onPress={back} />
    </Screen>
  );
}

type ChangeDraft = (path: string, value: string | undefined, clearChild?: string) => void;

function OptionCard({
  label,
  detail,
  selected,
  onPress,
}: {
  label: string;
  detail?: string | undefined;
  selected: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={[
        styles.option,
        {
          backgroundColor: selected ? colors.primaryTint : colors.surface,
          borderColor: selected ? colors.primary : colors.border,
        },
      ]}
    >
      <View
        style={[
          styles.optionIndicator,
          { borderColor: selected ? colors.primary : colors.borderStrong },
        ]}
      >
        {selected && <Icon name="check" size={15} color={colors.primary} />}
      </View>
      <View style={styles.optionCopy}>
        <Text style={[styles.optionLabel, { color: colors.text }]}>{label}</Text>
        {detail && <Text style={[styles.optionDetail, { color: colors.muted }]}>{detail}</Text>}
      </View>
    </Pressable>
  );
}

function groupControls(fields: readonly { name: string; node: FieldNode }[]) {
  const groups: { title: string | undefined; fields: { name: string; node: FieldNode }[] }[] = [];
  for (const field of fields) {
    if (field.node.kind === "fixed") continue;
    const title = field.node.section;
    const last = groups.at(-1);
    if (last && last.title === title) last.fields.push(field);
    else groups.push({ title, fields: [field] });
  }
  return groups;
}

export function Control({
  node,
  path,
  draft,
  change,
  errors,
  instrumentId,
}: {
  node: FieldNode;
  path: string;
  draft: Draft;
  change: ChangeDraft;
  errors: Readonly<Record<string, string>>;
  instrumentId: string;
}) {
  if (node.kind === "fixed") return null;
  const raw = draft[path] ?? "";
  const label = node.required ? node.label : `${node.label} (opcional)`;
  const error = errors[path];
  if (node.kind === "object") {
    const children = groupControls(node.fields).map((group) => {
      const content = group.fields.map(({ name, node: field }) => (
        <Control
          key={name}
          node={field}
          path={path + "/" + name}
          draft={draft}
          change={change}
          errors={errors}
          instrumentId={instrumentId}
        />
      ));
      const duplicateSingleTitle =
        group.title !== undefined &&
        group.fields.length === 1 &&
        group.fields[0]?.node.label === group.title;
      return group.title ? (
        <Section
          key={group.fields[0]?.name}
          {...(duplicateSingleTitle ? {} : { title: group.title })}
          subtle
        >
          {content}
        </Section>
      ) : (
        <View key={group.fields[0]?.name} style={styles.stack}>
          {content}
        </View>
      );
    });
    return path && !path.endsWith("/option") ? (
      <Section title={label}>{children}</Section>
    ) : (
      <View style={styles.stack}>{children}</View>
    );
  }
  if (node.kind === "array") {
    const count = numberOfItems(draft, path);
    return (
      <Section title={label}>
        {node.helper && <Message>{node.helper}</Message>}
        {Array.from({ length: count }, (_, index) => (
          <Section title={`Medição ${index + 1}`} key={index}>
            {node.item.kind === "object" ? (
              node.item.fields.map(({ name, node: field }) => (
                <Control
                  key={name}
                  node={field}
                  path={`${path}/${index}/${name}`}
                  draft={draft}
                  change={change}
                  errors={errors}
                  instrumentId={instrumentId}
                />
              ))
            ) : (
              <Control
                node={node.item}
                path={`${path}/${index}`}
                draft={draft}
                change={change}
                errors={errors}
                instrumentId={instrumentId}
              />
            )}
          </Section>
        ))}
        <Action
          secondary
          label="Adicionar medição"
          disabled={node.limit !== undefined && count >= node.limit}
          onPress={() => change(path + "/count", String(count + 1))}
        />

        {count > 0 && (
          <Action
            secondary
            label="Remover última medição"
            onPress={() => change(path + "/count", String(count - 1), path + "/" + (count - 1))}
          />
        )}
      </Section>
    );
  }
  if (node.kind === "variant" || node.kind === "choice") {
    const choice = node.kind === "variant" && raw !== "" ? node.options[Number(raw)] : undefined;
    return (
      <View style={styles.stack}>
        <Message>{label}</Message>
        {node.helper && <Message>{node.helper}</Message>}
        <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.options}>
          {node.options.map((option, index) => {
            const value = String(index);
            return (
              <OptionCard
                key={value}
                label={option.label}
                detail={
                  "detail" in option && typeof option.detail === "string"
                    ? option.detail
                    : undefined
                }
                selected={raw === value}
                onPress={() =>
                  change(
                    path,
                    value === raw ? undefined : value,
                    node.kind === "variant" ? path + "/option" : undefined,
                  )
                }
              />
            );
          })}
        </View>
        {error && <Message error>{error}</Message>}
        {instrumentId === "nihss" && path.endsWith("/item9") && <NihssStimuli />}
        {choice && (
          <Control
            node={choice}
            path={path + "/option"}
            draft={draft}
            change={change}
            errors={errors}
            instrumentId={instrumentId}
          />
        )}
      </View>
    );
  }
  const numeric = node.kind === "number" && !node.signed;
  const dateFormat =
    node.kind === "local-minute"
      ? "datetime-space"
      : node.kind === "text" && node.format === "date"
        ? "date"
        : null;
  return (
    <View style={styles.stack}>
      {dateFormat ? (
        <DateField
          label={label}
          format={dateFormat}
          value={raw}
          helper={node.helper}
          error={error}
          onChangeText={(value) => change(path, value)}
        />
      ) : (
        <Field
          label={label}
          value={raw}
          onChangeText={(value) => change(path, value)}
          inputMode={numeric ? (node.integer ? "numeric" : "decimal") : "text"}
          autoCorrect={false}
          multiline={path.endsWith("/untestableJustification")}
          helper={node.helper}
          error={error}
        />
      )}
      {instrumentId === "neonatal-bilirubin" && path.endsWith("/ageHours") && (
        <BilirubinAgeInput apply={(value) => change(path, value)} />
      )}
    </View>
  );
}

function InstrumentForm({
  engine,
  descriptor,
  root,
  navigate,
}: {
  engine: CalculatorEngine;
  descriptor: Descriptor;
  root: FieldNode;
  navigate: () => void;
}) {
  const [draft, setDraft] = useState<Draft>({});
  const [submitted, setSubmitted] = useState(false);
  const [panel, setPanel] = useState("input");
  const [measurements, setMeasurements] = useState<readonly MeasurementRecord[]>([]);
  const [editingMeasurementId, setEditingMeasurementId] = useState<string | null>(null);
  const [usedDataOpen, setUsedDataOpen] = useState(false);
  const measurementId = useRef(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const evaluation = useMutation({
    mutationFn: async ({
      input,
      signal,
    }: {
      input: Readonly<Record<string, unknown>>;
      signal: AbortSignal;
    }) => {
      const result = await engine.evaluate(
        descriptor.id,
        input,
        signal,
        descriptor.clinicalVersion,
      );
      if (result.calculatorId !== descriptor.id)
        throw new Error("A resposta do motor clínico não corresponde ao instrumento.");
      if (
        result.ok &&
        (result.clinicalVersion !== descriptor.clinicalVersion ||
          result.engineVersion !== descriptor.engineVersion)
      ) {
        throw new Error(
          "O instrumento foi atualizado. Reabra a calculadora para carregar a nova versão.",
        );
      }
      return result;
    },
    onSuccess: (result, { signal }) => {
      if (!signal.aborted && result.ok) {
        setPanel("result");
        navigate();
      }
    },
  });
  const pediatric = descriptor.id === "glasgow-pediatrica";
  const ageGroup = pediatric
    ? pediatricAgeGroup(descriptor.inputSchema, draft["/ageMonths"])
    : undefined;
  const currentRoot = pediatric
    ? pediatricFields(root, descriptor.inputSchema, draft["/ageMonths"])
    : root;
  const review = buildInput(currentRoot, draft);
  const form = submitted ? review : undefined;
  const bhutani =
    descriptor.id === "neonatal-bilirubin" && review.candidate?.protocol === "bhutani";
  const earlierScreen = bhutani
    ? precedingBhutaniSample(measurements, editingMeasurementId, review.candidate)
    : null;
  const ready = review.input !== null && !earlierScreen && (!pediatric || ageGroup !== undefined);
  const growthAgePath =
    descriptor.id === "bmi-universal"
      ? activeFieldPaths(currentRoot, draft).find((path) => path.endsWith("/ageMonths"))
      : undefined;
  const clearResult = () => {
    active.current?.abort();
    evaluation.reset();
  };
  const change: ChangeDraft = (path, value, clearChild) => {
    clearResult();
    setPanel("input");
    setDraft((current) => {
      let next = clearChild === undefined ? { ...current } : removeBranch(current, clearChild);
      if (
        pediatric &&
        path === "/ageMonths" &&
        pediatricAgeGroup(descriptor.inputSchema, current[path]) !==
          pediatricAgeGroup(descriptor.inputSchema, value)
      ) {
        next = removeBranch(removeBranch(next, "/verbal"), "/motor");
      }
      if (
        bhutani &&
        ["/ageHours", "/bilirubinTotal", "/measureType"].some((suffix) => path.endsWith(suffix))
      ) {
        delete next[path.slice(0, path.lastIndexOf("/")) + "/cohortConfirmed"];
      }
      if (value === undefined || value === "") delete next[path];
      else next[path] = value;
      return next;
    });
  };
  const selectMeasurement = (sample: { ageHours: number; value: number } | null) => {
    clearResult();
    setDraft((current) =>
      replaceMeasurement(current, activeFieldPaths(currentRoot, current), sample),
    );
    setEditingMeasurementId(null);
    setSubmitted(false);
    setPanel("input");
    navigate();
  };
  const submit = () => {
    Keyboard.dismiss();
    setSubmitted(true);
    const { input } = review;
    if (!input || !ready) return;
    clearResult();
    active.current = new AbortController();
    evaluation.mutate({ input, signal: active.current.signal });
  };
  const result = evaluation.data;
  const currentMeasurement =
    descriptor.id === "neonatal-bilirubin" && result?.ok
      ? bilirubinMeasurement(result.value)
      : null;
  const copy = result?.ok
    ? formatInstrumentResultCopy({
        id: descriptor.id,
        name: descriptor.name,
        version: result.clinicalVersion,
        value: result.value,
        inputs: form?.review ?? [],
        references: descriptor.references,
      })
    : null;
  return (
    <>
      {result?.ok && (
        <SegmentedControl
          label="Etapa da avaliação"
          options={[
            ["input", "Editar dados"],
            ["result", "Resultado"],
          ]}
          value={panel}
          onChange={(next) => {
            setPanel(next);
            navigate();
          }}
        />
      )}
      {panel === "input" && (
        <>
          <Section title="Dados do instrumento">
            <Message muted>
              {ready
                ? "Dados prontos para avaliação. Campos não informados continuam ausentes."
                : "Preencha os campos obrigatórios. Nenhuma opção clínica é selecionada automaticamente."}
            </Message>
            {pediatric && !ageGroup && (
              <Message>
                Informe a idade para mostrar as respostas adequadas ao desenvolvimento.
              </Message>
            )}
            <Control
              node={currentRoot}
              path=""
              change={change}
              draft={draft}
              errors={form?.errors ?? {}}
              instrumentId={descriptor.id}
            />
            {growthAgePath && (
              <GrowthAgeInput
                engine={engine}
                version={descriptor.clinicalVersion}
                population={review.candidate?.population}
                apply={(value) => change(growthAgePath, value)}
              />
            )}

            {earlierScreen && (
              <Action
                secondary
                label={`Usar a primeira BST registrada: ${earlierScreen.value} mg/dL às ${earlierScreen.ageHours} h`}
                onPress={() => selectMeasurement(earlierScreen)}
              />
            )}
            {form && !ready && (
              <Message error>Revise os campos indicados antes de calcular.</Message>
            )}
            <Action
              label={evaluation.isPending ? "Calculando…" : "Calcular"}
              loading={evaluation.isPending}
              activity="assemble"
              disabled={evaluation.isPending}
              onPress={submit}
            />

            {Object.keys(draft).length > 0 && (
              <Action
                secondary
                label="Limpar dados"
                onPress={() => {
                  clearResult();
                  setDraft({});
                  setMeasurements([]);
                  setEditingMeasurementId(null);
                  setSubmitted(false);
                  setPanel("input");
                }}
              />
            )}
          </Section>
          {specializedLimitations[descriptor.id] && (
            <Section title="Limitações clínicas" icon="book-open">
              {specializedLimitations[descriptor.id]?.map((text) => (
                <Message key={text}>{text}</Message>
              ))}
            </Section>
          )}
          {evaluation.error && <Message error>{evaluation.error.message}</Message>}
          {result && !result.ok && (
            <Section title="Revise os dados">
              <Message error>{result.reason}</Message>
              {Object.entries(result.fieldErrors ?? {}).map(([key, error]) => (
                <Message error key={key}>
                  {labelOf(key)}: {error}
                </Message>
              ))}
            </Section>
          )}
        </>
      )}
      {panel === "result" && result?.ok && (
        <>
          <Result id={descriptor.id} value={result.value} version={result.clinicalVersion} />
          {descriptor.id === "fetal-biometry" && (
            <FetalBiometryDetails value={result.value} schema={descriptor.inputSchema} />
          )}
          {copy && <ResultActions text={copy} name={descriptor.name} />}
          {currentMeasurement && (
            <MeasurementRecords
              records={measurements}
              bhutani={bhutani}
              saveTrend={(sample) => {
                const id = sample.id || String(++measurementId.current);
                const record = { sample: { ...sample, id }, draft: null };
                setMeasurements((records) =>
                  sample.id
                    ? records.map((item) => (item.sample.id === id ? record : item))
                    : [...records, record],
                );
              }}
              current={currentMeasurement}
              add={() => {
                measurementId.current += 1;
                const sample = {
                  ...currentMeasurement,
                  id: editingMeasurementId ?? String(measurementId.current),
                };
                const record = { sample, draft: { ...draft } };
                setMeasurements((records) =>
                  editingMeasurementId &&
                  records.some((item) => item.sample.id === editingMeasurementId)
                    ? records.map((item) =>
                        item.sample.id === editingMeasurementId ? record : item,
                      )
                    : [...records, record],
                );
                setEditingMeasurementId(null);
              }}
              edit={(savedDraft, id) => {
                clearResult();
                setDraft(savedDraft);
                setEditingMeasurementId(id);
                setSubmitted(false);
                setPanel("input");
                navigate();
              }}
              remove={(id) => {
                const record = measurements.find(({ sample }) => sample.id === id);
                const remaining = measurements.filter(({ sample }) => sample.id !== id);
                setMeasurements(remaining);
                if (
                  bhutani &&
                  record?.sample.type === currentMeasurement.type &&
                  record.sample.ageHours === currentMeasurement.ageHours &&
                  record.sample.value === currentMeasurement.value
                ) {
                  selectMeasurement(firstBhutaniSample(remaining.map(({ sample }) => sample)));
                }
              }}
              next={() => selectMeasurement(null)}
            />
          )}
          {form?.input &&
            (descriptor.id === "bmi-universal" || descriptor.id === "neonatal-bilirubin") && (
              <InstrumentChart
                engine={engine}
                id={descriptor.id}
                input={form.input}
                value={result.value}
                version={result.clinicalVersion}
                measurements={measurements.map(({ sample }) => sample)}
              />
            )}
          <Action
            secondary
            label={usedDataOpen ? "Recolher dados utilizados" : "Ver dados utilizados"}
            onPress={() => setUsedDataOpen(!usedDataOpen)}
          />
          {usedDataOpen && (
            <Section title="Dados utilizados">
              {form?.review.map((item) => (
                <Row key={item.path} title={item.label} detail={item.value} />
              ))}
            </Section>
          )}
          <Action
            variant="ghost"
            label="Nova avaliação"
            onPress={() => {
              clearResult();
              setDraft({});
              setMeasurements([]);
              setEditingMeasurementId(null);
              setSubmitted(false);
              setPanel("input");
              navigate();
            }}
          />
        </>
      )}
    </>
  );
}

function Result({
  id,
  value,
  version,
}: {
  id: string;
  value: Readonly<Record<string, unknown>>;
  version: string;
}) {
  const { colors } = useTheme();
  const {
    title,
    value: primary,
    unit,
    interpretation,
    tone: resultTone,
    level: _level,
    metrics,
    breakdown,
    ...other
  } = value;
  const presentation = presentInstrumentResult(id, value);
  const details =
    presentation?.interpretation ?? (isRecord(interpretation) ? interpretation : undefined);
  const tone =
    resultTone ??
    (details?.severity === "high" || details?.severity === "critical"
      ? "danger"
      : details?.severity === "moderate"
        ? "warning"
        : "neutral");
  const toneColor =
    tone === "danger"
      ? colors.dangerInk
      : tone === "caution" || tone === "warning"
        ? colors.warningInk
        : tone === "success"
          ? colors.successInk
          : colors.text;
  const toneSurface =
    tone === "danger"
      ? colors.dangerSurface
      : tone === "caution" || tone === "warning"
        ? colors.warningSurface
        : tone === "success"
          ? colors.successSurface
          : colors.surfaceSubtle;
  const heading = typeof title === "string" ? title : "Resultado";
  if (hasSpecializedResult(id) && !presentation)
    return (
      <Message error>
        O resultado recebido está incompleto ou incompatível. Tente calcular novamente.
      </Message>
    );
  return (
    <Section title={heading}>
      {presentation ? (
        <ResultMetrics
          metrics={presentation.metrics}
          ink={colors.text}
          surface={colors.surfaceSubtle}
        />
      ) : (
        (typeof primary === "number" || typeof primary === "string") && (
          <View style={{ backgroundColor: toneSurface, borderRadius: 12, padding: 16, gap: 6 }}>
            <Text
              selectable
              style={{
                fontSize: 32,
                fontWeight: "700",
                color: toneColor,
                fontVariant: ["tabular-nums"],
              }}
            >
              {displayValue(primary)}
            </Text>
            {typeof unit === "string" && unit ? (
              <Text style={{ fontSize: 14, color: colors.muted }}>{unit}</Text>
            ) : null}
          </View>
        )
      )}
      {typeof details?.summary === "string" && <Message>{details.summary}</Message>}
      {Array.isArray(details?.warnings) &&
        keyedContent(details.warnings.filter(isRecord)).map(({ key, value: warning }) =>
          typeof warning.message === "string" ? (
            <Banner
              key={key}
              tone={
                warning.level === "danger"
                  ? "danger"
                  : warning.level === "caution"
                    ? "warning"
                    : "info"
              }
            >
              {warning.message}
            </Banner>
          ) : null,
        )}
      {Array.isArray(details?.recommendations) &&
        keyedContent(details.recommendations.filter((item) => typeof item === "string")).map(
          ({ key, value: item }) => <Message key={key}>{item}</Message>,
        )}
      {presentation ? (
        <ResultDetails sections={presentation.sections} />
      ) : (
        <>
          {Array.isArray(metrics) && metrics.length > 0 ? (
            <ResultField title="Detalhes do resultado" value={metrics} />
          ) : null}
          {Array.isArray(breakdown) && breakdown.length > 0 ? (
            <ResultField title="Componentes" value={breakdown} />
          ) : null}
          {!(Array.isArray(metrics) && metrics.length > 0) &&
          !(Array.isArray(breakdown) && breakdown.length > 0)
            ? Object.entries(other).map(([key, valueLocal]) => (
                <ResultField key={key} title={labelOf(key)} value={valueLocal} />
              ))
            : null}
        </>
      )}
      <Message muted>Versão clínica {version}</Message>
    </Section>
  );
}

function ResultArray({ title, items }: { title: string; items: readonly unknown[] }) {
  const [limit, setLimit] = useState(12);
  if (!items.length) return null;
  return (
    <Section title={title}>
      {keyedContent(items.slice(0, limit)).map(({ key, value: item }, index) => (
        <ResultField key={key} title={String(index + 1)} value={item} />
      ))}
      {items.length > limit && (
        <Action
          secondary
          label={`Mostrar mais (${items.length - limit})`}
          onPress={() => setLimit(limit + 12)}
        />
      )}
    </Section>
  );
}

function ResultField({ title, value }: { title: string; value: unknown }) {
  if (Array.isArray(value)) return <ResultArray title={title} items={value} />;
  if (isRecord(value)) {
    const name = typeof value.label === "string" ? value.label : title;
    const metric = value.value;
    if (typeof metric === "number" || typeof metric === "string") {
      const unit = typeof value.unit === "string" ? ` ${value.unit}` : "";
      const points =
        typeof value.points === "number"
          ? ` (${displayValue(value.points)} ${Math.abs(value.points) === 1 ? "ponto" : "pontos"})`
          : "";
      const details = Object.entries(value).filter(
        ([key]) => !["label", "value", "unit", "points"].includes(key),
      );
      return (
        <View style={styles.stack}>
          <Row title={name} detail={displayValue(metric) + unit + points} />
          {details.map(([key, item]) => (
            <ResultField key={key} title={labelOf(key)} value={item} />
          ))}
        </View>
      );
    }
    return (
      <Section title={name}>
        {Object.entries(value).map(([key, item]) => (
          <ResultField key={key} title={labelOf(key)} value={item} />
        ))}
      </Section>
    );
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return <Row title={title} detail={displayValue(value)} />;
  }
  return null;
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  options: { gap: 8 },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    minHeight: 48,
  },
  optionIndicator: {
    width: 23,
    height: 23,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  optionCopy: { flex: 1, gap: 4 },
  optionLabel: { fontSize: 14, fontWeight: "600", lineHeight: 20 },
  optionDetail: { fontSize: 12, lineHeight: 17 },
});
