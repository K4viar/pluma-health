import { expect, test } from "bun:test";
import { isValidOptionalPin, setupPasswordsMatch } from "../src/features/auth/setup-validation";
import { loginTitle } from "../src/features/use-login-profile";

test("optional PIN accepts empty or 4-6 digits only", () => {
  expect(isValidOptionalPin("")).toBe(true);
  expect(isValidOptionalPin("1234")).toBe(true);
  expect(isValidOptionalPin("123456")).toBe(true);
  expect(isValidOptionalPin("123")).toBe(false);
  expect(isValidOptionalPin("1234567")).toBe(false);
  expect(isValidOptionalPin("12a4")).toBe(false);
});

test("setup password confirmation must match exactly", () => {
  expect(setupPasswordsMatch("senha-segura", "senha-segura")).toBe(true);
  expect(setupPasswordsMatch("senha-segura", "senha-segur")).toBe(false);
  expect(setupPasswordsMatch("senha-segura", "")).toBe(false);
});

test("login title names the task, never a profile", () => {
  expect(loginTitle(undefined)).toBe("Selecionar perfil");
  expect(loginTitle({ profiles: [], profileSelectorEnabled: false })).toBe("Entrar no prontuário");
  expect(
    loginTitle({
      profiles: [
        {
          id: "synthetic",
          name: "Dra. Sintética",
          role: "admin",
          crm: null,
          specialty: null,
          hasPin: false,
          pinLocked: false,
          pinAttemptsRemaining: 5,
        },
      ],
      profileSelectorEnabled: true,
    }),
  ).toBe("Entrar no prontuário");
});
