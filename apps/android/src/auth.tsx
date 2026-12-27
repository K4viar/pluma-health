import { useEffect, useRef, useState } from "react";
import { AppState, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import {
  generateGoogleHandoffPkce,
  googleHandoffPaths,
  googleHandoffSchemas,
  isValidGoogleHandoffStartUrl,
} from "@pluma/client-runtime/google-auth";
import type { PublicAuthProfile } from "@pluma/contracts/auth";
import { PlumaEnvironmentResponseSchema } from "@pluma/contracts/environment";
import type { Role } from "@pluma/contracts/permissions";
import type { VaultStatus } from "@pluma/contracts/vault";
import { formatUserError } from "@pluma/shared/errors";
import { Icon } from "./icons";
import { useTheme } from "./theme";
import {
  Action,
  ActionRow,
  AuthFrame,
  Avatar,
  Banner,
  Divider,
  Field,
  Message,
  Section,
  SwitchRow,
} from "./ui";
import { platform, type Hub } from "./hub";

export const friendlyError = (error: unknown) => formatUserError(error);

function roleLabel(role: Role): string {
  return {
    admin: "Administrador",
    clinician: "Médico/Clínico",
    reception: "Recepção",
    viewer: "Somente leitura",
  }[role];
}

async function submitTask(
  task: () => Promise<unknown>,
  failure: (message: string) => void,
  settled: () => void,
) {
  try {
    await task();
  } catch (cause) {
    failure(friendlyError(cause));
  } finally {
    settled();
  }
}

export function useSubmit() {
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<unknown>) {
    if (active.current) return;
    active.current = true;
    setPending(true);
    setError("");
    await submitTask(task, setError, () => {
      active.current = false;
      setPending(false);
    });
  }
  return { pending, error, run };
}

type FormProps = { hub: Hub; refresh: () => Promise<void>; disconnect: () => void };

type PendingGoogleHandoff = {
  readonly handoffId: string;
  readonly verifier: string;
  readonly expiresAt: number;
};

async function startAndroidGoogleHandoff(
  hub: Hub,
  onCreated: (handoff: PendingGoogleHandoff) => void,
  onCancel: (handoff: PendingGoogleHandoff) => void,
) {
  const digest = platform.sha256Base64Url
    ? (value: string) => platform.sha256Base64Url!(value)
    : undefined;
  const { verifier, challenge } = await generateGoogleHandoffPkce(digest);
  const started = await hub.request(googleHandoffPaths.start, googleHandoffSchemas.start, {
    method: "POST",
    body: { challenge, client: "android" },
  });
  if (!isValidGoogleHandoffStartUrl(started.authorizeUrl, hub.origin)) {
    throw new Error("Endereço de autenticação Google inválido.");
  }
  const created: PendingGoogleHandoff = {
    handoffId: started.handoffId,
    verifier,
    expiresAt: Date.parse(started.expiresAt),
  };
  onCreated(created);
  try {
    await Linking.openURL(started.authorizeUrl);
  } catch (error) {
    onCancel(created);
    throw error;
  }
}

