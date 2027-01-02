import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import type { ChartExport } from "@pluma/contracts/chart-export";
import { CalculatorId, ClinicianId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import {
  applyChartExportMinimization,
  buildStoreZip,
  crc32,
  renderReadableChartHtml,
  sanitizeBundleFileName,
} from "../src/chart-export-bundle";
import {
  buildPatientImportPreview,
  detectPatientImportMapping,
  normalizeImportCpf,
  normalizeImportDate,
  normalizeImportSex,
  parseCsvTable,
  parsePatientImportSource,
} from "../src/patient-import";

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function readStoreZipEntries(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const decoder = new TextDecoder();
  const files = new Map<string, { data: Uint8Array; crc: number }>();

  let eocdOffset = -1;
  for (let i = zip.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  expect(eocdOffset).toBeGreaterThanOrEqual(0);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  let cdCursor = view.getUint32(eocdOffset + 16, true);

  for (let i = 0; i < entryCount; i++) {
    expect(view.getUint32(cdCursor, true)).toBe(0x02014b50);
    const method = view.getUint16(cdCursor + 10, true);
    expect(method).toBe(0);
    const expectedCrc = view.getUint32(cdCursor + 16, true);
    const size = view.getUint32(cdCursor + 20, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const localOffset = view.getUint32(cdCursor + 42, true);
    const name = decoder.decode(zip.subarray(cdCursor + 46, cdCursor + 46 + nameLen));

    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = zip.subarray(dataStart, dataStart + size);
    expect(crc32(data)).toBe(expectedCrc);
    files.set(name, { data, crc: expectedCrc });
    cdCursor += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function makeSampleChart(): ChartExport {
  const patientId = "11111111-1111-4111-8111-111111111111";
  const now = "2026-12-20T12:00:00.000Z";
  return {
    schemaVersion: 2,
    recipient: "internal_full",
    purpose: "Teste <script>alert(1)</script>",
    exportedAt: now,
    patient: {
      id: patientId,
      fullName: 'Maria <img src=x onerror="alert(2)"> Silva',
      dateOfBirth: "1990-05-10",
      sexGender: "female",
      documentId: "93541134780",
      phone: "11999998888",
      email: "maria@example.invalid",
      address: "Rua A, 123",
      notes: "Nota <b>sintética</b>",
      createdAt: now,
      updatedAt: now,
    },
    extendedProfile: {
      id: patientId,
      patientId,
      cns: "700000000000001",
      maritalStatus: "Casada",
      cep: "01001-000",
      additionalPhones: [],
      acquisitionChannel: "Instagram",
      acquisitionDetails: "Campanha verão",
      familyHistory: "HAS materna",
      companions: [{ name: "João Silva", relationship: "Cônjuge", phone: "11988887777" }],
      vaccines: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "Influenza <svg onload=alert(3)>",
          dose: "Dose única",
          administeredOn: "2026-04-01",
          notes: "Sem reação",
        },
      ],
      careGoals: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          title: "PA < 130/80 mmHg",
          status: "active",
          targetDate: "2027-03-01",
          notes: "Aferir semanalmente",
        },
      ],
      consentNotes: "Consentimento registrado em consulta.",
      archivedAt: null,
      updatedAt: now,
    },
    clinicalSummary: {
      patientId,
      activeProblems: "HAS",
      allergies: "Dipirona",
      currentMedications: "Losartana",
      relevantHistory: "",
      importantNotes: "",
      updatedAt: now,
    },
    vitalSigns: [],
    recordedScribeUses: [],
    labResults: [
      {
        id: "44444444-4444-4444-8444-444444444444",
        patientId,
        consultationId: null,
        analyte: "creatinine",
        value: 0.9,
        unit: "mg/dL",
        measuredAt: "2026-12-10",
        revision: 1,
        sourceHead: "A".repeat(43),
      },
      {
        id: "44444444-4444-4444-8444-444444444445",
        patientId,
        consultationId: null,
        analyte: "tsh",
        value: { kind: "censored", operator: "<", threshold: 0.05 },
        unit: "mIU/L",
        measuredAt: "2026-12-11",
        revision: 1,
        sourceHead: "B".repeat(43),
      },
      {
        id: "44444444-4444-4444-8444-444444444446",
        patientId,
        consultationId: null,
        analyte: "Sorologia",
        value: { kind: "qualitative", text: "Não reagente" },
        unit: null,
        measuredAt: "2026-12-12",
        revision: 1,
        sourceHead: "C".repeat(43),
      },
    ],
    acceptedScores: [
      {
        factType: "accepted_score",
        scoreId: "55555555-5555-4555-8555-555555555555",
        encounterId: Schema.decodeUnknownSync(EncounterId)("66666666-6666-4666-8666-666666666666"),
        patientId: Schema.decodeUnknownSync(PatientId)(patientId),
        calculatorId: Schema.decodeUnknownSync(CalculatorId)("chadsvasc"),
        calculatorName: "CHA₂DS₂-VASc",
        calculatorVersion: "1.0.0",
        inputs: {},
        scoreDisplay: "2 pontos",
        numericScore: 2,
        category: "Risco moderado-alto",
        severity: "moderate",
        interpretation: "Avaliar anticoagulação.",
        engineStamp: {
          engine: "medcalc-lean",
          engineVersion: "1.0.0",
          computedAt: now,
        },
        references: [],
        acceptedByClinicianId: Schema.decodeUnknownSync(ClinicianId)("actor-1"),
        acceptedAt: now,
      },
    ],
    consultations: [
      {
        id: "66666666-6666-4666-8666-666666666666",
        patientId,
        appointmentId: null,
        status: "completed",
        title: "Retorno",
        consultationDate: "2026-12-20",
        reasonForEncounter: "Seguimento",
        assessment: "Estável",
        plan: "Manter esquema",
        richTextContentJson: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "Link suspeito",
                  marks: [{ type: "link", attrs: { href: "javascript:alert(9)" } }],
                },
              ],
            },
          ],
        },
        renderedHtml: "",
        createdByUserId: "actor-1",
        startedAt: now,
        completedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ],
    encounterDocuments: [],
    prescriptions: [],
    examOrderItems: [],
    examRequests: [],
    patientDocuments: [],
    attachmentManifest: [
      {
        documentId: "77777777-7777-4777-8777-777777777777",
        fileName: "receita-assinada.pdf",
        bundlePath: "anexos/77777777-7777-4777-8777-777777777777-receita-assinada.pdf",
        mimeType: "application/pdf",
        sizeBytes: 120,
        sha256: "a".repeat(64),
        signedPdf: true,
        detachedSignatureBundlePath: "anexos/88888888-8888-4888-8888-888888888888-receita.p7s",
        detachedSignatureSha256: "b".repeat(64),
      },
    ],
    medicalCertificates: [],
    patientSafetyEntries: [],
    clinicalRevisions: [],
    auditEvents: [
      {
        id: "99999999-9999-4999-8999-999999999999",
        type: "patient.created",
        actorUserId: "actor-1",
        patientId,
        consultationId: null,
        entityType: "patient",
        entityId: patientId,
        metadata: {},
        previousHash: "",
        hash: "c".repeat(64),
        createdAt: now,
      },
    ],
    redactionReport: [],
  };
}

