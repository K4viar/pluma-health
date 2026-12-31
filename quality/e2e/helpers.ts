import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
export const vaultRecoveryPassphrase = "e2e-native-vault-recovery-password";
/** Distinct from the profile password, as onboarding now requires. */
export const vaultMasterPassphrase = "e2e-native-vault-master-password";
export const apiBaseUrl = process.env.PLUMA_TEST_API_URL ?? "http://127.0.0.1:18877";

export async function createManualPairingToken(page: Page, label: string): Promise<string> {
  const response = await page.request.post(`${apiBaseUrl}/api/pairing-tokens`, {
    headers: { Origin: new URL(page.url()).origin },
    data: { label, ttlMinutes: 10 },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).token;
}

const adminName = "Dra. E2E";
const adminPassword = vaultRecoveryPassphrase;

export async function setupFirstAdmin(
  page: Page,
  {
    origin = "",
    axeLegacyMode = false,
    auditOnboarding = true,
    legacyOnboarding = false,
  }: {
    origin?: string;
    axeLegacyMode?: boolean;
    auditOnboarding?: boolean;
    /** Previous packaged build: master password doubled as profile password. */
    legacyOnboarding?: boolean;
  } = {},
) {
  await page.goto(origin + "/setup");
  await expect(
    page.getByRole("button", { name: "Criar cofre e gerar chave de recuperação", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Nome completo", { exact: true }).fill(adminName);
  if (legacyOnboarding) {
    await page
      .getByLabel("Senha mestra (12 a 128 caracteres)", { exact: true })
      .or(page.getByLabel("Senha mestra (mínimo 12 caracteres)", { exact: true }))
      .fill(adminPassword);
    await page.getByLabel("Confirmar senha mestra", { exact: true }).fill(adminPassword);
  } else {
    await page
      .getByLabel("Senha do perfil (8 a 128 caracteres)", { exact: true })
      .fill(adminPassword);
    await page.getByLabel("Confirmar senha do perfil", { exact: true }).fill(adminPassword);
    await page
      .getByLabel("Senha mestra (mínimo 12 caracteres)", { exact: true })
      .fill(vaultMasterPassphrase);
    await page.getByLabel("Confirmar senha mestra", { exact: true }).fill(vaultMasterPassphrase);
  }
  if (auditOnboarding) await expectNoSeriousAccessibilityViolations(page, axeLegacyMode);
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && response.url().endsWith("/api/vault/create"),
      { timeout: 30_000 },
    ),
    page
      .getByRole("button", { name: "Criar cofre e gerar chave de recuperação", exact: true })
      .click(),
  ]);
  if (!created.ok()) {
    throw new Error(
      `POST /api/vault/create failed with ${created.status()}: ${await created.text()}`,
    );
  }
  await expect(
    page.getByRole("heading", { name: "Guarde sua Chave de Recuperação", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("vault-recovery-key")).toBeVisible();
  if (auditOnboarding) await expectNoSeriousAccessibilityViolations(page, axeLegacyMode);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Concluir e abrir prontuário", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await page.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/u);
}

export async function signInAsAdmin(page: Page, origin = "") {
  await signIn(page, { name: adminName, password: adminPassword }, origin);
}

export async function signIn(
  page: Page,
  credentials: { name?: string; email?: string; password: string },
  origin = "",
) {
  await page.goto(origin + "/login");
  const passwordInput = page.getByLabel("Senha do perfil", { exact: true });
  const pinInput = page.getByLabel("PIN rápido (4 a 6 dígitos)", { exact: true });
  const profileGroup = page.getByRole("radiogroup", { name: "Perfis locais" });
  await expect(profileGroup.or(passwordInput).or(pinInput).first()).toBeVisible();
  if (credentials.name && (await profileGroup.isVisible().catch(() => false))) {
    await profileGroup
      .getByRole("radio", {
        name: new RegExp(credentials.name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"),
      })
      .click();
  }
  const usePassword = page.getByRole("button", { name: "Usar senha", exact: true });
  if (await usePassword.isVisible().catch(() => false)) {
    await usePassword.click();
  }
  await passwordInput.fill(credentials.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
}

export async function createPatientAndOpen(
  page: Page,
  input: {
    name: string;
    cpf: string;
    phone?: string;
    dateOfBirth?: string;
    sex?: "female" | "male";
  },
) {
  await openMainNavigation(page, "Pacientes");
  const drawer = page.getByRole("dialog", { name: "Novo paciente" });
  const newPatientButton = page.getByRole("button", { name: "Novo paciente" });
  await expect(drawer.or(newPatientButton).first()).toBeVisible();
  if (!(await drawer.isVisible())) {
    await newPatientButton.click();
  }
  await expect(drawer).toBeVisible();
  await drawer.getByLabel("Nome completo").fill(input.name);
  const birthDate = (input.dateOfBirth ?? "1980-05-12").split("-").toReversed().join("/");
  await drawer.getByLabel("Nascimento", { exact: true }).fill(birthDate);
  if (input.sex) await drawer.getByLabel("Sexo/gênero").selectOption(input.sex);
  await drawer.getByLabel("CPF").fill(input.cpf);
  // Minimal registration drawer (B-10) has no phone field; it lives in Cadastro.
  const phoneField = drawer.getByLabel("Telefone");
  if (await phoneField.isVisible().catch(() => false))
    await phoneField.fill(input.phone ?? "(11) 99999-0000");
  const submit = drawer.getByRole("button", { name: "Criar e abrir prontuário" });
  await expect(submit).toBeEnabled();
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/patients",
    ),
    submit.click(),
  ]);
  expect(created.status(), await created.text()).toBe(201);
  await expect(drawer).toBeHidden();
  await expect(page.getByRole("heading", { name: input.name })).toBeVisible();
}

export async function openMainNavigation(
  page: Page,
  destination:
    "Painel" | "Agenda" | "Pacientes" | "Biblioteca" | "MedCalc" | "Auditoria" | "Configurações",
) {
  const link = page.getByRole("link", { name: destination, exact: true });
  const menu = page.getByRole("button", { name: "Abrir navegação" });
  await expect(link.or(menu).first()).toBeVisible();
  if (!(await link.isVisible())) {
    await menu.click();
  }
  await link.click();
}

export async function expectNoSeriousAccessibilityViolations(page: Page, legacyMode = false) {
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter(
        (animation) =>
          animation.playState === "running" &&
          animation.effect?.getComputedTiming().iterations !== Infinity,
      );
    await Promise.allSettled(finite.map((animation) => animation.finished));
  });
  const { default: AxeBuilder } = await import("@axe-core/playwright");
  const results = await new AxeBuilder({ page })
    .setLegacyMode(legacyMode)
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const blockingViolations = results.violations.filter((violation) =>
    ["serious", "critical"].includes(violation.impact ?? ""),
  );

  expect(
    blockingViolations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map((node) => node.target),
    })),
  ).toEqual([]);
}