function AndroidGoogleSignIn({ hub, refresh }: { hub: Hub; refresh: () => Promise<void> }) {
  const [enabled, setEnabled] = useState(false);
  const [starting, setStarting] = useState(false);
  const [pending, setPending] = useState<PendingGoogleHandoff | null>(null);
  const [error, setError] = useState("");
  const pendingRef = useRef<PendingGoogleHandoff | null>(null);
  const exchangingRef = useRef(false);

  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    const controller = new AbortController();
    void hub
      .request("/api/environment", PlumaEnvironmentResponseSchema, { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) {
          setEnabled(Boolean(response.environment.capabilities.googleSignIn));
        }
        return undefined;
      })
      .catch(() => {
        if (!controller.signal.aborted) setEnabled(false);
      });
    return () => controller.abort();
  }, [hub]);

  useEffect(() => {
    return () => {
      const current = pendingRef.current;
      if (!current) return;
      void hub
        .request(googleHandoffPaths.cancel, googleHandoffSchemas.cancel, {
          method: "POST",
          body: { handoffId: current.handoffId, verifier: current.verifier },
        })
        .catch(() => undefined);
    };
  }, [hub]);

  useEffect(() => {
    if (!pending) return undefined;
    let active = true;
    const poll = () => {
      if (!active || exchangingRef.current) return;
      if (Date.now() >= pending.expiresAt) {
        setPending(null);
        setError("A autenticação com Google expirou. Tente novamente.");
        return;
      }
      exchangingRef.current = true;
      void hub
        .request(googleHandoffPaths.exchange, googleHandoffSchemas.exchange, {
          method: "POST",
          body: { handoffId: pending.handoffId, verifier: pending.verifier },
        })
        .then(
          async (result) => {
            exchangingRef.current = false;
            if (!active) return undefined;
            if (result.status === "authenticated") {
              setPending(null);
              await refresh();
            } else if (result.status === "failed") {
              setPending(null);
              setError(
                "Não foi possível entrar com Google. Confira o vínculo da conta ou use sua senha.",
              );
            }
            return undefined;
          },
          (cause: unknown) => {
            exchangingRef.current = false;
            if (!active) return;
            setPending(null);
            setError(friendlyError(cause));
          },
        );
    };
    const timer = setInterval(() => {
      poll();
    }, 1500);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") poll();
    });
    return () => {
      active = false;
      clearInterval(timer);
      subscription.remove();
    };
  }, [hub, pending, refresh]);

  if (!enabled) return null;

  const cancel = (target: PendingGoogleHandoff | null = pending) => {
    setPending(null);
    if (!target) return;
    void hub
      .request(googleHandoffPaths.cancel, googleHandoffSchemas.cancel, {
        method: "POST",
        body: { handoffId: target.handoffId, verifier: target.verifier },
      })
      .catch(() => undefined);
  };

  const start = () => {
    if (starting) return;
    setStarting(true);
    setError("");
    void startAndroidGoogleHandoff(hub, setPending, cancel).then(
      () => setStarting(false),
      (cause: unknown) => {
        setPending(null);
        setError(
          cause instanceof Error && cause.message
            ? friendlyError(cause)
            : "Não foi possível abrir o navegador para entrar com Google.",
        );
        setStarting(false);
      },
    );
  };

  return (
    <View style={styles.googleBox}>
      {error ? <Banner tone="danger">{error}</Banner> : null}
      {pending ? (
        <Section subtle title="Aguardando Google">
          <Message activity="await">
            Conclua o acesso no navegador do sistema e retorne ao aplicativo.
          </Message>
          <ActionRow>
            <Action
              variant="secondary"
              size="sm"
              label="Gerar novo link"
              disabled={starting}
              onPress={() => {
                cancel();
                start();
              }}
            />
            <Action variant="ghost" size="sm" label="Cancelar" onPress={() => cancel()} />
          </ActionRow>
        </Section>
      ) : (
        <Action
          variant="secondary"
          fullWidth
          size="lg"
          label="Entrar com Google"
          loading={starting}
          disabled={starting}
          onPress={() => start()}
        />
      )}
    </View>
  );
}

