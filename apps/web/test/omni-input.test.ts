import { describe, expect, it } from "bun:test";
import { parseOmniInput } from "../src/lib/omni-input";

describe("omni input parser", () => {
  const now = new Date("2026-05-07T12:00:00.000Z");

  it("parses vitals without inventing missing values", () => {
    const result = parseOmniInput("pa 120/80 fc 78 sat 98 peso 82 altura 176", now);

    expect(result).toMatchObject({
      ok: true,
      command: {
        type: "vitals",
        input: {
          bloodPressure: "120/80",
          heartRateBpm: 78,
          oxygenSaturationPercent: 98,
          weightKg: 82,
          heightCm: 176,
          temperatureC: null,
        },
      },
    });
  });

  it("consumes every vital field and preserves fractional saturation", () => {
    for (const token of [
      "fc 1200",
      "fc abc",
      "fc",
      "sat 101",
      "pa 90/6010",
      "fr 3",
      "temp 37C",
      "peso 80 peso 81",
    ]) {
      expect(parseOmniInput(`pa 120/80 ${token}`, now).ok).toBe(false);
    }
    expect(parseOmniInput("pa 120/80 sat 98.5 temp 37,2", now)).toMatchObject({
      ok: true,
      command: { input: { oxygenSaturationPercent: 98.5, temperatureC: 37.2 } },
    });
  });

  it("parses structured safety and routes prescriptions to the reviewed workflow", () => {
    expect(parseOmniInput("alergia dipirona rash", now)).toMatchObject({
      ok: true,
      command: {
        type: "safety",
        input: { category: "allergy", label: "dipirona", details: "rash", status: "active" },
      },
    });
    expect(parseOmniInput("alergia contraste iodado: broncoespasmo", now)).toMatchObject({
      ok: true,
      command: {
        type: "safety",
        input: {
          category: "allergy",
          label: "contraste iodado",
          details: "broncoespasmo",
          status: "active",
        },
      },
    });
    expect(parseOmniInput("alerta Risco cardiovascular elevado", now)).toMatchObject({
      ok: true,
      command: {
        type: "safety",
        input: {
          category: "alert",
          label: "Risco cardiovascular elevado",
          details: "",
          status: "active",
        },
      },
    });
    expect(parseOmniInput("alerta Risco de queda: idoso polimedicado", now)).toMatchObject({
      ok: true,
      command: {
        type: "safety",
        input: {
          category: "alert",
          label: "Risco de queda",
          details: "idoso polimedicado",
          status: "active",
        },
      },
    });
    expect(parseOmniInput("problema hipertensão ativo", now)).toMatchObject({
      ok: true,
      command: {
        type: "safety",
        input: { category: "problem", label: "hipertensão", status: "active" },
      },
    });
    expect(parseOmniInput("medicamento losartana 50mg 1x/dia", now)).toMatchObject({
      ok: true,
      command: {
        type: "safety",
        input: {
          category: "medication",
          label: "losartana",
          details: "50mg 1x/dia",
          status: "active",
        },
      },
    });
    expect(parseOmniInput("med losartana 50mg vo 1x/dia 30 dias", now)).toEqual({
      ok: false,
      message:
        "Receitas, exames e atestados exigem revisão estruturada. Use a área do atendimento.",
    });
  });

  it("requires reviewed workflows for documents and still parses return visits", () => {
    expect(parseOmniInput("exames hemograma, creatinina, tgo, tgp", now).ok).toBe(false);
    expect(parseOmniInput("atestado 2 dias por quadro viral", now).ok).toBe(false);
    expect(parseOmniInput("retorno em 30 dias", now)).toMatchObject({
      ok: true,
      command: { type: "returnVisit", input: { durationMinutes: 30 } },
    });
  });

  it("uses a civil clinic day for return visits and rejects overflowing dates", () => {
    expect(parseOmniInput("retorno em 1 dia", new Date("2026-11-25T02:00:00Z"))).toMatchObject({
      ok: true,
      command: { type: "returnVisit", input: { startsAt: "2026-11-25T12:00:00.000Z" } },
    });
    expect(parseOmniInput("retorno em " + "9".repeat(320) + " dias", now).ok).toBe(false);
  });

  it("rejects ambiguous text instead of creating a record", () => {
    expect(parseOmniInput("dor no peito talvez pedir algo", now)).toMatchObject({
      ok: false,
    });
    expect(parseOmniInput("med", now)).toMatchObject({
      ok: false,
    });
  });
});