describe("chart-export-bundle", () => {
  test("computes standard IEEE CRC-32 and builds byte-exact PKZIP store archives", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);

    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff, 0xfe, 0x80]);
    const p7sBytes = new Uint8Array([0x30, 0x82, 0x01, 0x0a, 0x06, 0x09, 0x2a, 0x86]);
    const zip = buildStoreZip([
      { name: "manifest.json", data: new TextEncoder().encode('{"ok":true}') },
      { name: "anexos/doc-ação.pdf", data: pdfBytes },
      { name: "anexos/doc-assinatura.p7s", data: p7sBytes },
    ]);

    const entries = readStoreZipEntries(zip);
    expect([...entries.keys()]).toEqual([
      "manifest.json",
      "anexos/doc-ação.pdf",
      "anexos/doc-assinatura.p7s",
    ]);
    expect(entries.get("anexos/doc-ação.pdf")?.data).toEqual(pdfBytes);
    expect(entries.get("anexos/doc-assinatura.p7s")?.data).toEqual(p7sBytes);
    expect(sanitizeBundleFileName("../../etc/passwd?a=1")).toBe("etc-passwd-a-1");

    expect(() => buildStoreZip([{ name: "../escape.txt", data: new Uint8Array([1]) }])).toThrow();
    expect(() =>
      buildStoreZip([
        { name: "a.txt", data: new Uint8Array([1]) },
        { name: "a.txt", data: new Uint8Array([2]) },
      ]),
    ).toThrow();
  });

  test("applies recipient minimization matrix without mutating source", () => {
    const raw = makeSampleChart();
    const forPatient = applyChartExportMinimization(raw, "patient");
    expect(forPatient.schemaVersion).toBe(2);
    expect(forPatient.recipient).toBe("patient");
    expect(forPatient.auditEvents).toEqual([]);
    expect(forPatient.extendedProfile?.acquisitionChannel).toBe("");
    expect(forPatient.extendedProfile?.acquisitionDetails).toBe("");
    expect(forPatient.extendedProfile?.companions[0]?.phone).toBe("");
    expect(forPatient.extendedProfile?.vaccines).toHaveLength(1);
    expect(forPatient.extendedProfile?.familyHistory).toBe("HAS materna");
    expect(forPatient.redactionReport.map((r) => r.section)).toEqual(
      expect.arrayContaining([
        "auditEvents",
        "extendedProfile.acquisition",
        "extendedProfile.companions.phone",
      ]),
    );

    const forReferral = applyChartExportMinimization(raw, "referral");
    expect(forReferral.auditEvents).toEqual([]);
    expect(forReferral.extendedProfile?.acquisitionChannel).toBe("");
    expect(forReferral.extendedProfile?.companions).toEqual([]);
    expect(forReferral.patient.notes).toBe("");
    expect(forReferral.minimizationNotice).toContain("NÃO é anonimizado");
    expect(forPatient.minimizationNotice).toContain("NÃO é anonimizado");

    const forLegal = applyChartExportMinimization(raw, "legal_archive");
    expect(forLegal.auditEvents).toHaveLength(1);
    expect(forLegal.extendedProfile?.acquisitionChannel).toBe("Instagram");
    expect(raw.auditEvents).toHaveLength(1);
    expect(raw.extendedProfile?.companions[0]?.phone).toBe("11988887777");
    expect(raw.patient.notes).toBe("Nota <b>sintética</b>");
  });

  test("renders standalone pt-BR HTML and escapes untrusted payloads", () => {
    const minimized = applyChartExportMinimization(makeSampleChart(), "patient");
    const html = renderReadableChartHtml(minimized);

    expect(html).toContain('lang="pt-BR"');
    expect(html).toContain("Content-Security-Policy");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('<img src=x onerror="alert(2)">');
    expect(html).not.toContain("<svg onload=alert(3)>");
    expect(html).not.toContain("javascript:alert(9)");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Influenza &lt;svg onload=alert(3)&gt;");
    expect(html).toContain("HAS materna");
    expect(html).toContain("CHA₂DS₂-VASc");
    expect(html).toContain("Creatinina sérica");
    expect(html).toContain("&lt;0,05");
    expect(html).toContain("Não reagente");
    expect(html).not.toContain('"kind":"censored"');
    expect(html).not.toContain('"kind":"qualitative"');
    expect(html).toContain("Concluído");
    expect(html).toContain("Presencial");
    expect(html).toContain("receita-assinada.pdf");
    expect(html).toContain("anexos/88888888-8888-4888-8888-888888888888-receita.p7s");
    expect(html).toContain("extendedProfile.acquisition");
  });
});

