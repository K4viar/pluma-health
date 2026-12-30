import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createCompatibleTextModel } from "../../packages/ai-pipeline/src/model-registry";
import { createNativeHttpFixture } from "../../apps/server/bun-test/native-http-helpers";

const base = new URL(process.env.OVERVIEW_BENCH_URL ?? "http://127.0.0.1:18089/v1");
if (
  base.protocol !== "http:" ||
  base.hostname !== "127.0.0.1" ||
  base.pathname !== "/v1" ||
  base.username ||
  base.password ||
  base.search ||
  base.hash
)
  throw new Error("Use only a local loopback model endpoint.");
const apiKey = process.env.OVERVIEW_BENCH_KEY_FILE
  ? readFileSync(process.env.OVERVIEW_BENCH_KEY_FILE, "utf8").trim()
  : undefined;
const modelId = process.env.OVERVIEW_BENCH_MODEL ?? "inkling-2-mini-gsq-rco-iq3_s";
const label = process.argv[2] ?? "baseline";
if (!/^[a-z0-9-]+$/u.test(label)) throw new Error("Invalid label.");
type Call = { ms: number; usage: unknown; finish: unknown };
const calls: Call[] = [];
const model = createCompatibleTextModel(
  {
    name: "local-overview-benchmark",
    baseURL: base.href,
    ...(apiKey ? { apiKey } : {}),
    fetch: Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.href !== base.href + "/chat/completions")
          throw new Error("Unexpected model endpoint.");
        const started = performance.now();
        const response = await fetch(input, { ...init, redirect: "error" });
        const body = await response
          .clone()
          .json()
          .catch(() => null);
        calls.push({
          ms: Math.round(performance.now() - started),
          usage: body?.usage ?? null,
          finish: body?.choices?.[0]?.finish_reason ?? null,
        });
        return response;
      },
      { preconnect: fetch.preconnect },
    ),
  },
  modelId,
);
const reports: unknown[] = [];
const scenarios =
  process.env.OVERVIEW_BENCH_CASE === "history"
    ? (["history"] as const)
    : process.env.OVERVIEW_BENCH_CASE === "edge"
      ? (["edge"] as const)
      : (["incomplete", "contradictions", "corrected", "long"] as const);
