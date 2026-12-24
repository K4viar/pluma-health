import {
  initialProfessionalDocumentProfileForm,
  readProfessionalDocumentProfileForm,
  professionalCrmUfs,
} from "@pluma/contracts/clinical/document-identity";
import type { UserSession } from "@pluma/contracts/auth";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Field, Input, Panel, Select } from "../../components/ui/primitives";
import { changePassword, queryKeys, removeMyPin, setMyPin, updateMyProfile } from "../../lib/api";
import { nativeKeys } from "../../lib/native-private-state";
import { useWebSocketStatus } from "../websocket";
import { settingsRoles } from "./users-panel";

export function MyProfilePanel({ user }: { user: UserSession }) {
  const client = useQueryClient();
  const [name, setName] = useState(user.name);
  const [crm, setCrm] = useState(user.crm ?? "");
  const [specialty, setSpecialty] = useState(user.specialty ?? "");
  const [documentProfile, setDocumentProfile] = useState(() =>
    initialProfessionalDocumentProfileForm(user.professionalDocumentProfile),
  );

  const mutation = useMutation({
    mutationFn: () =>
      updateMyProfile({
        name: name.trim(),
        crm: crm.trim() || null,
        specialty: specialty.trim() || null,
        professionalDocumentProfile: readProfessionalDocumentProfileForm(documentProfile),
      }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.session }),
        client.invalidateQueries({ queryKey: queryKeys.authProfiles }),
        client.invalidateQueries({ queryKey: nativeKeys.status }),
      ]);
    },
  });

  return (
    <Panel>
      <h2 className="text-lg font-semibold">Meu perfil clínico</h2>
      <p className="mt-1 text-sm text-clinical-muted">
        Perfil de acesso:{" "}
        {settingsRoles.find((role) => role.value === user.role)?.label ?? user.role}
      </p>
      <form
        className="mt-4 grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate();
        }}
      >
        <Field label="Nome completo">
          <Input
            required
            minLength={2}
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="CRM / UF">
            <Input
              maxLength={120}
              placeholder="CRM/SP 123456"
              value={
                documentProfile.enabled
                  ? [documentProfile.crmUf, documentProfile.crmNumber].filter(Boolean).join(" ")
                  : crm
              }
              disabled={documentProfile.enabled}
              onChange={(event) => setCrm(event.target.value)}
            />
          </Field>
          <Field label="Especialidade">
            <Input
              maxLength={120}
              placeholder="Clínica Médica"
              value={specialty}
              onChange={(event) => setSpecialty(event.target.value)}
            />
          </Field>
        </div>
        <fieldset className="grid gap-3 rounded border border-clinical-border p-3">
          <legend className="text-sm font-semibold">Identificação para documentos médicos</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={documentProfile.enabled}
              onChange={(event) =>
                setDocumentProfile((p) => ({ ...p, enabled: event.target.checked }))
              }
            />
            Informar e confirmar meu perfil profissional
          </label>
          <p className="text-xs text-clinical-muted">
            Dados autodeclarados; o Pluma não verifica a inscrição no conselho. Sem esse perfil, o
            registro clínico interno permanece disponível.
          </p>
          {documentProfile.enabled && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Número do CRM">
                  <Input
                    required
                    value={documentProfile.crmNumber}
                    inputMode="numeric"
                    onChange={(event) =>
                      setDocumentProfile((p) => ({ ...p, crmNumber: event.target.value }))
                    }
                  />
                </Field>
                <Field label="UF do CRM">
                  <Select
                    required
                    value={documentProfile.crmUf}
                    onChange={(event) =>
                      setDocumentProfile((p) => ({ ...p, crmUf: event.target.value }))
                    }
                  >
                    <option value="">Selecionar</option>
                    {professionalCrmUfs.map((uf) => (
                      <option key={uf} value={uf}>
                        {uf}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Field label="RQE">
                <Select
                  required
                  value={documentProfile.rqeStatus}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "" || value === "number" || value === "none_declared")
                      setDocumentProfile((p) => ({ ...p, rqeStatus: value }));
                  }}
                >
                  <option value="">Conferir</option>
                  <option value="number">Possuo RQE</option>
                  <option value="none_declared">Não possuo RQE para informar</option>
                </Select>
              </Field>
              {documentProfile.rqeStatus === "number" && (
                <Field label="Número do RQE">
                  <Input
                    required
                    inputMode="numeric"
                    value={documentProfile.rqeNumber}
                    onChange={(event) =>
                      setDocumentProfile((p) => ({ ...p, rqeNumber: event.target.value }))
                    }
                  />
                </Field>
              )}
              <Field label="Telefone profissional">
                <Input
                  type="tel"
                  value={documentProfile.phone}
                  onChange={(event) =>
                    setDocumentProfile((p) => ({ ...p, phone: event.target.value }))
                  }
                />
              </Field>
              <Field label="E-mail profissional">
                <Input
                  type="email"
                  value={documentProfile.email}
                  onChange={(event) =>
                    setDocumentProfile((p) => ({ ...p, email: event.target.value }))
                  }
                />
              </Field>
              <Field label="Endereço profissional">
                <Input
                  required
                  value={documentProfile.address}
                  onChange={(event) =>
                    setDocumentProfile((p) => ({ ...p, address: event.target.value }))
                  }
                />
              </Field>
            </>
          )}
        </fieldset>
        {mutation.error ? (
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {mutation.error.message}
          </p>
        ) : null}
        {mutation.isSuccess ? (
          <output className="block text-sm text-clinical-primary">Perfil atualizado.</output>
        ) : null}
        <div>
          <Button type="submit" disabled={mutation.isPending || name.trim().length < 2}>
            Salvar perfil
          </Button>
        </div>
      </form>
    </Panel>
  );
}