export function Login({
  hub,
  refresh,
  disconnect,
  profiles,
  openCapture,
}: FormProps & { openCapture: () => void; profiles: readonly PublicAuthProfile[] }) {
  const { colors } = useTheme();
  const [profile, setProfile] = useState<PublicAuthProfile | undefined>(() =>
    profiles.length === 1 ? profiles[0] : undefined,
  );
  const [identifier, setIdentifier] = useState("");
  const [secret, setSecret] = useState("");
  const [pin, setPin] = useState(() =>
    profiles.length === 1 ? Boolean(profiles[0]?.hasPin && !profiles[0]?.pinLocked) : false,
  );
  const [pair, setPair] = useState(false);
  const [token, setToken] = useState("");
  const [deviceName, setDeviceName] = useState("");
  const [paired, setPaired] = useState("");
  const submit = useSubmit();
  const signIn = async () => {
    if (profile && pin) await hub.vault.signInPin({ userId: profile.id, pin: secret });
    else
      await hub.vault.signInPassword({
        ...(profile ? { userId: profile.id } : { identifier: identifier.trim() }),
        password: secret,
      });
    setSecret("");
    await refresh();
  };
  return (
    <AuthFrame
      icon={pair ? "key-round" : "lock-keyhole"}
      title={pair ? "Parear dispositivo" : profile ? profile.name : "Entrar no prontuário"}
      subtitle={
        pair
          ? "Valide um token gerado no computador principal da clínica."
          : "Pluma Health · Prontuário local criptografado"
      }
      origin={hub.origin}
      footer={
        <ActionRow>
          <Action
            variant="ghost"
            size="sm"
            icon="link-2"
            label="Captura por QR Code"
            onPress={openCapture}
          />
          <Action
            variant="ghost"
            size="sm"
            icon="log-out"
            label="Trocar servidor"
            onPress={disconnect}
          />
        </ActionRow>
      }
    >
      {pair ? (
        <View style={styles.stack}>
          <Field
            label="Token de pareamento"
            placeholder="pluma-..."
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            value={token}
            onChangeText={setToken}
          />
          <Field
            label="Nome deste dispositivo"
            placeholder="Ex.: Android consultório"
            value={deviceName}
            onChangeText={setDeviceName}
          />
          <Action
            fullWidth
            size="lg"
            icon="key-round"
            label="Validar token"
            loading={submit.pending}
            activity="vault"
            disabled={submit.pending || token.trim().length < 24}
            onPress={() =>
              void submit.run(async () => {
                const result = await hub.pairing.consumePairingToken({
                  token: token.trim(),
                  deviceName,
                });
                setPaired(result.message);
                setToken("");
                setPair(false);
              })
            }
          />
          <Action
            variant="secondary"
            fullWidth
            label="Voltar ao login"
            onPress={() => {
              setPair(false);
              setToken("");
            }}
          />
        </View>
      ) : (
        <View style={styles.stack}>
          {paired ? <Banner tone="success">{paired}</Banner> : null}
          <AndroidGoogleSignIn hub={hub} refresh={refresh} />
          {profiles.length > 0 ? (
            <View
              style={styles.profileList}
              accessibilityRole="radiogroup"
              accessibilityLabel="Perfis locais"
            >
              {profiles.map((p) => {
                const selected = profile?.id === p.id;
                const meta = [p.crm, p.specialty, roleLabel(p.role)].filter(Boolean).join(" · ");
                return (
                  <Pressable
                    key={p.id}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => {
                      setProfile(p);
                      setPin(p.hasPin && !p.pinLocked);
                      setSecret("");
                    }}
                    style={[
                      styles.profileCard,
                      {
                        backgroundColor: selected ? colors.primaryTint : colors.surface,
                        borderColor: selected ? colors.primary : colors.border,
                      },
                    ]}
                  >
                    <Avatar name={p.name} size={40} />
                    <View style={styles.profileCopy}>
                      <Text numberOfLines={1} style={[styles.profileName, { color: colors.text }]}>
                        {p.name}
                      </Text>
                      <Text numberOfLines={1} style={[styles.profileMeta, { color: colors.muted }]}>
                        {meta}
                      </Text>
                    </View>
                    {selected ? <Icon name="check" size={18} color={colors.primary} /> : null}
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <Message muted>
              Informe seu e-mail ou nome cadastrado e a senha do seu perfil clínico.
            </Message>
          )}
          {profile?.pinLocked ? (
            <Banner tone="warning">
              O PIN rápido foi bloqueado após 5 tentativas incorretas. Entre com sua senha para
              continuar.
            </Banner>
          ) : null}
          {!profile ? (
            <Field
              label="E-mail ou identificador"
              placeholder="ex.: maria@clinica.local"
              autoCapitalize="none"
              autoCorrect={false}
              value={identifier}
              onChangeText={setIdentifier}
            />
          ) : null}
          <Field
            label={pin ? "PIN rápido (4 a 6 dígitos)" : "Senha do perfil"}
            keyboardType={pin ? "number-pad" : "default"}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={pin ? 6 : undefined}
            value={secret}
            onChangeText={setSecret}
          />
          {submit.error ? <Banner tone="danger">{submit.error}</Banner> : null}
          <Action
            fullWidth
            size="lg"
            icon="lock-keyhole"
            label={pin ? "Desbloquear sessão" : "Entrar"}
            loading={submit.pending}
            activity="vault"
            disabled={submit.pending || !secret || (!profile && !identifier.trim())}
            onPress={() => void submit.run(signIn)}
          />
          <Divider />
          <ActionRow spread>
            {profile?.hasPin && !profile.pinLocked ? (
              <Action
                variant="ghost"
                size="sm"
                label={pin ? "Usar senha" : "Usar PIN rápido"}
                onPress={() => {
                  setPin(!pin);
                  setSecret("");
                }}
              />
            ) : (
              <View />
            )}
            <Action
              variant="ghost"
              size="sm"
              icon="key-round"
              label="Pareamento LAN/Tailscale"
              onPress={() => setPair(true)}
            />
          </ActionRow>
        </View>
      )}
    </AuthFrame>
  );
}

export function Unlock({
  hub,
  refresh,
  disconnect,
  status,
}: FormProps & { status: Extract<VaultStatus, { state: "locked" }> }) {
  const [password, setPassword] = useState("");
  const [key, setKey] = useState("");
  const [recover, setRecover] = useState(false);
  const submit = useSubmit();
  if (submit.pending) {
    return (
      <AuthFrame icon="shield" title="Verificando o cofre" origin={hub.origin}>
        <View accessible accessibilityLiveRegion="polite">
          <Message muted>Aguarde a verificação de integridade do cofre.</Message>
        </View>
      </AuthFrame>
    );
  }
  const primaryProfile = status.publicProfiles[0];
  return (
    <AuthFrame
      icon={recover ? "key-round" : "shield"}
      title={
        recover
          ? "Recuperar cofre"
          : primaryProfile
            ? `Olá, ${primaryProfile.displayName}`
            : "Desbloquear cofre"
      }
      subtitle={
        recover
          ? "Use a chave de recuperação de 256 bits para definir uma nova senha mestra."
          : "Cofre local bloqueado. Desbloqueie para acessar os prontuários."
      }
      origin={hub.origin}
      footer={
        <Action
          variant="ghost"
          size="sm"
          icon="log-out"
          label="Trocar servidor"
          onPress={disconnect}
        />
      }
    >
      <View style={styles.stack}>
        {status.methods.osKeyring && !recover ? (
          <Action
            variant="soft"
            fullWidth
            icon="shield"
            label="Desbloquear com cofre do sistema"
            loading={submit.pending}
            activity="vault"
            disabled={submit.pending}
            onPress={() =>
              void submit.run(async () => {
                await hub.vault.unlockOs();
                await refresh();
              })
            }
          />
        ) : null}
        {recover ? (
          <Field
            label="Chave de recuperação"
            placeholder="XXXX-XXXX-XXXX-..."
            value={key}
            onChangeText={setKey}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
          />
        ) : null}
        <Field
          label={recover ? "Nova senha mestra (mínimo 12 caracteres)" : "Senha mestra do cofre"}
          value={password}
          onChangeText={setPassword}
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />
        {submit.error ? <Banner tone="danger">{submit.error}</Banner> : null}
        <Action
          fullWidth
          size="lg"
          icon={recover ? "key-round" : "lock-keyhole"}
          label={recover ? "Recuperar e redefinir senha" : "Abrir cofre"}
          loading={submit.pending}
          activity="vault"
          disabled={submit.pending || !password || (recover && (!key || password.length < 12))}
          onPress={() =>
            void submit.run(async () => {
              if (recover)
                await hub.vault.unlockRecovery({ recoveryKey: key, newMasterPassword: password });
              else await hub.vault.unlock(password);
              await refresh();
            })
          }
        />
        <Divider />
        <Action
          variant="ghost"
          size="sm"
          label={recover ? "Usar senha mestra" : "Recuperar com chave de recuperação"}
          onPress={() => {
            setPassword("");
            setKey("");
            setRecover(!recover);
          }}
        />
      </View>
    </AuthFrame>
  );
}

export function Setup({
  hub,
  refresh,
  disconnect,
  createVault,
}: FormProps & { createVault: boolean }) {
  const { colors } = useTheme();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [master, setMaster] = useState("");
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [receipt, setReceipt] = useState("");
  const [saved, setSaved] = useState(false);
  const submit = useSubmit();
  if (receipt)
    return (
      <AuthFrame
        icon="key-round"
        title="Guarde a chave de recuperação"
        subtitle="Esta chave é exibida uma única vez. Sem ela e sem a senha mestra, não será possível recuperar o cofre."
      >
        <View style={styles.stack}>
          <Banner tone="warning" title="Chave de recuperação (256 bits)">
            <View
              style={[
                styles.receiptCodeBox,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <Text selectable style={[styles.receiptCode, { color: colors.text }]}>
                {receipt}
              </Text>
            </View>
          </Banner>
          <SwitchRow
            label="Confirmo que guardei a chave fora deste dispositivo"
            value={saved}
            onValueChange={setSaved}
          />
          <Action
            fullWidth
            size="lg"
            icon="check"
            label="Concluir e abrir prontuário"
            loading={submit.pending}
            activity="vault"
            disabled={!saved || submit.pending}
            onPress={() => void submit.run(refresh)}
          />
        </View>
      </AuthFrame>
    );
  return (
    <AuthFrame
      icon={createVault ? "shield" : "user-plus"}
      title={createVault ? "Configurar cofre local" : "Perfil clínico inicial"}
      subtitle={
        createVault
          ? "Prontuários criptografados com AES-256-GCM e Argon2id antes de qualquer gravação."
          : "Cadastre o primeiro administrador para acessar o prontuário."
      }
      origin={hub.origin}
      footer={
        <Action
          variant="ghost"
          size="sm"
          icon="log-out"
          label="Trocar servidor"
          onPress={disconnect}
        />
      }
    >
      <View style={styles.stack}>
        <Section subtle title="1. Administrador da clínica">
          <Field
            label="Nome completo"
            placeholder="Dra. Maria Silva"
            value={name}
            onChangeText={setName}
          />
          <Field
            label="E-mail"
            placeholder="maria@clinica.local"
            autoCapitalize="none"
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
          />
          <Field
            label="Senha do perfil (8 a 128 caracteres)"
            secureTextEntry
            value={password}
            onChangeText={setPassword}
            error={
              password.length > 128
                ? "A senha do perfil pode ter no máximo 128 caracteres."
                : createVault && password.length > 0 && password === master
                  ? "A senha do perfil deve ser diferente da senha mestra do cofre."
                  : undefined
            }
          />
          <Field
            label="PIN rápido opcional (4 a 6 dígitos)"
            placeholder="Ex.: 2468"
            secureTextEntry
            keyboardType="number-pad"
            value={pin}
            onChangeText={setPin}
            maxLength={6}
          />
        </Section>
        {createVault ? (
          <Section subtle title="2. Senha mestra do cofre">
            <Field
              label="Senha mestra (mínimo 12 caracteres)"
              secureTextEntry
              value={master}
              onChangeText={setMaster}
              error={
                master.length > 1024
                  ? "A senha mestra pode ter no máximo 1024 caracteres."
                  : undefined
              }
            />
            <Field
              label="Confirmar senha mestra"
              secureTextEntry
              value={confirm}
              onChangeText={setConfirm}
              error={
                confirm.length > 0 && master !== confirm ? "As senhas não coincidem." : undefined
              }
            />
          </Section>
        ) : null}
        {submit.error ? <Banner tone="danger">{submit.error}</Banner> : null}
        <Action
          fullWidth
          size="lg"
          icon={createVault ? "shield" : "user-plus"}
          label={createVault ? "Criar cofre e gerar chave" : "Criar administrador"}
          loading={submit.pending}
          activity="vault"
          disabled={
            submit.pending ||
            name.trim().length < 2 ||
            password.length < 8 ||
            password.length > 128 ||
            (createVault && password === master) ||
            (pin !== "" && !/^\d{4,6}$/.test(pin)) ||
            (createVault && (master.length < 12 || master.length > 1024 || master !== confirm))
          }
          onPress={() =>
            void submit.run(async () => {
              const profile = { name, email, password, ...(pin ? { pin } : {}) };
              if (createVault) {
                const result = await hub.vault.create({
                  profile,
                  masterPassword: master,
                  enableOsUnlock: false,
                });
                setMaster("");
                setConfirm("");
                setPassword("");
                setPin("");
                setReceipt(result.recoveryKey);
              } else {
                await hub.vault.setup(profile);
                await hub.vault.signInPassword({ identifier: email || name, password });
                await refresh();
              }
            })
          }
        />
      </View>
    </AuthFrame>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 14 },
  googleBox: { gap: 8 },
  profileList: { gap: 8 },
  profileCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
  },
  profileCopy: { flex: 1, minWidth: 0, gap: 2 },
  profileName: { fontSize: 15, fontWeight: "600" },
  profileMeta: { fontSize: 12 },
  receiptCodeBox: {
    marginTop: 6,
    borderRadius: 8,
    borderWidth: 1,
    padding: 10,
  },
  receiptCode: { fontFamily: "monospace", fontSize: 13, fontWeight: "700", letterSpacing: 0.6 },
});