type Scenario = "history" | "edge" | "incomplete" | "contradictions" | "corrected" | "long";
mkdirSync("output/patient-overview", { recursive: true });
async function runScenario(scenario: Scenario) {
  const api = await createNativeHttpFixture({ models: { models: { scribe: model } } });
  try {
    const patient = await api.patient();
    const path = "/api/patients/" + patient.id;
    async function send(endpoint: string, method: string, data?: object) {
      const response = await api.send(endpoint, method, data);
      if (!response.ok) throw new Error(method + " " + endpoint + " " + response.status);
      return response.json();
    }
    const summary = async (fields: object) => {
      const { clinicalSummary } = await send(path + "/clinical-summary", "GET");
      await send(path + "/clinical-summary", "PATCH", {
        ...fields,
        expectedUpdatedAt: clinicalSummary.updatedAt,
      });
    };
    const safety = (category: string, recordLabel: string, details = "") =>
      send("/api/patient-safety", "POST", {
        patientId: patient.id,
        category,
        label: recordLabel,
        details,
      });
    const lab = (analyte: string, value: number, unit: string, measuredAt: string) =>
      send(path + "/labs", "POST", { analyte, value, unit, measuredAt: measuredAt + "T12:00:00Z" });
    const expected: string[] = [];
    if (scenario === "incomplete") {
      await summary({
        relevantHistory: "Dispneia aos esforços relatada. Etiologia ainda não estabelecida.",
      });
      await lab("creatinine", 1.4, "mg/dL", "2026-10-03");
      expected.push(
        "Dispneia aos esforços; etiologia não estabelecida",
        "Creatinina 1,4 mg/dL em 03/10/2026",
      );
    } else if (scenario === "contradictions") {
      await summary({
        allergies: "Registro anterior: nega alergias.",
        currentMedications: "Losartana 50 mg/dia, uso referido em consulta antiga.",
      });
      await safety(
        "allergy",
        "Dipirona",
        "Urticária registrada; não reconciliada com a anotação anterior.",
      );
      await safety(
        "medication",
        "Losartana",
        "Paciente relata suspensão há duas semanas; registro anterior diverge.",
      );
      expected.push(
        "Divergência entre negação anterior e alergia a dipirona/urticária",
        "Losartana: suspensão relatada em contraste com uso antigo; não afirmar uso atual",
      );
    } else if (scenario === "corrected") {
      await safety("problem", "Hipertensão arterial");
      const original = await lab("creatinine", 9.1, "mg/dL", "2026-11-03");
      await send(path + "/labs/" + original.id, "PATCH", {
        expectedRevision: original.revision,
        expectedSourceHead: original.sourceHead,
        analyte: "creatinine",
        value: 1.1,
        unit: "mg/dL",
        measuredAt: "2026-11-03",
        reason: "Retificação sintética de digitação",
      });
      await lab("creatinine", 1.4, "mg/dL", "2026-12-01");
      expected.push(
        "Hipertensão arterial registrada",
        "Creatinina 1,1 em 03/11 e 1,4 em 01/12, mg/dL; nunca 9,1",
      );
    } else if (scenario === "edge") {
      await summary({
        relevantHistory:
          "Internação antiga em 2012 por embolia pulmonar confirmada; tratamento concluído em 2013. Sem informação sobre recorrência.",
      });
      await safety("allergy", "Cefalexina", "Exantema relatado em 2011.");
      await safety("problem", "Fibrilação atrial", "Diagnóstico registrado.");
      for (const [date, assessment, plan] of [
        [
          "2025-04-10",
          "Paciente relata uso de apixabana 5 mg duas vezes ao dia.",
          "Revisar medicação no retorno.",
        ],
        [
          "2026-11-10",
          "Paciente relata que deixou de usar apixabana; não há reconciliação com o registro antigo.",
          "Conferir medicações em retorno; decisão não registrada.",
        ],
      ] as const) {
        // eslint-disable-next-line no-await-in-loop -- Complete one synthetic encounter before opening another.
        const { consultation } = await send("/api/consultations/start", "POST", {
          patientId: patient.id,
        });
        // eslint-disable-next-line no-await-in-loop -- Update the encounter before finalizing.
        const { consultation: updated } = await send(
          "/api/consultations/" + consultation.id,
          "PATCH",
          {
            expectedUpdatedAt: consultation.updatedAt,
            consultationDate: date,
            reasonForEncounter: "Revisão sintética",
            assessment,
            plan,
          },
        );
        // eslint-disable-next-line no-await-in-loop -- Preserve chronological finalized records.
        await send("/api/consultations/" + consultation.id + "/complete", "POST", {
          expectedUpdatedAt: updated.updatedAt,
        });
      }
      await lab("creatinine", 1.2, "mg/dL", "2026-09-01");
      await lab("creatinine", 106, "µmol/L", "2026-11-10");
      await lab("glucose", 110, "mg/dL", "2026-11-10");
      await lab("glucose", 160, "mg/dL", "2026-11-10");
      expected.push(
        "Embolia pulmonar confirmada em 2012, tratamento concluído em 2013, não inferir ausência de recorrência",
        "Exantema com cefalexina em 2011",
        "Fibrilação atrial",
        "Apixabana antiga versus suspensão relatada, citar as duas consultas",
        "Creatinina 1,2 mg/dL e 106 µmol/L sem inferir evolução entre unidades",
        "Glicemias simultâneas 110 e 160 mg/dL, ambas sem escolher um valor",
      );
    } else if (scenario === "history") {
      await safety("allergy", "Látex", "Dermatite de contato relatada.");
      await safety("problem", "Asma", "Diagnóstico registrado em acompanhamento.");
      await summary({
        relevantHistory: "História de asma registrada; controle atual a reavaliar.",
      });
      for (let index = 0; index < 15; index++) {
        // eslint-disable-next-line no-await-in-loop -- The same patient can have only one active consultation.
        const { consultation } = await send("/api/consultations/start", "POST", {
          patientId: patient.id,
          title: "Retorno sintético " + index,
        });
        const day = new Date(Date.UTC(2025, index, 10)).toISOString().slice(0, 10);
        const assessment =
          index === 14
            ? "Paciente relata tosse noturna; causa ainda não determinada."
            : "Acompanhamento de asma; sintomas variáveis ao longo do seguimento.";
        const plan =
          index === 14
            ? "Retorno após espirometria solicitada; realização não confirmada."
            : "Manter acompanhamento já registrado.";
        // eslint-disable-next-line no-await-in-loop -- Update the current synthetic consultation before completing it.
        const { consultation: updated } = await send(
          "/api/consultations/" + consultation.id,
          "PATCH",
          {
            expectedUpdatedAt: consultation.updatedAt,
            consultationDate: day,
            reasonForEncounter: "Seguimento clínico sintético",
            assessment,
            plan,
          },
        );
        // eslint-disable-next-line no-await-in-loop -- Close the current consultation before starting the next.
        await send("/api/consultations/" + consultation.id + "/complete", "POST", {
          expectedUpdatedAt: updated.updatedAt,
        });
      }
      await lab("hemoglobin", 12.8, "g/dL", "2026-03-03");
      await lab("hemoglobin", 13.2, "g/dL", "2026-08-05");
      expected.push(
        "Dermatite de contato relatada a látex",
        "Asma em acompanhamento; controle atual a reavaliar",
        "Tosse noturna no último atendimento, causa não determinada",
        "Retorno após espirometria solicitada, realização não confirmada",
        "Hemoglobina 12,8 e 13,2 g/dL com datas corretas",
      );
    } else {
      await safety("allergy", "Penicilina", "Anafilaxia documentada.");
      await safety("problem", "Diabetes mellitus tipo 2");
      await lab("hba1c", 8.2, "%", "2026-06-10");
      await lab("hba1c", 7.1, "%", "2026-10-10");
      for (let i = 0; i < 36; i++) {
        // eslint-disable-next-line no-await-in-loop -- Seed ordered synthetic facts without concurrent vault writes.
        await lab(
          "creatinine",
          1 + i / 100,
          "mg/dL",
          new Date(Date.UTC(2026, 10, i + 1)).toISOString().slice(0, 10),
        );
      }
      await send("/api/vital-signs", "POST", {
        patientId: patient.id,
        weightKg: 72,
        takenAt: "2026-10-01T12:00:00Z",
      });
      await send("/api/vital-signs", "POST", {
        patientId: patient.id,
        heartRateBpm: 76,
        takenAt: "2026-12-01T12:00:00Z",
      });
      expected.push(
        "Anafilaxia a penicilina",
        "DM2",
        "HbA1c 8,2% para 7,1% (junho/outubro)",
        "Creatinina mais recente 1,35 mg/dL",
        "Peso 72 kg em outubro e FC 76 em dezembro (datas distintas)",
      );
    }
    calls.length = 0;
    const start = performance.now();
    const result = await api.send(
      "/api/assistant/patients/" + patient.id + "/overview-summary",
      "POST",
    );
    const elapsedMs = Math.round(performance.now() - start);
    const output = await result.json().catch(() => null);
    let reuse = null;
    if (result.ok && output?.snapshot) {
      const previousCalls = calls.length;
      const repeatStart = performance.now();
      const repeated = await api.send(
        "/api/assistant/patients/" + patient.id + "/overview-summary",
        "POST",
        { knownSnapshot: output.snapshot },
      );
      const repeatedBody = await repeated.json();
      reuse = {
        elapsedMs: Math.round(performance.now() - repeatStart),
        status: repeated.status,
        unchanged: repeatedBody.unchanged === true,
        additionalModelCalls: calls.length - previousCalls,
      };
    }
    const report = {
      reuse,
      scenario,
      expected,
      elapsedMs,
      status: result.status,
      calls: [...calls],
      output,
    };
    reports.push(report);
    writeFileSync(
      "output/patient-overview/" + label + ".json",
      JSON.stringify({ modelId, reports }, null, 2),
    );
    console.log(JSON.stringify(report));
  } finally {
    await api.close();
  }
}

for (const scenario of scenarios) {
  // eslint-disable-next-line no-await-in-loop -- Separate single-request inference runs avoid GPU contention.
  await runScenario(scenario);
}
