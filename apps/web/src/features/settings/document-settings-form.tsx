import type { AppSettings } from "@pluma/contracts/settings";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button, Field, Input, Panel, Textarea } from "../../components/ui/primitives";
import { queryKeys, updateAppSettings } from "../../lib/api";
import { ErrorNotice } from "../ui-feedback";

export function DocumentSettingsForm({
  initial,
  editable,
}: {
  initial: AppSettings;
  editable: boolean;
}) {
  const client = useQueryClient();
  const [form, setForm] = useState(initial);
  const mutation = useMutation({
    mutationFn: () => updateAppSettings(form),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.appSettings }),
  });
  const fields: { key: keyof AppSettings; label: string }[] = [
    { key: "clinicName", label: "Nome da clínica" },
    { key: "physicianName", label: "Médico/profissional" },
    { key: "crmUf", label: "CRM/UF" },
    { key: "clinicPhone", label: "Telefone" },
    { key: "clinicAddress", label: "Endereço" },
  ];
  return (
    <Panel>
      <h2 className="text-lg font-semibold">Cabeçalho de documentos</h2>
      <p className="mt-1 text-sm text-clinical-muted">
        Usado como padrão na impressão quando nenhum timbrado da Biblioteca estiver selecionado.
        Timbrados personalizados (logo, margens e cor) ficam em Biblioteca → Timbrados.{" "}
        <Link to="/library" className="font-medium text-clinical-primary underline">
          Abrir Biblioteca
        </Link>
      </p>
      <form
        className="mt-4 grid gap-4 md:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        {fields.map((field) => (
          <Field key={field.key} label={field.label}>
            <Input
              disabled={!editable}
              required={field.key === "clinicName"}
              value={form[field.key]}
              onChange={(event) => setForm({ ...form, [field.key]: event.target.value })}
            />
          </Field>
        ))}
        <div className="md:col-span-2">
          <Field label="Rodapé/disclaimer">
            <Textarea
              disabled={!editable}
              maxLength={1000}
              value={form.documentFooter}
              onChange={(event) => setForm({ ...form, documentFooter: event.target.value })}
            />
          </Field>
        </div>
        {editable ? (
          <div className="md:col-span-2">
            <Button disabled={mutation.isPending}>Salvar configurações</Button>
          </div>
        ) : (
          <p className="text-sm text-clinical-muted">Visualização somente leitura.</p>
        )}
      </form>
      <ErrorNotice
        error={mutation.error}
        message="Não foi possível salvar o cabeçalho de documentos."
      />
      {mutation.isSuccess ? (
        <output className="block mt-3 text-sm text-clinical-primary">Configurações salvas.</output>
      ) : null}
    </Panel>
  );
}