export function MyPinPanel({ user }: { user: UserSession }) {
  const client = useQueryClient();
  const [currentPassword, setCurrentPassword] = useState("");
  const [pin, setPin] = useState("");
  const [removePassword, setRemovePassword] = useState("");

  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.session }),
      client.invalidateQueries({ queryKey: queryKeys.authProfiles }),
      client.invalidateQueries({ queryKey: nativeKeys.status }),
    ]);

  const setMutation = useMutation({
    gcTime: 0,
    mutationFn: () => setMyPin(currentPassword, pin),
    onSuccess: refresh,
    onSettled: () => {
      setCurrentPassword("");
      setPin("");
    },
  });

  const removeMutation = useMutation({
    gcTime: 0,
    mutationFn: () => removeMyPin(removePassword),
    onSuccess: refresh,
    onSettled: () => setRemovePassword(""),
  });

  const pinValid = /^\d{4,6}$/u.test(pin);

  return (
    <Panel>
      <h2 className="text-lg font-semibold">Meu PIN rápido (4 a 6 dígitos)</h2>
      <p className="mt-1 text-sm text-clinical-muted">
        Permite retornar à sua sessão em ~1 segundo após bloquear com Ctrl+L. Após 5 erros
        consecutivos o PIN é apagado automaticamente, preservando sua senha.
      </p>
      <p className="mt-2 text-sm font-medium text-clinical-text">
        Status:{" "}
        {user.pinLocked
          ? "Bloqueado após 5 erros — defina um novo PIN abaixo"
          : user.hasPin
            ? `Ativo (${user.pinAttemptsRemaining} tentativas disponíveis)`
            : "Não configurado"}
      </p>
      <form
        autoComplete="off"
        className="mt-4 grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (pinValid) setMutation.mutate();
        }}
      >
        <Field label="Senha atual do perfil">
          <Input
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
        </Field>
        <Field label={user.hasPin ? "Novo PIN (4 a 6 dígitos)" : "Definir PIN (4 a 6 dígitos)"}>
          <Input
            type="password"
            inputMode="numeric"
            pattern="\d{4,6}"
            maxLength={6}
            required
            value={pin}
            onChange={(event) => setPin(event.target.value.replaceAll(/\D/gu, "").slice(0, 6))}
          />
        </Field>
        <div>
          <Button
            type="submit"
            disabled={setMutation.isPending || currentPassword.length === 0 || !pinValid}
          >
            {user.hasPin ? "Alterar meu PIN" : "Ativar meu PIN"}
          </Button>
        </div>
      </form>
      {user.hasPin ? (
        <form
          autoComplete="off"
          className="mt-4 flex flex-wrap items-end gap-3 border-t border-clinical-border pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            removeMutation.mutate();
          }}
        >
          <div className="min-w-48 flex-1">
            <Field label="Confirmar senha para remover PIN">
              <Input
                type="password"
                autoComplete="current-password"
                required
                value={removePassword}
                onChange={(event) => setRemovePassword(event.target.value)}
              />
            </Field>
          </div>
          <Button
            type="submit"
            variant="secondary"
            disabled={removeMutation.isPending || removePassword.length === 0}
          >
            Remover PIN
          </Button>
        </form>
      ) : null}
      {setMutation.error || removeMutation.error ? (
        <p role="alert" className="mt-3 text-sm text-clinical-danger-ink">
          {(setMutation.error ?? removeMutation.error)?.message}
        </p>
      ) : null}
      {setMutation.isSuccess ? (
        <output className="block mt-3 text-sm text-clinical-primary">PIN rápido atualizado.</output>
      ) : null}
      {removeMutation.isSuccess ? (
        <output className="block mt-3 text-sm text-clinical-primary">PIN rápido removido.</output>
      ) : null}
    </Panel>
  );
}

export function MyPasswordPanel() {
  const { renewSession } = useWebSocketStatus();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirmation, setConfirmation] = useState("");

  const mutation = useMutation({
    gcTime: 0,
    mutationFn: () => renewSession(() => changePassword(current, next)),
    onSettled: () => {
      setCurrent("");
      setNext("");
      setConfirmation("");
    },
  });

  return (
    <Panel>
      <h2 className="text-lg font-semibold">Alterar senha do meu perfil</h2>
      <p className="mt-1 text-sm text-clinical-muted">
        A alteração tem efeito imediato e encerra outras sessões desta conta. Esta é a credencial do
        seu perfil, separada da senha mestra do cofre.
      </p>
      <form
        className="mt-4 grid gap-4 md:grid-cols-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (next === confirmation) mutation.mutate();
        }}
      >
        <Field label="Senha atual">
          <Input
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(event) => setCurrent(event.target.value)}
          />
        </Field>
        <Field label="Nova senha (mínimo 8 caracteres)">
          <Input
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
            value={next}
            onChange={(event) => setNext(event.target.value)}
          />
        </Field>
        <Field label="Confirmar nova senha">
          <Input
            type="password"
            autoComplete="new-password"
            required
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </Field>
        <div className="md:col-span-3">
          <Button disabled={mutation.isPending || next.length < 8 || next !== confirmation}>
            Alterar senha
          </Button>
        </div>
      </form>
      {mutation.error ? (
        <p role="alert" className="mt-3 text-sm text-clinical-danger-ink">
          {mutation.error.message}
        </p>
      ) : null}
      {mutation.isSuccess ? (
        <output className="block mt-3 text-sm text-clinical-primary">
          Senha do perfil alterada.
        </output>
      ) : null}
    </Panel>
  );
}
