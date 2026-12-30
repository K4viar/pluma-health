import { roleSchema, type Role } from "@pluma/contracts/permissions";
import { formatSessionDevice } from "@pluma/shared/session-device";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useToast } from "@pluma/ui";
import { useState } from "react";
import { useConfirmDialog } from "../../components/confirm-dialog";
import { Button, Field, Input, Panel } from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import {
  createUser,
  deleteUser,
  listUserSessions,
  listUsers,
  queryKeys,
  resetUserPassword,
  revokeUserSession,
  updateUserRole,
} from "../../lib/api";

export const settingsRoles: { value: Role; label: string }[] = [
  { value: "clinician", label: "Médico/Clínico" },
  { value: "reception", label: "Recepção" },
  { value: "viewer", label: "Leitura" },
  { value: "admin", label: "Administrador" },
];

export function UsersPanel({ ownId }: { ownId: string | undefined }) {
  if (ownId !== undefined) return <UserManagement ownId={ownId} />;

  return (
    <Panel>
      <h2 className="text-lg font-semibold">Usuários e sessões</h2>
      <p className="mt-2 text-sm text-clinical-muted">
        Somente administradores podem gerenciar perfis e sessões.
      </p>
    </Panel>
  );
}

function UserManagement({ ownId }: { ownId: string }) {
  const { toast } = useToast();
  const setNotice = (title: string) => toast({ title, tone: "success" });
  const { confirm, dialog } = useConfirmDialog();
  const client = useQueryClient();
  const users = useQuery({ queryKey: queryKeys.users, queryFn: listUsers });
  const [name, setName] = useState("");
  const [crm, setCrm] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pin, setPin] = useState("");
  const [role, setRole] = useState<Role>("clinician");
  const [selected, setSelected] = useState<string | null>(null);
  const [reset, setReset] = useState<string | null>(null);

  const sessions = useQuery({
    queryKey: queryKeys.userSessions(selected ?? ""),
    queryFn: () => listUserSessions(selected!),
    enabled: Boolean(selected),
  });

  const pinValid = pin.length === 0 || /^\d{4,6}$/u.test(pin);

  const create = useMutation({
    gcTime: 0,
    mutationFn: () =>
      createUser({
        name: name.trim(),
        ...(crm.trim() ? { crm: crm.trim() } : {}),
        ...(specialty.trim() ? { specialty: specialty.trim() } : {}),
        ...(email.trim() ? { email: email.trim() } : {}),
        password,
        ...(pin.length > 0 ? { pin } : {}),
        role,
      }),
    onSuccess: () => {
      setName("");
      setCrm("");
      setSpecialty("");
      setEmail("");
      setPin("");
      setNotice("Perfil criado");
      void client.invalidateQueries({ queryKey: queryKeys.users });
      void client.invalidateQueries({ queryKey: queryKeys.authProfiles });
    },
    onSettled: () => {
      setPassword("");
      setConfirmation("");
    },
  });

  const update = useMutation({
    mutationFn: ({ id, value }: { id: string; value: Role }) => updateUserRole(id, { role: value }),
    onSuccess: () => {
      setNotice("Perfil atualizado");
      return client.invalidateQueries({ queryKey: queryKeys.users });
    },
  });

  const revoke = useMutation({
    mutationFn: ({ sessionId }: { userId: string; sessionId: string }) =>
      revokeUserSession(sessionId),
    onSuccess: (_data, { userId }) =>
      client.invalidateQueries({ queryKey: queryKeys.userSessions(userId) }),
  });

  const remove = useMutation({
    mutationFn: deleteUser,
    onSuccess: (_, removedId) => {
      if (selected === removedId) setSelected(null);
      if (reset === removedId) setReset(null);
      setNotice("Usuário removido");
      void client.invalidateQueries({ queryKey: queryKeys.users });
      void client.invalidateQueries({ queryKey: queryKeys.authProfiles });
    },
  });

  const handleRemove = async (target: { id: string; name: string }) => {
    const confirmed = await confirm({
      title: "Remover usuário?",
      description: `${target.name} perderá o acesso ao cofre e todas as sessões ativas serão encerradas. O histórico clínico e a auditoria serão preservados.`,
      confirmLabel: "Remover usuário",
      tone: "danger",
    });
    if (confirmed) remove.mutate(target.id);
  };

  return (
    <Panel>
      <h2 className="text-lg font-semibold">Usuários e sessões</h2>
      <form
        className="mt-4 grid gap-4 md:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (password === confirmation && pinValid) create.mutate();
        }}
      >
        <Field label="Nome">
          <Input
            required
            minLength={2}
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="CRM / UF (opcional)">
          <Input
            maxLength={120}
            placeholder="Ex.: CRM/SP 000000"
            value={crm}
            onChange={(event) => setCrm(event.target.value)}
          />
        </Field>
        <Field label="Especialidade (opcional)">
          <Input
            maxLength={120}
            placeholder="Ex.: Cardiologia"
            value={specialty}
            onChange={(event) => setSpecialty(event.target.value)}
          />
        </Field>
        <Field label="E-mail (opcional)">
          <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </Field>
        <Field label="Senha inicial">
          <Input
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Field label="Confirmar senha inicial">
          <Input
            type="password"
            autoComplete="new-password"
            required
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </Field>
        <Field label="PIN rápido opcional (4 a 6 dígitos)">
          <Input
            type="password"
            inputMode="numeric"
            maxLength={6}
            value={pin}
            onChange={(event) => setPin(event.target.value.replaceAll(/\D/gu, "").slice(0, 6))}
          />
        </Field>
        <Field label="Perfil">
          <select
            className="min-h-11 rounded-lg border border-clinical-border bg-clinical-surface p-2 text-sm text-clinical-text"
            value={role}
            onChange={(event) => setRole(Schema.decodeUnknownSync(roleSchema)(event.target.value))}
          >
            {settingsRoles.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </Field>
        <div className="md:col-span-2">
          <Button
            disabled={
              create.isPending || password.length < 8 || password !== confirmation || !pinValid
            }
          >
            Criar usuário
          </Button>
        </div>
      </form>
      <ErrorNotice
        error={create.error}
        message="Não foi possível criar o usuário. Confira os dados e tente novamente."
        className="mt-3"
      />
      <div className="mt-5 grid gap-3">
        <ErrorNotice
          error={users.error}
          message="Não foi possível carregar os usuários."
          onRetry={() => void users.refetch()}
        />
        <ErrorNotice
          error={update.error ?? remove.error}
          message="Não foi possível atualizar o usuário. Ele continua como estava."
        />
        {users.isPending ? <RowsSkeleton label="Carregando usuários" rows={3} /> : null}
      </div>
      <ul className="mt-3 grid gap-3">
        {users.data?.users.map((user) => (
          <li key={user.id} className="rounded-lg border border-clinical-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-medium">{user.name}</p>
                <p className="break-all text-sm text-clinical-muted">
                  {[user.crm, user.specialty, user.email || null].filter(Boolean).join(" · ") ||
                    "Perfil local"}
                  {" · "}
                  {user.pinLocked ? "PIN bloqueado" : user.hasPin ? "PIN ativo" : "Sem PIN"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={"Perfil de " + user.name}
                  className="rounded-lg border border-clinical-border bg-clinical-surface p-2 text-sm text-clinical-text"
                  value={user.role}
                  disabled={user.id === ownId || update.isPending}
                  onChange={async (event) => {
                    const value = Schema.decodeUnknownSync(roleSchema)(event.target.value);
                    // Granting administrator is security-sensitive: confirm in
                    // the same pattern as other irreversible actions. The
                    // select stays on the current role until confirmed.
                    if (value === "admin" && user.role !== "admin") {
                      const confirmed = await confirm({
                        title: "Tornar administrador?",
                        description: `${user.name} terá acesso total, incluindo gerenciar usuários, chaves e configurações do cofre.`,
                        confirmLabel: "Tornar administrador",
                        tone: "danger",
                      });
                      if (!confirmed) return;
                    }
                    update.mutate({ id: user.id, value });
                  }}
                >
                  {settingsRoles.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <Button
                  variant="secondary"
                  onClick={() => setSelected(selected === user.id ? null : user.id)}
                >
                  {selected === user.id ? "Ocultar sessões" : "Gerenciar sessões"}
                </Button>
                {user.id !== ownId ? (
                  <>
                    <Button
                      variant="secondary"
                      onClick={() => setReset(reset === user.id ? null : user.id)}
                    >
                      Redefinir senha
                    </Button>
                    <Button
                      variant="danger"
                      disabled={remove.isPending}
                      onClick={() => void handleRemove(user)}
                    >
                      Remover usuário
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
            {selected === user.id ? (
              <div className="mt-3 grid gap-2">
                <ErrorNotice
                  error={revoke.variables?.userId === user.id ? revoke.error : null}
                  message="Não foi possível revogar a sessão. Ela continua ativa."
                />
                {sessions.isLoading ? (
                  <RowsSkeleton label="Carregando sessões" rows={2} />
                ) : sessions.isError ? (
                  <ErrorNotice
                    error={sessions.error}
                    message="Não foi possível carregar as sessões deste usuário."
                    onRetry={() => void sessions.refetch()}
                  />
                ) : sessions.data?.sessions.length ? (
                  sessions.data.sessions.map((session) => (
                    <div
                      key={session.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2 text-sm"
                    >
                      <span title={session.userAgent ?? undefined}>
                        {new Date(session.createdAt).toLocaleString("pt-BR")} ·{" "}
                        {formatSessionDevice(session.userAgent)}
                      </span>
                      <Button
                        variant="secondary"
                        disabled={revoke.isPending}
                        onClick={async () => {
                          const confirmed = await confirm({
                            title: "Revogar sessão?",
                            description:
                              "O dispositivo desta sessão será desconectado e precisará entrar novamente.",
                            confirmLabel: "Revogar sessão",
                            tone: "danger",
                          });
                          if (confirmed) revoke.mutate({ userId: user.id, sessionId: session.id });
                        }}
                      >
                        Revogar sessão
                      </Button>
                    </div>
                  ))
                ) : (
                  <p className="text-sm text-clinical-muted">Nenhuma sessão ativa.</p>
                )}
              </div>
            ) : null}
            {reset === user.id ? (
              <PasswordResetForm
                userId={user.id}
                onClose={() => setReset(null)}
                onSaved={() => setNotice("Senha redefinida")}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {dialog}
    </Panel>
  );
}

function PasswordResetForm({
  userId,
  onClose,
  onSaved,
}: {
  userId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const client = useQueryClient();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [reason, setReason] = useState("");

  const mutation = useMutation({
    gcTime: 0,
    mutationFn: () =>
      resetUserPassword(userId, { newPassword: password, reason, clearPinLock: true }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.userSessions(userId) });
      void client.invalidateQueries({ queryKey: queryKeys.users });
      onSaved();
      onClose();
    },
    onSettled: () => {
      setPassword("");
      setConfirmation("");
      setReason("");
    },
  });

  return (
    <form
      autoComplete="off"
      className="mt-4 grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (password === confirmation) mutation.mutate();
      }}
    >
      <p className="text-sm text-clinical-muted">
        A redefinição encerra todas as sessões desta conta, limpa eventual bloqueio de PIN e
        registra o motivo na auditoria.
      </p>
      <Field label="Nova senha temporária">
        <Input
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={128}
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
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
      <Field label="Motivo auditável">
        <Input
          minLength={5}
          maxLength={500}
          required
          value={reason}
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
      <ErrorNotice error={mutation.error} message="Não foi possível redefinir a senha." />
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={
            mutation.isPending ||
            password !== confirmation ||
            password.length < 8 ||
            reason.trim().length < 5
          }
        >
          Confirmar redefinição
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
