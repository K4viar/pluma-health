import { useState } from "react";
import {
  AiRole,
  aiRoleLabels,
  type PublicClinicianAiSettings,
} from "@pluma/contracts/ai/provider-config";
import {
  emptyProvider,
  providerForm,
  personalAiSettings,
  type ProviderForm,
} from "@pluma/client-runtime/ai-settings-form";
import { useQuery } from "@tanstack/react-query";
import type { ScreenProps } from "../../navigation";
import type { Hub } from "../../hub";
import { Action, Field, Message, Section, SelectField } from "../../ui";
import { CalculatorDiscoverySettings } from "./calculator-discovery";
import { Load, Save } from "../controls";

function Provider({
  role,
  value,
  edited,
  change,
}: {
  role: AiRole;
  value: ProviderForm;
  edited: boolean;
  change: (f: ProviderForm) => void;
}) {
  const [open, setOpen] = useState(false);
  const kinds: Array<readonly [ProviderForm["kind"], string]> = [
    ["disabled", "Desativado"],
    ["local", "Local"],
  ];
  if (role === "stt") kinds.push(["nemotron", "NVIDIA Nemotron"]);
  else if (role === "deidentifier") kinds.push(["openmed_pii", "Desidentificação local (OpenMed)"]);
  else {
    kinds.push(["cloud_zdr", "Nuvem sem retenção (ZDR)"]);
    if (role === "rx_selector" || role === "score_router") kinds.push(["d1_2b", "Liquid d1-2B"]);
  }
  const providers =
    role === "score_router"
      ? kinds.filter(([kind]) => kind === "disabled" || kind === "d1_2b")
      : kinds;
  const currentLabel = providers.find(([kind]) => kind === value.kind)?.[1] ?? value.kind;
  const directText = value.kind === "cloud_zdr" && !value.requireDeidentification;
  return (
    <Section title={aiRoleLabels[role]}>
      <Message>
        {currentLabel}
        {(value.kind === "local" || value.kind === "cloud_zdr") && value.model
          ? " · " + value.model
          : ""}
        {edited ? " · alterações não salvas" : ""}
      </Message>
      {directText && (
        <Message>
          Texto direto pode conter dados identificáveis. Use apenas com autorização específica do
          operador para esta rota e credencial.
          {role === "scribe" ? " Esta configuração também se aplica ao Assistente Clínico." : null}
        </Message>
      )}
      <Action
        secondary
        label={open ? "Recolher " + aiRoleLabels[role] : "Configurar " + aiRoleLabels[role]}
        onPress={() => setOpen(!open)}
      />
      {open && (
        <>
          <SelectField
            label="Provedor"
            options={providers}
            value={value.kind}
            onChange={(k) => change(emptyProvider(k))}
          />
          {(value.kind === "local" || value.kind === "cloud_zdr") && (
            <>
              <Field
                label="URL base"
                value={value.baseUrl}
                autoCapitalize="none"
                onChangeText={(v) => change({ ...value, baseUrl: v })}
              />
              <Field
                label="Modelo"
                value={value.model}
                onChangeText={(v) => change({ ...value, model: v })}
              />
            </>
          )}
          {value.kind === "local" && (role === "scribe" || role === "score_extractor") && (
            <SelectField
              label="Chamada de calculadora"
              options={[
                ["native", "Ferramenta nativa"],
                ["structured", "Entrada estruturada"],
              ]}
              value={value.calculatorTools ?? "native"}
              onChange={(calculatorTools) => change({ ...value, calculatorTools })}
            />
          )}
          {value.kind === "local" && (
            <>
              <Field
                label="Chave de API local"
                secureTextEntry
                value={value.apiKey}
                onChangeText={(v) => change({ ...value, apiKey: v })}
              />
              {value.hasApiKey && (
                <Action
                  secondary
                  label={value.removeKey ? "Manter chave" : "Remover chave existente"}
                  onPress={() => change({ ...value, removeKey: !value.removeKey })}
                />
              )}
            </>
          )}
          {value.kind === "cloud_zdr" && (
            <SelectField
              label="Proteção de texto clínico"
              options={[
                ["redact", "Pseudonimização local (padrão)"],
                ["direct", "Texto direto (autorização do operador)"],
              ]}
              value={value.requireDeidentification ? "redact" : "direct"}
              onChange={(mode) => change({ ...value, requireDeidentification: mode !== "direct" })}
            />
          )}
          {value.kind === "cloud_zdr" &&
            (
              [
                ["providerId", "Provedor"],
                ["apiKeyRef", "Referência da credencial"],
                ["zdrAllowlistId", "Entrada na lista de provedores sem retenção (ZDR)"],
              ] as const
            ).map(([k, label]) => (
              <Field
                key={k}
                label={label}
                autoCapitalize="none"
                secureTextEntry={k === "apiKeyRef"}
                value={value[k]}
                onChangeText={(v) => change({ ...value, [k]: v })}
              />
            ))}
        </>
      )}
    </Section>
  );
}
function AiForm({ hub, settings }: { hub: Hub; settings: typeof PublicClinicianAiSettings.Type }) {
  const [edits, setEdits] = useState<Partial<Record<AiRole, ProviderForm>>>({});
  return (
    <>
      <Message>
        As funções gerenciadas pelo servidor são configuradas no computador da clínica. Para salvar,
        informe novamente as credenciais dos provedores pessoais ativos.
      </Message>
      {AiRole.literals.map((role) =>
        settings.managedRoles?.includes(role) ? (
          <Section key={role} title={aiRoleLabels[role]}>
            <Message>Gerenciado pelo servidor</Message>
          </Section>
        ) : (
          <Provider
            key={role}
            role={role}
            edited={role in edits}
            value={edits[role] ?? providerForm(settings[role])}
            change={(f) => setEdits({ ...edits, [role]: f })}
          />
        ),
      )}
      <Save
        label="Salvar provedores de IA"
        successLabel="Provedores de IA salvos"
        disabled={!Object.keys(edits).length}
        run={async () => hub.settings.updateAiSettings(personalAiSettings(settings, edits))}
        done={() => setEdits({})}
      />
    </>
  );
}
export function AI({ hub, user }: ScreenProps) {
  const q = useQuery({ queryKey: ["ai-settings"], queryFn: hub.settings.getAiSettings });
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  return (
    <>
      <Load query={q} skeleton="detail">
        {(s) => <AiForm hub={hub} settings={s} />}
      </Load>
      <Action
        secondary
        label={
          discoveryOpen
            ? "Recolher descoberta de calculadoras"
            : "Descoberta automática de calculadoras"
        }
        onPress={() => setDiscoveryOpen(!discoveryOpen)}
      />
      {discoveryOpen && <CalculatorDiscoverySettings hub={hub} userId={user.id} />}
    </>
  );
}
