import { isValidOptionalPin, setupPasswordsMatch } from "../src/features/auth/setup-validation";
import { describe, expect, it, test } from "bun:test";
import { authErrorMessage } from "../src/features/auth/auth-error";

describe("authErrorMessage", () => {
  it("maps technical English errors to pt-BR guidance with a next action", () => {
    expect(authErrorMessage(new Error("Invalid password"), "fallback")).toContain(
      "Credenciais inválidas",
    );
    expect(authErrorMessage(new Error("Failed to fetch"), "fallback")).toContain(
      "Sem conexão com o servidor local",
    );
    expect(authErrorMessage(new Error("Too many attempts"), "fallback")).toContain("bloqueado");
    expect(authErrorMessage(new Error("Token expired"), "fallback")).toContain("expirou");
  });

  it("never surfaces raw internal messages", () => {
    expect(
      authErrorMessage(
        new Error("ECONNREFUSED 127.0.0.1:4317 at connect (node:net)"),
        "Tente de novo.",
      ),
    ).toBe("Sem conexão com o servidor local. Verifique o endereço e tente novamente.");
    expect(
      authErrorMessage(new Error("Cannot read properties of undefined"), "Tente de novo."),
    ).toBe("Tente de novo.");
    expect(authErrorMessage("boom", "Tente de novo.")).toBe("Tente de novo.");
    expect(authErrorMessage(new Error(""), "Tente de novo.")).toBe("Tente de novo.");
  });

  it("passes through messages that already read as pt-BR guidance", () => {
    const pin = "PIN inválido. Restam 3 tentativas.";
    expect(authErrorMessage(new Error(pin), "fallback")).toBe(pin);
    const vault = "Não foi possível abrir o cofre. Confira a senha mestra.";
    expect(authErrorMessage(new Error(vault), "fallback")).toBe(vault);
  });
});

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
