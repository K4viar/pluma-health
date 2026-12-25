import {
  AiRole,
  aiRoleLabels,
  type PublicClinicianAiSettings,
} from "@pluma/contracts/ai/provider-config";
import { useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  ActivityIcon,
  Button,
  Field,
  Input,
  Panel,
  Select,
  SectionHeader,
} from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { getAiSettings, queryKeys, updateAiSettings } from "../../lib/api";
import {
  emptyProvider,
  providerForm,
  personalAiSettings,
  type ProviderForm,
} from "@pluma/client-runtime/ai-settings-form";
import { CalculatorDiscoverySettings } from "./calculator-discovery";
import { NativeExecutionPanel } from "./native-execution-panel";
import { AiSetupGuide } from "./ai-setup-guide";

const textRoles = ["scribe", "score_extractor", "rx_selector"] as const;

export function AiSettingsSection({ manage }: { manage: boolean }) {
  const settings = useQuery({
    queryKey: queryKeys.aiSettings,
    queryFn: getAiSettings,
    refetchOnWindowFocus: false,
  });
  return (
    <>
      <NativeExecutionPanel />
      <Panel>
        <div data-testid="ai-settings-section">
          <SectionHeader title="Provedores de IA" />
          {settings.data ? (
            <AiProviderForm saved={settings.data} manage={manage} />
          ) : settings.isError ? (
            <div className="grid justify-items-start gap-2">
              <p role="alert">Não foi possível carregar os provedores de IA.</p>
              <Button variant="secondary" onClick={() => void settings.refetch()}>
                Tentar novamente
              </Button>
            </div>
          ) : (
            <RowsSkeleton label="Carregando provedores de IA" rows={3} />
          )}
        </div>
      </Panel>
      <CalculatorDiscoverySettings />
    </>
  );
}

function AiProviderForm({
  saved,
  manage,
}: {
  saved: typeof PublicClinicianAiSettings.Type;
  manage: boolean;
}) {
  const cache = useQueryClient();
  const { toast } = useToast();
  const queryKey = queryKeys.aiSettings;
  const [edits, setEdits] = useState<Partial<Record<AiRole, ProviderForm>>>({});
  const emptyTextRoles = textRoles.filter(
    (role) => (edits[role] ?? providerForm(saved[role])).kind === "disabled",
  );
  const mutation = useMutation({
    mutationFn: async () => updateAiSettings(personalAiSettings(saved, edits)),
    onSuccess: (settings) => {
      cache.setQueryData(queryKey, settings);
      void cache.invalidateQueries({ queryKey: queryKeys.aiServicesStatus });
      setEdits({});
      toast({ title: "Configurações de IA atualizadas", tone: "success" });
    },
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        mutation.mutate();
      }}
    >
      <AiSetupGuide
        manage={manage}
        saved={saved}
        onUseInstalled={(files) => {
          mutation.reset();
          const available: Partial<Record<AiRole, ProviderForm>> = {};
          if (files.nemotron) available.stt = { kind: "nemotron" };
          if (files.d1_2b) {
            available.score_router = { kind: "d1_2b" };
            available.rx_selector = { kind: "d1_2b" };
          }
          if (files.openmed_pii) available.deidentifier = { kind: "openmed_pii" };
          setEdits((current) => {
            const next = { ...current };
            for (const role of AiRole.literals) {
              const provider = available[role];
              if (provider && !saved[role] && !current[role]) next[role] = provider;
            }
            return next;
          });
        }}
        hasEmptyTextRoles={emptyTextRoles.length > 0}
        onFill={(baseUrl, model) => {
          mutation.reset();
          const provider = {
            kind: "local",
            baseUrl,
            model,
            apiKey: "",
            hasApiKey: false,
            removeKey: false,
          } satisfies ProviderForm;
          setEdits((current) => ({
            ...current,
            ...Object.fromEntries(emptyTextRoles.map((role) => [role, provider])),
          }));
        }}
      />
      {AiRole.literals.some((role) => {
        const provider = saved[role];
        return (
          !saved.managedRoles?.includes(role) &&
          (provider?.kind === "cloud_zdr" || (provider?.kind === "local" && provider.hasApiKey))
        );
      }) && (
        <p className="text-sm text-clinical-muted">
          Para salvar, informe novamente as credenciais dos seus provedores pessoais ativos.
        </p>
      )}
      <div className="grid gap-3 xl:grid-cols-2">
        {AiRole.literals.map((role) => (
          <ProviderFields
            key={role}
            role={role}
            managed={saved.managedRoles?.includes(role) ?? false}
            saved={saved[role]}
            value={edits[role] ?? providerForm(saved[role])}
            disabled={mutation.isPending}
            onChange={(value) => {
              mutation.reset();
              setEdits((current) => ({ ...current, [role]: value }));
            }}
          />
        ))}
      </div>
      <div className="sticky bottom-0 z-[2] flex flex-wrap items-center gap-3 border-t border-clinical-border bg-clinical-surface py-3">
        <Button type="submit" disabled={mutation.isPending || Object.keys(edits).length === 0}>
          {mutation.isPending ? (
            <>
              <ActivityIcon kind="upload" size={16} className="text-current" />
              <span>Salvando...</span>
            </>
          ) : (
            "Salvar provedores de IA"
          )}
        </Button>
        {saved.scribe && (
          <Link to="/chat" search={{ new: 1 }} className="text-sm font-medium underline">
            Testar no Assistente Clínico
          </Link>
        )}
        <ErrorNotice
          error={mutation.error}
          message="Não foi possível salvar as configurações de IA. Elas continuam como estavam."
        />
      </div>
    </form>
  );
}

