import { expect, it } from "bun:test";
import { formatUserError } from "../src/errors";

it("strips schema path suffixes without altering unrelated words or brackets", () => {
  expect(formatUserError(new Error('CPF inválido at ["documentId"]'))).toBe("CPF inválido");
  expect(formatUserError(new Error('Erro  \t at  \t [0]["name"]'))).toBe("Erro");
  expect(formatUserError(new Error("Campo inválido at [0] extra at [1]"))).toBe("Campo inválido");
  expect(formatUserError(new Error("at at [0]"))).toBe("at");
  expect(formatUserError(new Error("cat [0]"))).toBe("cat [0]");
  expect(formatUserError(new Error("at [0]"))).toBe("at [0]");
  expect(formatUserError(new Error("data[0]"))).toBe("data[0]");
  expect(formatUserError(new Error("Valor at 10"))).toBe("Valor at 10");
  expect(formatUserError(new Error("Valor at[0]"))).toBe("Valor at[0]");
  expect(formatUserError(new Error('  at ["cpf"]'), "Fallback")).toBe("Fallback");
  expect(formatUserError(new Error('Mensagem at ["campo"]\r\nsegunda linha'))).toBe("Mensagem");
  expect(formatUserError(new Error('Expected string at ["name"]'), "Fallback")).toBe("Fallback");
  expect(formatUserError(new Error('is missing at ["name"]'), "Fallback")).toBe("Fallback");
  expect(formatUserError(new Error("Failed to fetch"))).toBe(
    "Não foi possível conectar ao servidor. Verifique a rede e tente novamente.",
  );
  expect(formatUserError(new Error("Operation timed out after '15s'"))).toBe(
    "O servidor não respondeu a tempo. Verifique a conexão e tente novamente.",
  );
  expect(formatUserError(new Error("Unexpected token }"))).toBe("Resposta inválida do servidor.");
  expect(formatUserError(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(
    "Operação cancelada.",
  );
  expect(formatUserError("raw", "Fallback")).toBe("Fallback");
});

it("handles repeated spaces and schema-like tokens in linear time", () => {
  const start = performance.now();
  expect(formatUserError(new Error(" ".repeat(100_000)), "Fallback")).toBe("Fallback");
  expect(formatUserError(new Error(" ".repeat(100_000) + "x"))).toBe("x");
  expect(formatUserError(new Error("x" + " at [".repeat(20_000) + "\u2028"))).toBe("x");
  expect(formatUserError(new Error(" at ".repeat(20_000)), "Fallback")).toBe(
    " at ".repeat(20_000).trim(),
  );
  expect(performance.now() - start).toBeLessThan(500);
});
