import { Result, Schema } from "effect";
import { expect, it } from "bun:test";
import { PlumaEnvironmentResponseSchema, plumaEnvironmentResponseSchema } from "../src/environment";
import type { PlumaEnvironmentResponse } from "../src/environment";
import { CreatePatientInputSchema } from "../src/clinical/patient";

it("decodes patient and environment contracts through Effect Schema", () => {
  const parsed = Schema.decodeUnknownSync(CreatePatientInputSchema)({
    fullName: "Paciente Teste",
    dateOfBirth: "1988-01-02",
    sexGender: "female",
    documentId: "935.411.347-80",
  });
  expect(parsed.phone).toBe("");
  expect(parsed.email).toBe("");
  expect(
    Result.isFailure(
      Schema.decodeUnknownResult(CreatePatientInputSchema)({
        ...parsed,
        documentId: "111.111.111-11",
      }),
    ),
  ).toBe(true);

  const payload = {
    environment: {
      environmentId: "local",
      label: "Pluma Health",
      serverVersion: "0.1.0",
      platform: { os: "windows", arch: "x64" },
      capabilities: {
        encryptedDatabase: true,
        localOnly: true,
        lanAccess: false,
        tailscaleAccess: false,
        backup: true,
        restore: true,
        localAi: false,
        desktopShell: false,
      },
    },
    endpoints: [
      {
        id: "localhost",
        label: "Localhost",
        provider: "loopback",
        httpBaseUrl: "http://127.0.0.1:8787",
        wsBaseUrl: "ws://127.0.0.1:8787",
        reachability: "loopback",
        status: "available",
        isDefault: true,
      },
    ],
    status: "ready",
  } satisfies PlumaEnvironmentResponse;
  expect(Schema.decodeUnknownSync(plumaEnvironmentResponseSchema)(payload)).toEqual(payload);
  expect(Schema.is(PlumaEnvironmentResponseSchema)(payload)).toBe(true);
});