function ProviderFields({
  role,
  managed,
  saved,
  value,
  disabled,
  onChange,
}: {
  role: AiRole;
  managed: boolean;
  saved: (typeof PublicClinicianAiSettings.Type)[AiRole];
  value: ProviderForm;
  disabled: boolean;
  onChange: (value: ProviderForm) => void;
}) {
  const label = role === "scribe" ? "Rascunho clínico" : aiRoleLabels[role];
  if (managed)
    return (
      <fieldset className="min-w-0 rounded-md border border-clinical-border p-3">
        <legend className="px-1 font-medium">{label}</legend>
        <p className="text-sm text-clinical-muted">
          Gerenciado pelo servidor ·{" "}
          {value.kind === "nemotron"
            ? "NVIDIA Nemotron"
            : value.kind === "d1_2b"
              ? "Liquid d1-2B"
              : "Inkling 2 Mini"}
        </p>
      </fieldset>
    );
  return (
    <fieldset
      disabled={disabled}
      className="grid min-w-0 content-start gap-3 rounded-md border border-clinical-border-strong p-3"
    >
      <legend className="px-1 font-medium">{label}</legend>
      <Field label="Provedor">
        <Select
          aria-label="Provedor"
          value={value.kind}
          onChange={(event) => {
            const kind = event.target.value;
            if (
              kind === "disabled" ||
              kind === "local" ||
              kind === "cloud_zdr" ||
              (role === "stt" && kind === "nemotron") ||
              (role === "deidentifier" && kind === "openmed_pii") ||
              ((role === "score_router" || role === "rx_selector") && kind === "d1_2b")
            ) {
              onChange(saved?.kind === kind ? providerForm(saved) : emptyProvider(kind));
            }
          }}
        >
          <option value="disabled">Sem provedor</option>
          <option value="local" disabled={role === "score_router"}>
            Provedor Local
          </option>
          {role === "stt" ? <option value="nemotron">NVIDIA Nemotron</option> : null}
          {role === "deidentifier" ? (
            <option value="openmed_pii">OpenMed PII Português (568M · CPU)</option>
          ) : null}
          {role === "score_router" || role === "rx_selector" ? (
            <option value="d1_2b">Liquid d1-2B Q8_0 (Decision Model CPU)</option>
          ) : null}
          <option
            value="cloud_zdr"
            disabled={role === "stt" || role === "deidentifier" || role === "score_router"}
          >
            Nuvem sem retenção de dados (Cloud ZDR)
          </option>
        </Select>
      </Field>
      {value.kind === "cloud_zdr" ? (
        <p className="text-xs text-clinical-muted">
          Na nuvem sem retenção de dados (ZDR, de Zero Data Retention), o provedor se compromete a
          não armazenar o conteúdo enviado. A pseudonimização local continua sendo o padrão antes do
          envio.
        </p>
      ) : null}
      {role === "stt" || role === "deidentifier" ? (
        <p className="text-xs text-clinical-muted">
          A opção de nuvem fica indisponível nesta função:{" "}
          {role === "stt"
            ? "o áudio da consulta permanece no servidor da clínica."
            : "a remoção de identificadores precisa acontecer localmente, antes de qualquer envio."}
        </p>
      ) : null}
      {role === "stt" ? (
        <p className="text-xs text-clinical-muted">
          {value.kind === "nemotron"
            ? "Transcrição e identificação de até quatro vozes em português brasileiro. O áudio permanece no servidor da clínica."
            : "O áudio permanece no servidor da clínica."}
        </p>
      ) : null}
      {role === "deidentifier" ? (
        <p className="text-xs text-clinical-muted">
          {value.kind === "openmed_pii"
            ? "OpenMed PII roda localmente na CPU (FP32), sem disputar VRAM com o modelo de geração. Instale, teste e ative em Recursos locais antes de salvar."
            : "Um modelo pequeno roda no servidor da clínica e remove identificadores pessoais antes das requisições que exigem pseudonimização."}
        </p>
      ) : null}
      {(role === "score_router" || role === "rx_selector") && value.kind === "d1_2b" ? (
        <p className="text-xs text-clinical-muted">
          Modelo de decisão Liquid d1-2B roda no processador do servidor da clínica e escolhe a
          calculadora em uma única avaliação.
        </p>
      ) : null}
      {role === "score_extractor" ? (
        <p className="text-xs text-clinical-muted">
          Opcional. Reutiliza o modelo de rascunho clínico quando desativado. Executa apenas a
          calculadora escolhida pelo médico ou modelo de decisão.
        </p>
      ) : null}
      {role === "score_router" && value.kind !== "d1_2b" && (
        <p className="text-xs text-clinical-muted">
          A seleção automática exige o modelo de decisão d1-2B. O cálculo sob demanda continua
          disponível.
        </p>
      )}
      {value.kind === "local" && (role === "scribe" || role === "score_extractor") && (
        <Field label="Chamada de calculadora">
          <Select
            value={value.calculatorTools ?? "native"}
            onChange={(event) =>
              onChange({
                ...value,
                calculatorTools: event.target.value === "structured" ? "structured" : "native",
              })
            }
          >
            <option value="native">Ferramenta nativa (tool calling)</option>
            <option value="structured">Entrada estruturada (compatibilidade)</option>
          </Select>
        </Field>
      )}
      {value.kind === "local" || value.kind === "cloud_zdr" ? (
        <>
          <Field label="URL do provedor">
            <Input
              inputMode="url"
              value={value.baseUrl}
              onChange={(event) => onChange({ ...value, baseUrl: event.target.value })}
            />
          </Field>
          <Field label="Modelo">
            <Input
              value={value.model}
              onChange={(event) => onChange({ ...value, model: event.target.value })}
            />
          </Field>
        </>
      ) : null}
      {value.kind === "local" ? (
        <>
          <Field
            label={
              value.hasApiKey ? "Chave de API local cadastrada" : "Chave de API local (opcional)"
            }
          >
            <Input
              type="password"
              autoComplete="new-password"
              disabled={value.removeKey}
              value={value.apiKey}
              onChange={(event) => onChange({ ...value, apiKey: event.target.value })}
            />
          </Field>
          {value.hasApiKey ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={value.removeKey}
                onChange={(event) => onChange({ ...value, removeKey: event.target.checked })}
              />
              Remover chave cadastrada
            </label>
          ) : null}
        </>
      ) : null}
      {value.kind === "cloud_zdr" ? (
        <>
          <Field label="Identificador do provedor">
            <Input
              value={value.providerId}
              onChange={(event) => onChange({ ...value, providerId: event.target.value })}
            />
          </Field>
          <Field label="Referência da chave no servidor">
            <Input
              value={value.apiKeyRef}
              autoComplete="off"
              onChange={(event) => onChange({ ...value, apiKeyRef: event.target.value })}
            />
          </Field>
          <Field label="Identificador da lista autorizada">
            <Input
              value={value.zdrAllowlistId}
              onChange={(event) => onChange({ ...value, zdrAllowlistId: event.target.value })}
            />
          </Field>
          <Field label="Proteção de texto clínico">
            <Select
              value={value.requireDeidentification ? "redact" : "direct"}
              onChange={(event) =>
                onChange({ ...value, requireDeidentification: event.target.value !== "direct" })
              }
            >
              <option value="redact">Pseudonimização local (padrão)</option>
              <option value="direct">Texto direto (autorização do operador)</option>
            </Select>
          </Field>
          <p className="text-xs text-clinical-muted">
            Texto direto pode conter dados identificáveis. Exige autorização específica do servidor
            para a credencial e rota, além de avaliação da necessidade e dos termos de tratamento.
            {role === "scribe" && !value.requireDeidentification
              ? " Esta configuração também se aplica ao Assistente Clínico."
              : null}
          </p>
        </>
      ) : null}
    </fieldset>
  );
}
