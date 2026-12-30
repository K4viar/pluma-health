import { expect, test } from "bun:test";
import { consultationAiStatus } from "./consultation-ai-status";

test("never reports denial before a fresh consultation response", () => {
  const base = { permission: false, blocked: false, isError: false, hasCurrent: false };
  expect(consultationAiStatus({ ...base, consultationId: undefined })).toBe("verifying");
  expect(consultationAiStatus({ ...base, consultationId: "consulta-1" })).toBe("verifying");
  expect(consultationAiStatus({ ...base, consultationId: "consulta-1", blocked: true })).toBe(
    "verifying",
  );
});

test("distinguishes authorized, denied, and error after the response", () => {
  const base = { blocked: false, consultationId: "consulta-1" };
  expect(
    consultationAiStatus({ ...base, permission: true, isError: false, hasCurrent: true }),
  ).toBe("authorized");
  expect(
    consultationAiStatus({ ...base, permission: false, isError: false, hasCurrent: true }),
  ).toBe("denied");
  expect(
    consultationAiStatus({ ...base, permission: false, isError: true, hasCurrent: false }),
  ).toBe("error");
});
