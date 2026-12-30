import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  clearPendingLockError,
  lockErrorMessage,
  reportLockError,
  subscribeLockErrors,
} from "../src/components/lock-feedback";
import { onboardingPasswordIssues } from "../src/features/native-vault/profile-password";
import { safetyChipAppearance } from "../src/features/patient-detail/safety-chip";
import { resolveLoadState } from "../src/lib/load-state";

test("A-01/A-02: erro de carregamento nunca vira loading nem vazio", () => {
  expect(resolveLoadState({ isError: true, isPending: true, isEmpty: true })).toBe("error");
  expect(resolveLoadState({ isError: true, isPending: false })).toBe("error");
  expect(resolveLoadState({ isError: false, isPending: true, isEmpty: true })).toBe("loading");
  expect(resolveLoadState({ isError: false, isPending: false, isEmpty: true })).toBe("empty");
  expect(resolveLoadState({ isError: false, isPending: false, isEmpty: false })).toBe("ready");
});

test("A-03: senha do perfil é própria e distinta da mestra no onboarding", async () => {
  const base = {
    masterPassword: "senha-mestra-sintetica",
    masterConfirmation: "senha-mestra-sintetica",
    profilePassword: "senha-perfil-sintetica",
    profileConfirmation: "senha-perfil-sintetica",
  };
  expect(onboardingPasswordIssues(base).valid).toBe(true);
  // Igualdade com a mestra é recusada: separação real, não nominal.
  const same = onboardingPasswordIssues({
    ...base,
    profilePassword: base.masterPassword,
    profileConfirmation: base.masterPassword,
  });
  expect(same.sameAsMaster).toBe(true);
  expect(same.valid).toBe(false);
  // Mestra longa (>128) não é mais truncada nem recusada por causa do perfil.
  const longMaster = "a".repeat(200);
  expect(
    onboardingPasswordIssues({
      ...base,
      masterPassword: longMaster,
      masterConfirmation: longMaster,
    }).valid,
  ).toBe(true);
  // Limites próprios de cada senha e confirmações.
  expect(
    onboardingPasswordIssues({ ...base, profilePassword: "curta", profileConfirmation: "curta" })
      .profileTooShort,
  ).toBe(true);
  expect(
    onboardingPasswordIssues({
      ...base,
      profilePassword: "b".repeat(129),
      profileConfirmation: "b".repeat(129),
    }).profileTooLong,
  ).toBe(true);
  expect(
    onboardingPasswordIssues({ ...base, masterConfirmation: "outra-senha-mestra" }).valid,
  ).toBe(false);
  expect(
    onboardingPasswordIssues({ ...base, profileConfirmation: "outra-senha-perfil" }).valid,
  ).toBe(false);

  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  // Another test file may leave a partial window stub without location.
  const needsWindowStub =
    !originalWindow || !(globalThis as { window?: { location?: unknown } }).window?.location;
  if (needsWindowStub) {
    Object.defineProperty(globalThis, "window", {
      value: {
        location: { protocol: "http:", origin: "http://127.0.0.1:5173", hostname: "127.0.0.1" },
      },
      configurable: true,
    });
  }
  try {
    const { VaultAccessForm } = await import("../src/features/native-vault/access-form");
    const client = new QueryClient();
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(VaultAccessForm, {
          status: {
            state: "uninitialized",
            initialized: false,
            managed: false,
            inactivityTimeoutMinutes: null,
            exposeProfilesOnLan: false,
            methods: {
              masterPassword: true,
              recoveryKey: true,
              osKeyring: false,
              osKeyringAvailable: false,
              osKeyringUnavailableReason: null,
            },
            publicProfiles: [],
          },
        }),
      ),
    );
    const passwordInputs = html.match(/<input[^>]*autoComplete="new-password"[^>]*>/giu) ?? [];
    // Perfil + confirmação e mestra + confirmação: dois segredos distintos.
    expect(passwordInputs).toHaveLength(4);
    expect(html).toContain("Senha do perfil (8 a 128 caracteres)");
    expect(html).toContain("Senha mestra (mínimo 12 caracteres)");
    expect(html).not.toContain("também será a senha do seu perfil");
    for (const input of passwordInputs) {
      expect(input).not.toMatch(/maxlength=/iu);
    }

    const { SetupForm } = await import("../src/features/auth/setup-form");
    const setupHtml = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(SetupForm, { onSetup: async () => {} }),
      ),
    );
    const setupPasswords = setupHtml.match(/<input[^>]*autoComplete="new-password"[^>]*>/giu) ?? [];
    expect(setupPasswords).toHaveLength(2);
    for (const input of setupPasswords) {
      expect(input).not.toMatch(/maxlength=/iu);
    }

    const { ConfirmDialog } = await import("../src/components/confirm-dialog");
    const confirmHtml = renderToStaticMarkup(
      createElement(ConfirmDialog, {
        open: true,
        title: "Confirmar ação",
        confirmLabel: "Prosseguir",
        tone: "primary",
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    expect(confirmHtml).toMatch(/data-dialog-initial-focus=""[^>]*>Cancelar<\/button>/u);
    expect(confirmHtml).not.toMatch(/data-dialog-initial-focus=""[^>]*>Prosseguir<\/button>/u);
  } finally {
    if (needsWindowStub) {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  }
});

test("A-06: falha de lock diz que continua aberto/ativa e sobrevive ao remount do Shell", () => {
  expect(lockErrorMessage("vault")).toContain("continua aberto");
  expect(lockErrorMessage("vault")).toContain("tente novamente");
  expect(lockErrorMessage("session")).toContain("continua ativa");
  expect(lockErrorMessage("session")).toContain("tente novamente");

  clearPendingLockError();
  reportLockError("session", { status: 500 });
  const received: string[] = [];
  const unsubscribe = subscribeLockErrors((kind) => received.push(kind));
  expect(received).toEqual(["session"]);

  reportLockError("vault", { status: 503 });
  expect(received).toEqual(["session", "vault"]);

  unsubscribe();
  reportLockError("session", { status: 401 });
  reportLockError("vault", { status: 423 });
  const ignored: string[] = [];
  const unsubscribeIgnored = subscribeLockErrors((kind) => ignored.push(kind));
  expect(ignored).toEqual([]);
  unsubscribeIgnored();
});

test("B-11: vazio é texto comum; alergia/alerta ativos destacam; resto é neutro", () => {
  expect(safetyChipAppearance("allergy", 0)).toBe("plain");
  expect(safetyChipAppearance("alert", 0)).toBe("plain");
  expect(safetyChipAppearance("problem", 0)).toBe("plain");
  expect(safetyChipAppearance("medication", 0)).toBe("plain");
  expect(safetyChipAppearance("allergy", 1)).toBe("alert");
  expect(safetyChipAppearance("alert", 2)).toBe("alert");
  expect(safetyChipAppearance("problem", 1)).toBe("neutral");
  expect(safetyChipAppearance("medication", 3)).toBe("neutral");
});
