import {
  initialProfessionalDocumentProfileForm,
  readProfessionalDocumentProfileForm,
  professionalCrmUfs,
} from "@pluma/contracts/clinical/document-identity";
import { useState } from "react";
import { View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUserError } from "@pluma/shared/errors";
import { useClinicalAlert } from "../../clinical-alert";
import { FeedbackSlot, useSuccessNotice } from "../../feedback";
import { roleHasPermission, type Role } from "@pluma/contracts/permissions";
import { formatSessionDevice } from "@pluma/shared/session-device";
import type { UserSession } from "@pluma/contracts/auth";
import type { AppSettings } from "@pluma/contracts/settings";
import type { ScreenProps } from "../../navigation";
import type { Hub } from "../../hub";
import { Action, EmptyState, Field, Message, Section, SelectField } from "../../ui";
import { Choices, Load, Row, Save, dateTime } from "../controls";

const roles: ReadonlyArray<readonly [Role, string]> = [
  ["viewer", "Leitura"],
  ["reception", "Recepção"],
  ["clinician", "Profissional clínico"],
  ["admin", "Administrador"],
];
export function Profile({ hub, user }: ScreenProps) {
  const [name, setName] = useState(user.name),
    [crm, setCrm] = useState(user.crm ?? ""),
    [specialty, setSpecialty] = useState(user.specialty ?? "");
  const [documentProfile, setDocumentProfile] = useState(() =>
    initialProfessionalDocumentProfileForm(user.professionalDocumentProfile),
  );
  const [password, setPassword] = useState(""),
    [next, setNext] = useState(""),
    [confirm, setConfirm] = useState(""),
    [pinPassword, setPinPassword] = useState(""),
    [pin, setPin] = useState("");
  const profile = useQuery({ queryKey: ["profile"], queryFn: hub.session.getSession });
  return (
    <>
      <Section title="Meu perfil">
        <Field label="Nome" value={name} onChangeText={setName} />
        {!documentProfile.enabled && <Field label="CRM" value={crm} onChangeText={setCrm} />}
        <Field label="Especialidade" value={specialty} onChangeText={setSpecialty} />
        <Message>
          Identificação profissional autodeclarada. O Pluma não verifica inscrição no conselho. Sem
          perfil, mantenha o atendimento e registro clínico interno.
        </Message>
        <SelectField
          label="Perfil para documentos médicos"
          options={
            [
              ["internal", "Somente registro interno"],
              ["complete", "Informar e confirmar perfil"],
            ] as const
          }
          value={documentProfile.enabled ? "complete" : "internal"}
          onChange={(value) => setDocumentProfile((p) => ({ ...p, enabled: value === "complete" }))}
        />
        {documentProfile.enabled && (
          <>
            <Field
              label="Número do CRM"
              keyboardType="number-pad"
              value={documentProfile.crmNumber}
              onChangeText={(value) => setDocumentProfile((p) => ({ ...p, crmNumber: value }))}
            />
            <SelectField
              label="UF do CRM"
              options={professionalCrmUfs.map((uf) => [uf, uf] as const)}
              value={documentProfile.crmUf}
              onChange={(value) => setDocumentProfile((p) => ({ ...p, crmUf: value }))}
            />
            <SelectField
              label="RQE"
              options={
                [
                  ["", "Conferir"],
                  ["number", "Possuo RQE"],
                  ["none_declared", "Não possuo RQE para informar"],
                ] as const
              }
              value={documentProfile.rqeStatus}
              onChange={(value) => setDocumentProfile((p) => ({ ...p, rqeStatus: value }))}
            />
            {documentProfile.rqeStatus === "number" && (
              <Field
                label="Número do RQE"
                keyboardType="number-pad"
                value={documentProfile.rqeNumber}
                onChangeText={(value) => setDocumentProfile((p) => ({ ...p, rqeNumber: value }))}
              />
            )}
            <Field
              label="Telefone profissional"
              keyboardType="phone-pad"
              value={documentProfile.phone}
              onChangeText={(value) => setDocumentProfile((p) => ({ ...p, phone: value }))}
            />
            <Field
              label="E-mail profissional"
              keyboardType="email-address"
              value={documentProfile.email}
              onChangeText={(value) => setDocumentProfile((p) => ({ ...p, email: value }))}
            />
            <Field
              label="Endereço profissional"
              value={documentProfile.address}
              onChangeText={(value) => setDocumentProfile((p) => ({ ...p, address: value }))}
            />
          </>
        )}
        <Save
          label="Salvar perfil"
          successLabel="Perfil salvo"
          disabled={name.trim().length < 2}
          run={async () =>
            hub.session.updateMyProfile({
              name,
              crm,
              specialty,
              professionalDocumentProfile: readProfessionalDocumentProfileForm(documentProfile),
            })
          }
        />
      </Section>
      <Section title="Alterar senha">
        <Field label="Senha atual" value={password} onChangeText={setPassword} secureTextEntry />
        <Field label="Nova senha" value={next} onChangeText={setNext} secureTextEntry />
        <Field
          label="Confirme a nova senha"
          value={confirm}
          onChangeText={setConfirm}
          secureTextEntry
        />
        <Save
          label="Alterar senha"
          confirm="As outras sessões deste perfil serão revogadas."
          disabled={!password || next.length < 8 || next !== confirm}
          run={() => hub.session.changePassword(password, next)}
          done={() => {
            setPassword("");
            setNext("");
            setConfirm("");
          }}
        />
      </Section>
      <Section title="PIN de acesso">
        <Field
          label="Senha atual para o PIN"
          value={pinPassword}
          onChangeText={setPinPassword}
          secureTextEntry
        />
        <Field
          label="PIN (4 a 6 dígitos)"
          value={pin}
          onChangeText={setPin}
          secureTextEntry
          keyboardType="number-pad"
          maxLength={6}
        />
        <Save
          label="Salvar PIN"
          disabled={!pinPassword || !/^\d{4,6}$/.test(pin)}
          run={() => hub.session.setMyPin(pinPassword, pin)}
          done={() => {
            setPinPassword("");
            setPin("");
          }}
        />
        {profile.data?.user?.hasPin && (
          <Save
            variant="danger"
            label="Remover PIN"
            disabled={!pinPassword}
            confirm="Remover o PIN deste perfil?"
            run={() => hub.session.removeMyPin(pinPassword)}
            done={() => {
              setPinPassword("");
              setPin("");
            }}
          />
        )}
      </Section>
    </>
  );
}
const orgFields = [
  ["clinicName", "Clínica"],
  ["physicianName", "Profissional"],
  ["crmUf", "CRM/UF"],
  ["clinicAddress", "Endereço"],
  ["clinicPhone", "Telefone"],
  ["documentFooter", "Rodapé de documentos"],
] as const;
function ClinicForm({ initial, hub, write }: { initial: AppSettings; hub: Hub; write: boolean }) {
  const [clinic, setClinic] = useState(initial);
  return (
    <Section title="Dados da clínica">
      {orgFields.map(([key, label]) => (
        <Field
          key={key}
          label={label}
          value={clinic[key]}
          editable={write}
          onChangeText={(v) => setClinic({ ...clinic, [key]: v })}
        />
      ))}
      {write && (
        <Save
          label="Salvar dados da clínica"
          successLabel="Dados da clínica salvos"
          disabled={!clinic.clinicName.trim()}
          run={() => hub.settings.updateAppSettings(clinic)}
        />
      )}
    </Section>
  );
}
export function Clinic({ hub, user }: ScreenProps) {
  const q = useQuery({ queryKey: ["clinic"], queryFn: hub.settings.getAppSettings });
  const status = useQuery({ queryKey: ["server-status"], queryFn: hub.settings.getSettingsStatus });
  return (
    <>
      <Load query={q} skeleton="detail">
        {(initial) => (
          <ClinicForm
            initial={initial}
            hub={hub}
            write={roleHasPermission(user.role, "settings:manage")}
          />
        )}
      </Load>
      <Section title="Servidor da clínica">
        <Message>{hub.origin}</Message>
        <Load query={status}>
          {(s) => (
            <Message>
              {
                {
                  localhost: "Somente neste computador",
                  lan: "Rede local da clínica",
                  tailscale: "Tailscale",
                  custom: "Endereço personalizado",
                }[s.network.mode]
              }{" "}
              · Banco criptografado
            </Message>
          )}
        </Load>
      </Section>
    </>
  );
}
function TeamMember({
  hub,
  member,
  ownId,
  onRemoved,
}: {
  hub: Hub;
  member: UserSession;
  ownId: string;
  onRemoved: () => void;
}) {
  const isSelf = member.id === ownId;
  const [role, setRole] = useState(member.role),
    [pass, setPass] = useState(""),
    [reason, setReason] = useState("");
  const sessions = useQuery({
    queryKey: ["sessions", member.id],
    queryFn: () => hub.users.listUserSessions(member.id),
  });
  return (
    <Section title={member.name}>
      <SelectField label="Permissão" options={roles} value={role} onChange={setRole} />
      <Save
        variant="secondary"
        label="Alterar permissão"
        confirm={"Alterar as permissões de " + member.name + "?"}
        disabled={isSelf || role === member.role}
        run={() => hub.users.updateUserRole(member.id, { role })}
      />
      {!isSelf && (
        <>
          <Field
            label="Nova senha do usuário"
            secureTextEntry
            value={pass}
            onChangeText={setPass}
          />
          <Field label="Justificativa" value={reason} onChangeText={setReason} />
          <Save
            variant="secondary"
            label="Redefinir senha"
            confirm={"Redefinir a senha de " + member.name + " e revogar as sessões desse usuário?"}
            disabled={pass.length < 8 || reason.trim().length < 5}
            run={() =>
              hub.users.resetUserPassword(member.id, {
                newPassword: pass,
                reason,
                clearPinLock: true,
              })
            }
            done={() => {
              setPass("");
              setReason("");
            }}
          />
          <Save
            label="Remover usuário"
            variant="danger"
            confirm={
              member.name +
              " perderá o acesso ao cofre e todas as sessões ativas serão encerradas. O histórico clínico e a auditoria serão preservados."
            }
            run={() => hub.users.deleteUser(member.id)}
            done={onRemoved}
          />
        </>
      )}
      <Load query={sessions}>
        {(s) => (
          <>
            {!s.sessions.length && (
              <EmptyState title="Nenhuma sessão ativa">
                Sessões conectadas aparecerão aqui.
              </EmptyState>
            )}
            {s.sessions.map((i) => (
              <View key={i.id}>
                <Row
                  title={formatSessionDevice(i.userAgent)}
                  detail={"Expira em " + dateTime(i.expiresAt)}
                />
                <Save
                  variant="secondary"
                  label="Revogar sessão"
                  confirm="Encerrar o acesso neste dispositivo?"
                  run={() => hub.users.revokeUserSession(i.id)}
                />
              </View>
            ))}
          </>
        )}
      </Load>
    </Section>
  );
}
export function Team({ hub, user }: ScreenProps) {
  const users = useQuery({ queryKey: ["users"], queryFn: hub.users.listUsers });
  const [selected, setSelected] = useState(""),
    [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [password, setPass] = useState(""),
    [role, setRole] = useState<Role>("viewer");
  return (
    <>
      <Section title="Equipe">
        <Load query={users}>
          {(r) =>
            r.users.map((u) =>
              u.id === selected ? (
                <View key={u.id}>
                  <TeamMember
                    hub={hub}
                    member={u}
                    ownId={user.id}
                    onRemoved={() => setSelected("")}
                  />
                  <Action secondary label="Fechar detalhes" onPress={() => setSelected("")} />
                </View>
              ) : (
                <Row
                  key={u.id}
                  title={u.name}
                  detail={roles.find(([id]) => id === u.role)?.[1]}
                  onPress={() => setSelected(u.id)}
                />
              ),
            )
          }
        </Load>
      </Section>
      <Section title="Adicionar usuário">
        <Field label="Nome" value={name} onChangeText={setName} />
        <Field
          label="E-mail"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
        />
        <Field label="Senha inicial" secureTextEntry value={password} onChangeText={setPass} />
        <SelectField label="Permissão inicial" options={roles} value={role} onChange={setRole} />
        <Save
          label="Criar usuário"
          disabled={name.trim().length < 2 || password.length < 8}
          run={() => hub.users.createUser({ name, email, password, role })}
          done={() => {
            setName("");
            setEmail("");
            setPass("");
            setRole("viewer");
          }}
        />
      </Section>
    </>
  );
}
export function VaultSecurity({ hub }: ScreenProps) {
  const q = useQuery({ queryKey: ["vault-status"], queryFn: () => hub.vault.status() });
  const [osPass, setOsPass] = useState(""),
    [pass, setPass] = useState(""),
    [next, setNext] = useState(""),
    [repeat, setRepeat] = useState(""),
    [recoveryPass, setRecoveryPass] = useState(""),
    [recovery, setRecovery] = useState("");
  return (
    <Load query={q} skeleton="detail">
      {(s) =>
        s.managed ? (
          <Section title="Segurança do cofre hospedado">
            <Message>
              O serviço administra o cofre. Bloqueie sua sessão individual para encerrar o acesso.
            </Message>
          </Section>
        ) : s.state !== "unlocked" ? (
          <Section title="Segurança do cofre">
            <EmptyState title="Cofre bloqueado">
              Desbloqueie o cofre no computador servidor para alterar a segurança. Nenhuma alteração
              é possível enquanto ele estiver bloqueado.
            </EmptyState>
            <Action secondary label="Verificar novamente" onPress={() => void q.refetch()} />
          </Section>
        ) : (
          s.state === "unlocked" && (
            <>
              <Section title="Bloqueio por inatividade">
                <Message>
                  {s.inactivityTimeoutMinutes
                    ? "Bloqueio após " + s.inactivityTimeoutMinutes + " minutos."
                    : "Bloqueio por inatividade desativado."}
                </Message>
                <InactivityTimeout hub={hub} current={s.inactivityTimeoutMinutes} />
              </Section>
              <Section title="Visibilidade de perfis">
                <Save
                  variant="secondary"
                  label={
                    s.exposeProfilesOnLan
                      ? "Ocultar perfis na rede ou Tailscale"
                      : "Exibir perfis na rede ou Tailscale"
                  }
                  confirm="Alterar a visibilidade da lista de perfis na rede local ou Tailscale?"
                  run={() =>
                    hub.vault.setSecuritySettings({ exposeProfilesOnLan: !s.exposeProfilesOnLan })
                  }
                />
              </Section>
              {s.methods.osKeyringAvailable && (
                <Section title="Desbloqueio pelo sistema do servidor">
                  <Field
                    label="Senha mestra atual para o desbloqueio pelo sistema"
                    secureTextEntry
                    value={osPass}
                    onChangeText={setOsPass}
                  />
                  <Save
                    variant="secondary"
                    label={
                      s.methods.osKeyring
                        ? "Desativar desbloqueio pelo sistema do servidor"
                        : "Ativar desbloqueio pelo sistema do servidor"
                    }
                    disabled={!osPass}
                    confirm="Alterar o desbloqueio pelo sistema do servidor?"
                    run={() =>
                      hub.vault.setOsUnlock({
                        currentPassword: osPass,
                        enabled: !s.methods.osKeyring,
                      })
                    }
                    done={() => setOsPass("")}
                  />
                </Section>
              )}
              <Section title="Alterar senha mestra">
                <Field
                  label="Senha mestra atual"
                  secureTextEntry
                  value={pass}
                  onChangeText={setPass}
                />
                <Field
                  label="Nova senha mestra"
                  value={next}
                  onChangeText={setNext}
                  secureTextEntry
                />
                <Field
                  label="Confirme a senha mestra"
                  value={repeat}
                  onChangeText={setRepeat}
                  secureTextEntry
                />
                <Save
                  label="Alterar senha mestra"
                  disabled={!pass || next.length < 12 || next !== repeat}
                  confirm="Confirmar a alteração da senha mestra do cofre?"
                  run={() => hub.vault.recovery({ currentPassword: pass, newPassword: next })}
                  done={() => {
                    setPass("");
                    setNext("");
                    setRepeat("");
                  }}
                />
              </Section>
              <Section title="Chave de recuperação">
                <Field
                  label="Senha mestra atual para a chave de recuperação"
                  secureTextEntry
                  value={recoveryPass}
                  onChangeText={setRecoveryPass}
                />
                <Save
                  variant="secondary"
                  label="Gerar nova chave de recuperação"
                  disabled={!recoveryPass}
                  confirm="A chave anterior será invalidada. Guarde a nova chave em local seguro."
                  run={() => hub.vault.regenerateRecoveryKey(recoveryPass)}
                  done={(r) => {
                    setRecovery(r.recoveryKey);
                    setRecoveryPass("");
                  }}
                />
                {!!recovery && (
                  <>
                    <Message>{recovery}</Message>
                    <Action label="Já guardei a chave" onPress={() => setRecovery("")} />
                  </>
                )}
              </Section>
              <Section title="Bloquear cofre">
                <Save
                  variant="danger"
                  label="Bloquear cofre da clínica"
                  confirm="Todos os dispositivos deixarão de acessar o prontuário até que o cofre seja desbloqueado."
                  run={() => hub.vault.lock()}
                />
              </Section>
            </>
          )
        )
      }
    </Load>
  );
}

function InactivityTimeout({ hub, current }: { hub: Hub; current: 5 | 15 | 30 | null }) {
  const showAlert = useClinicalAlert();
  const queries = useQueryClient();
  const success = useSuccessNotice();
  const save = useMutation({
    mutationFn: (minutes: 5 | 15 | 30 | null) =>
      hub.vault.setSecuritySettings({ inactivityTimeoutMinutes: minutes }),
    onSuccess: async () => {
      await queries.invalidateQueries();
      success.show("Política de bloqueio alterada");
    },
  });
  const value = current === null ? "off" : String(current);
  return (
    <>
      <Choices
        label="Bloquear após"
        variant="segmented"
        values={[
          ["5", "5 min"],
          ["15", "15 min"],
          ["30", "30 min"],
          ["off", "Desativado"],
        ]}
        value={value}
        disabled={save.isPending}
        change={(next) => {
          if (next === value) return;
          const minutes = next === "off" ? null : next === "5" ? 5 : next === "15" ? 15 : 30;
          showAlert(
            "Bloqueio por inatividade",
            minutes
              ? `Bloquear o hub após ${minutes} minutos de inatividade?`
              : "Desativar o bloqueio por inatividade do hub?",
            [
              { text: "Cancelar", style: "cancel" },
              { text: "Alterar política", onPress: () => save.mutate(minutes) },
            ],
          );
        }}
      />
      {save.isPending && <Message>Alterando política…</Message>}
      <FeedbackSlot
        success={success.notice}
        error={save.error ? formatUserError(save.error) : null}
      />
    </>
  );
}