describe("patient-import", () => {
  test("parses CSV with BOM, semicolon and comma delimiters, quotes, and newlines", () => {
    const semiCsv = [
      "\uFEFFNome Completo;CPF;Data Nascimento;Sexo;Observações",
      '"Ana, ""Maria"" Souza";935.411.347-80;15/03/1988;Feminino;"Linha 1\nLinha 2"',
    ].join("\r\n");

    const parsed = parseCsvTable(semiCsv);
    expect(parsed.delimiter).toBe(";");
    expect(parsed.headers).toEqual([
      "Nome Completo",
      "CPF",
      "Data Nascimento",
      "Sexo",
      "Observações",
    ]);
    expect(parsed.rows[0]).toEqual([
      'Ana, "Maria" Souza',
      "935.411.347-80",
      "15/03/1988",
      "Feminino",
      "Linha 1\nLinha 2",
    ]);

    const commaCsv = 'fullName,cpf,birthDate\n"Carlos Silva",52998224725,1991-02-20\n';
    expect(parseCsvTable(commaCsv).delimiter).toBe(",");
    expect(() => parseCsvTable('nome;cpf\n"sem fechar;123')).toThrow();

    const tooMany = ["nome;cpf;nascimento", ...Array.from({ length: 501 }, () => "A;B;C")].join(
      "\n",
    );
    expect(() => parseCsvTable(tooMany)).toThrow("500");
  });

  test("normalizes dates, sexes, headers, and parses JSON shapes", () => {
    expect(normalizeImportDate("5/3/1990")).toBe("1990-03-05");
    expect(normalizeImportDate("1990-03-05T14:20:00Z")).toBe("1990-03-05");
    expect(normalizeImportDate("31/02/2020")).toBeNull();
    expect(normalizeImportSex("Masculino")).toBe("male");
    expect(normalizeImportSex("F")).toBe("female");
    expect(normalizeImportSex("")).toBe("not_disclosed");
    expect(normalizeImportSex("alien")).toBeNull();

    expect(
      detectPatientImportMapping(["Nome", "CPF", "Data de Nascimento", "Sexo", "Telefone"]),
    ).toEqual({
      fullName: "Nome",
      cpf: "CPF",
      birthDate: "Data de Nascimento",
      sex: "Sexo",
      phone: "Telefone",
      email: "",
      address: "",
      notes: "",
    });

    const chartJson = JSON.stringify({
      patient: {
        fullName: "Paciente Exportado",
        documentId: "93541134780",
        dateOfBirth: "1985-08-01",
      },
    });
    expect(parsePatientImportSource("json", chartJson).records).toHaveLength(1);
    expect(
      parsePatientImportSource("json", JSON.stringify({ patients: [{ fullName: "A" }] })).records,
    ).toHaveLength(1);
  });

  test("detects duplicate CPFs, intra-batch duplicates, homonyms, invalid rows, and digest drift", () => {
    const existing = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        fullName: "José Álvares",
        dateOfBirth: "1980-01-15",
        documentId: "93541134780",
      },
    ];
    const csv = [
      "nome;cpf;data_nascimento;sexo",
      // intra-batch duplicate CPF pair (first row — MUST ALSO be blocked!)
      "Beatriz Costa;52998224725;10/04/1992;F",
      // duplicate_cpf against vault
      "Outro Nome;935.411.347-80;01/01/1970;M",
      // homonym_warning (accent-insensitive match with different valid CPF)
      "Jose Alvares;39053344705;15/01/1980;M",
      // intra-batch duplicate CPF pair (second row — formatted differently, same CPF!)
      "Beatriz Clone;529.982.247-25;11/04/1992;F",
      // unrelated valid row (MUST stay ready!)
      "Lucas Valido;11144477735;20/05/1991;M",
      // invalid (bad CPF + bad date)
      "Invalido;11111111111;31/02/2020;X",
    ].join("\n");

    const preview = buildPatientImportPreview({
      format: "csv",
      content: csv,
      existingPatients: existing,
      hashSha256: sha256,
    });

    expect(preview.counts).toEqual({
      ready: 1,
      duplicateCpf: 1,
      homonymWarning: 1,
      invalid: 3,
    });
    expect(preview.rows[0]?.status).toBe("invalid");
    expect(preview.rows[0]?.errors[0]).toContain("linha(s) 4");
    expect(preview.rows[1]?.status).toBe("duplicate_cpf");
    expect(preview.rows[1]?.matches[0]?.cpfMasked).toBe("***.411.347-**");
    expect(preview.rows[2]?.status).toBe("homonym_warning");
    expect(preview.rows[2]?.matches[0]?.matchKind).toBe("homonym");
    expect(preview.rows[3]?.status).toBe("invalid");
    expect(preview.rows[3]?.errors[0]).toContain("linha(s) 1");
    expect(preview.rows[4]?.status).toBe("ready");
    expect(preview.rows[5]?.status).toBe("invalid");
    expect(preview.rows[5]?.errors.length).toBeGreaterThanOrEqual(2);

    // Numeric vs textual CPF equivalence (leading zero recovered for JSON integer)
    expect(normalizeImportCpf("012.345.678-90")).toBe("01234567890");
    expect(normalizeImportCpf("1234567890", true)).toBe("01234567890");
    expect(normalizeImportCpf("52998224725abc")).toBeNull();
    const numericVsTextJson = JSON.stringify([
      { fullName: "Paciente Zero Num", cpf: 1234567890, birthDate: "1990-01-01" },
      { fullName: "Paciente Zero Txt", cpf: "012.345.678-90", birthDate: "1990-01-02" },
      { fullName: "Paciente Unico Valido", cpf: 71428793860, birthDate: "1992-05-05" },
    ]);
    const equivPreview = buildPatientImportPreview({
      format: "json",
      content: numericVsTextJson,
      existingPatients: [],
      hashSha256: sha256,
    });
    expect(equivPreview.counts).toEqual({
      ready: 1,
      duplicateCpf: 0,
      homonymWarning: 0,
      invalid: 2,
    });
    expect(equivPreview.rows[0]?.status).toBe("invalid");
    expect(equivPreview.rows[1]?.status).toBe("invalid");
    expect(equivPreview.rows[2]?.status).toBe("ready");

    // São Paulo civil date validation independent of host TZ and wall-clock year:
    // At 2024-01-01T02:00:00Z, UTC is already 2024-01-01 while America/Sao_Paulo is 2023-12-31 23:00.
    const spBoundaryInstant = new Date("2024-01-01T02:00:00.000Z");
    const tzPreview = buildPatientImportPreview({
      format: "csv",
      content: [
        "nome;cpf;data_nascimento",
        "Nascido Hoje SP;01234567890;2023-12-31",
        "Nascido Amanha SP;71428793860;2024-01-01",
      ].join("\n"),
      existingPatients: [],
      hashSha256: sha256,
      now: spBoundaryInstant,
    });
    expect(tzPreview.rows[0]?.status).toBe("ready");
    expect(tzPreview.rows[1]?.status).toBe("invalid");
    expect(tzPreview.rows[1]?.errors[0]).toContain("São Paulo");

    // Decimal floats, negative JSON numbers, slash-separated strings, and intra-batch homonyms.
    const numericAndHomonymJson = JSON.stringify([
      { nome: "Float CPF", cpf: 529982247.25, data_nascimento: "1990-01-01" },
      { nome: "Negative CPF", cpf: -52998224725, data_nascimento: "1990-01-01" },
      { nome: "Slash CPF", cpf: "529982247/25", data_nascimento: "1990-01-01" },
      { nome: "Homônimo Lote", cpf: "01234567890", data_nascimento: "1990-01-01" },
      { nome: "Homônimo Lote", cpf: "71428793860", data_nascimento: "1992-02-02" },
    ]);
    const numericHomonymPreview = buildPatientImportPreview({
      format: "json",
      content: numericAndHomonymJson,
      existingPatients: [],
      hashSha256: sha256,
      now: spBoundaryInstant,
    });
    expect(numericHomonymPreview.rows[0]?.status).toBe("invalid");
    expect(numericHomonymPreview.rows[1]?.status).toBe("invalid");
    expect(numericHomonymPreview.rows[2]?.status).toBe("invalid");
    expect(numericHomonymPreview.rows[3]?.status).toBe("homonym_warning");
    expect(numericHomonymPreview.rows[4]?.status).toBe("homonym_warning");

    // Row reordering changes bytes and invalidates previewDigest.
    const reorderedCsv = [
      "nome;cpf;data_nascimento",
      "Paciente B;71428793860;1991-01-01",
      "Paciente A;01234567890;1990-01-01",
    ].join("\n");
    const orderedCsv = [
      "nome;cpf;data_nascimento",
      "Paciente A;01234567890;1990-01-01",
      "Paciente B;71428793860;1991-01-01",
    ].join("\n");
    expect(
      buildPatientImportPreview({
        format: "csv",
        content: orderedCsv,
        existingPatients: [],
        hashSha256: sha256,
      }).previewDigest,
    ).not.toBe(
      buildPatientImportPreview({
        format: "csv",
        content: reorderedCsv,
        existingPatients: [],
        hashSha256: sha256,
      }).previewDigest,
    );

    const previewWithUnrelated = buildPatientImportPreview({
      format: "csv",
      content: csv,
      existingPatients: [
        ...existing,
        {
          id: "22222222-2222-4222-8222-222222222222",
          fullName: "Novo Paciente Sem Conflito",
          dateOfBirth: "1995-05-05",
          documentId: "71428793860",
        },
      ],
      hashSha256: sha256,
    });
    expect(previewWithUnrelated.previewDigest).toBe(preview.previewDigest);

    const previewWithCollision = buildPatientImportPreview({
      format: "csv",
      content: csv,
      existingPatients: [
        ...existing,
        {
          id: "22222222-2222-4222-8222-222222222222",
          fullName: "Lucas Valido",
          dateOfBirth: "1991-05-20",
          documentId: "71428793860",
        },
      ],
      hashSha256: sha256,
    });
    expect(previewWithCollision.previewDigest).not.toBe(preview.previewDigest);

    // Null-prototype row maps avoid prototype pollution/crashes and blank Excel rows are skipped
    const trickyCsv = [
      "__proto__;toString;nome;cpf;nascimento",
      "x;y;Beatriz Costa;52998224725;10/04/1992",
      ";;;;",
    ].join("\n");
    const trickyPreview = buildPatientImportPreview({
      format: "csv",
      content: trickyCsv,
      existingPatients: [],
      hashSha256: sha256,
    });
    expect(trickyPreview.totalRows).toBe(1);
    expect(trickyPreview.counts.ready).toBe(1);

    // Rejects malformed trailing characters after quotes, duplicate CSV headers, and junk ISO suffixes
    expect(() => parseCsvTable('nome,cpf\n"Maria"EVIL,12345678909\n')).toThrow(
      /fechamento de aspas/u,
    );
    expect(() => parseCsvTable("Nome,nome,CPF\nAna,Ana,52998224725\n")).toThrow(
      /Cabeçalho duplicado/u,
    );
    expect(normalizeImportDate("1990-01-01Tjunk")).toBeNull();
    expect(normalizeImportDate("1990-01-01T12:30:00Z")).toBe("1990-01-01");
  });
});