export async function installSyntheticMicrophone(page: Page) {
  const fixture = readFileSync(
    new URL("../../apps/local-ai/portable/speech-test.pcm", import.meta.url),
  );
  await page.addInitScript((encoded) => {
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    const data = new DataView(bytes.buffer);
    const pcm = Int16Array.from({ length: bytes.length / 2 }, (_, i) => data.getInt16(i * 2, true));
    Object.assign(window, {
      plumaTestPcmCapture(push: (samples: Int16Array) => void, signal: AbortSignal) {
        let offset = 0;
        const timer = window.setInterval(() => {
          if (offset + 4000 > pcm.length) offset = 0;
          push(pcm.slice(offset, offset + 4000));
          offset += 4000;
        }, 250);
        signal.addEventListener("abort", () => window.clearInterval(timer), { once: true });
      },
    });
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices) return;
    mediaDevices.getUserMedia = async () => {
      const audioContext = new AudioContext();
      await audioContext.resume();
      const recording = audioContext.createBuffer(1, pcm.length, 16000);
      recording.copyToChannel(
        Float32Array.from(pcm, (n) => n / 32768),
        0,
      );
      const player = audioContext.createBufferSource();
      player.buffer = recording;
      player.loop = true;
      const destination = audioContext.createMediaStreamDestination();
      player.connect(destination);
      player.start();
      const stream = destination.stream;
      for (const track of stream.getTracks()) {
        const originalStop = track.stop.bind(track);
        track.stop = () => {
          originalStop();
          player.stop();
          void audioContext.close().catch(() => undefined);
        };
      }
      return stream;
    };
  }, fixture.toString("base64"));
}
