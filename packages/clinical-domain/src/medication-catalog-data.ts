import type {
  MedicationIngredient,
  MedicationPresentation,
  MedicationSource,
  MedicationStrength,
} from "@pluma/contracts/rx/prescription-safety";

export const medicationCatalogVersion = "2026-12-24.1";

const source = (title: string, url: string, section: string): MedicationSource => ({
  title,
  url,
  section,
  verifiedOn: "2026-12-24",
});

const diabetes = source(
  "Ministério da Saúde — PCDT Diabete Melito Tipo 2 (2026)",
  "https://www.gov.br/conitec/pt-br/midias/protocolos/2026/pcdt-diabete-melito-tipo-2",
  "§ 8.3.1, p. 23",
);
const cozaar = source(
  "Organon — Cozaar, bula profissional",
  "https://www.organon.com/brazil/wp-content/uploads/sites/33/2023/06/cozaar_bula_profissional.pdf",
  "Composição, p. 1; itens 4 e 5",
);
const hyzaar = source(
  "Organon — Hyzaar, bula profissional",
  "https://www.organon.com/brazil/wp-content/uploads/sites/33/2023/06/hyzaar_bula_profissional.pdf",
  "Composição, p. 1; gestação, p. 9",
);
const novalginaTablet = source(
  "Opella — Novalgina comprimidos, bula",
  "https://www.novalgina.com.br/produtos/adulto/1g-comprimido/bula",
  "Identificação, composição e itens 3 e 4",
);
const novalginaDrops = source(
  "Opella — Novalgina gotas, bula",
  "https://www.novalgina.com.br/dam/jcr%3A26e2ea29-7e8b-4352-98ec-653b5c2c3997/bula_gotas.pdf",
  "Identificação, composição e itens 3 e 4",
);
const novalginaSolution = source(
  "Opella — Novalgina solução oral, bula",
  "https://www.novalgina.com.br/dam/jcr%3A339ea4bf-b9c1-43d1-9392-b86a1078e287/Bula%20Novalgina%20Solu%C3%A7%C3%A3o%20Oral.pdf",
  "Identificação e composição",
);
const tylenol = source(
  "Tylenol 500 mg e 750 mg — bula do paciente",
  "https://edit.tylenol.com.br/sites/tylenol_br/files/bula_paciente_tylenol_500mg_e_750_mg.pdf",
  "Identificação, composição e itens 3 e 4",
);
const tylenolDc = source(
  "Tylenol DC — bula do paciente",
  "https://edit.tylenol.com.br/sites/tylenol_br/files/bula_paciente_tylenol_dc_0.pdf",
  "Identificação e composição",
);
const clavulin = source(
  "GSK — Clavulin comprimidos, bula",
  "https://br.gsk.com/media/vcpb0r5f/clavulin-comprimidos.pdf",
  "Composição, p. 1",
);
const clavulinBd = source(
  "GSK — Clavulin BD comprimidos, bula",
  "https://br.gsk.com/media/6265/clavulin-bd-comprimidos.pdf",
  "Composição, p. 1",
);
const aerolin = source(
  "GSK — Aerolin spray, bula profissional",
  "https://br.gsk.com/media/5wtj4ekh/aerolin-spray.pdf",
  "Composição e equivalência de sal, p. 1",
);
const rename = (page: number) =>
  source(
    "Ministério da Saúde — RENAME 2024, 2ª edição (2025)",
    "https://bvsms.saude.gov.br/bvs/publicacoes/relacao_nacional_medicamentos_2024_2ed.pdf#page=" +
      page,
    "Identidade da substância, p. " + page,
  );
const rdcIdentity = (section: string) =>
  source(
    "Anvisa — RDC 1.052/2026, Anexo I",
    "https://anvisalegis.datalegis.net/action/ActionDatalegis.php?acao=abrirTextoAto&codTipo=&cod_menu=1696&cod_modulo=134&desItem=&desItemFim=&numeroAto=00001052&orgao=RDC%2FDC%2FANVISA%2FMS&pesquisa=true&seqAto=000&tipo=RDC&valorAno=2026",
    section,
  );

function ingredient(ingredientId: string, dcb: string, evidence: MedicationSource) {
  return { ingredientId, dcb, source: evidence } satisfies MedicationIngredient;
}

export const catalogIngredients = {
  metformin: ingredient("metformin", "cloridrato de metformina", diabetes),
  losartan: ingredient("losartan", "losartana potássica", cozaar),
  hydrochlorothiazide: ingredient("hydrochlorothiazide", "hidroclorotiazida", hyzaar),
  metamizole: ingredient("metamizole", "dipirona monoidratada", novalginaTablet),
  paracetamol: ingredient("paracetamol", "paracetamol", tylenol),
  caffeine: ingredient("caffeine", "cafeína", tylenolDc),
  amoxicillin: ingredient("amoxicillin", "amoxicilina", clavulin),
  "clavulanic-acid": ingredient("clavulanic-acid", "clavulanato de potássio", clavulin),
  salbutamol: ingredient("salbutamol", "sulfato de salbutamol", aerolin),
  warfarin: ingredient("warfarin", "varfarina", rename(42)),
  simvastatin: ingredient("simvastatin", "sinvastatina", rename(49)),
  omeprazole: ingredient("omeprazole", "omeprazol", rename(32)),
  aspirin: ingredient(
    "aspirin",
    "ácido acetilsalicílico",
    source(
      "Ministério da Saúde — RENAME 2024",
      "https://bvsms.saude.gov.br/bvs/publicacoes/relacao_nacional_medicamentos_2024.pdf#page=124",
      "Anexo I, identidade da substância",
    ),
  ),
  methylphenidate: ingredient("methylphenidate", "metilfenidato", rdcIdentity("Lista A3, item 12")),
  clonazepam: ingredient("clonazepam", "clonazepam", rdcIdentity("Lista B1, item 21")),
  sibutramine: ingredient("sibutramine", "sibutramina", rdcIdentity("Lista B2, item 8")),
  sertraline: ingredient("sertraline", "sertralina", rdcIdentity("Lista C1, item 181")),
  isotretinoin: ingredient("isotretinoin", "isotretinoína", rdcIdentity("Lista C2, item 4")),
  thalidomide: ingredient(
    "thalidomide",
    "ftalimidoglutarimida (talidomida)",
    rdcIdentity("Lista C3, item 1"),
  ),
} satisfies Record<string, MedicationIngredient>;

export type CatalogIngredientId = keyof typeof catalogIngredients;

const identity = (
  ingredientIds: readonly CatalogIngredientId[],
  aliases: readonly string[],
  options?: { partial?: true; source?: MedicationSource },
) => ({ ingredientIds, aliases, ...options });

export const catalogIdentities = [
  identity(["metformin"], ["metformina", "cloridrato de metformina", "metformin"]),
  identity(["metformin"], ["glifage"], {
    source: source(
      "Anvisa — CMED, conformidade 07/07/2025",
      "https://www.gov.br/anvisa/pt-br/assuntos/medicamentos/cmed/precos/arquivos/pdf_conformidade_site_20250707_104547402.pdf#page=668",
      "Identidade da marca Glifage, p. 668; sem dados de preços",
    ),
  }),
  identity(["losartan"], ["losartana", "losartana potássica", "losartan", "cozaar"]),
  identity(["hydrochlorothiazide"], ["hidroclorotiazida", "hydrochlorothiazide"]),
  identity(["losartan", "hydrochlorothiazide"], ["hyzaar"], { source: hyzaar }),
  identity(["metamizole"], ["dipirona", "dipirona monoidratada", "metamizol"]),
  identity(["metamizole"], ["novalgina"], { partial: true, source: novalginaTablet }),
  identity(["paracetamol"], ["paracetamol", "acetaminofeno", "acetaminophen"]),
  identity(["paracetamol"], ["tylenol"], { partial: true, source: tylenol }),
  identity(["paracetamol", "caffeine"], ["tylenol dc"], { source: tylenolDc }),
  identity(["caffeine"], ["cafeína"]),
  identity(["amoxicillin"], ["amoxicilina", "amoxicillin", "amoxicilina tri-hidratada"]),
  identity(["clavulanic-acid"], ["ácido clavulânico", "clavulanato de potássio", "clavulanato"]),
  identity(["amoxicillin", "clavulanic-acid"], ["clavulin"], { source: clavulin }),
  identity(["amoxicillin", "clavulanic-acid"], ["clavulin bd"], { source: clavulinBd }),
  identity(["salbutamol"], ["salbutamol", "sulfato de salbutamol"]),
  identity(["salbutamol"], ["aerolin"], { partial: true, source: aerolin }),
  identity(["warfarin"], ["varfarina", "warfarin"]),
  identity(["simvastatin"], ["sinvastatina", "simvastatin"]),
  identity(["omeprazole"], ["omeprazol", "omeprazole"]),
  identity(["aspirin"], ["ácido acetilsalicílico", "aas", "aspirina"]),
  identity(["methylphenidate"], ["metilfenidato", "methylphenidate"]),
  identity(["clonazepam"], ["clonazepam"]),
  identity(["sibutramine"], ["sibutramina", "sibutramine"]),
  identity(["sertraline"], ["sertralina", "sertraline"]),
  identity(["isotretinoin"], ["isotretinoína", "isotretinoin"]),
  identity(
    ["thalidomide"],
    ["talidomida", "ftalimidoglutarimida", "ftalimidoglutarimida (talidomida)"],
  ),
];

const strength = (
  id: CatalogIngredientId,
  value: string,
  per: MedicationStrength["per"],
  basis: MedicationStrength["basis"] = "label",
  unit: MedicationStrength["unit"] = "mg",
  equivalentSalt?: MedicationStrength["equivalentSalt"],
) => ({
  ...catalogIngredients[id],
  strength: { value, unit, per, basis, ...(equivalentSalt && { equivalentSalt }) },
});
const tablet = (id: CatalogIngredientId, value: string, basis?: MedicationStrength["basis"]) =>
  strength(id, value, "tablet", basis);

function presentation(
  id: string,
  name: string,
  form: MedicationPresentation["form"],
  evidence: MedicationSource,
  ingredients: MedicationPresentation["ingredients"],
  aliases: readonly string[],
): MedicationPresentation {
  const inhaled = form === "inhaler";
  return {
    presentationId: id,
    catalogVersion: medicationCatalogVersion,
    name,
    form,
    route: inhaled ? "Inalatória" : "VO",
    normalizedRoute: inhaled ? "inhalation" : "oral",
    ingredients,
    source: evidence,
    aliases,
  };
}

export const medicationPresentations: readonly MedicationPresentation[] = [
  ...["500", "850"].map((value) =>
    presentation(
      "metformin-tablet-" + value,
      "Cloridrato de metformina " + value + " mg comprimido",
      "tablet",
      diabetes,
      [tablet("metformin", value, "salt")],
      ["Metformina " + value + " mg comprimido"],
    ),
  ),
  ...["50", "100"].map((value) =>
    presentation(
      "cozaar-tablet-" + value,
      "Cozaar " + value + " mg comprimido",
      "tablet",
      cozaar,
      [tablet("losartan", value, "salt")],
      ["Cozaar " + value + " mg"],
    ),
  ),
  ...(
    [
      ["50", "12.5", "12,5"],
      ["100", "25", "25"],
    ] as const
  ).map(([a, b, display]) =>
    presentation(
      "hyzaar-tablet-" + a + "-" + b,
      "Hyzaar " + a + " mg + " + display + " mg comprimido",
      "tablet",
      hyzaar,
      [tablet("losartan", a, "salt"), tablet("hydrochlorothiazide", b)],
      ["Hyzaar " + a + " mg + " + display + " mg"],
    ),
  ),
  ...["500", "1000"].map((value) =>
    presentation(
      "novalgina-tablet-" + value,
      "Novalgina " + value + " mg comprimido",
      "tablet",
      novalginaTablet,
      [tablet("metamizole", value, "salt")],
      ["Novalgina " + value + " mg"],
    ),
  ),
  presentation(
    "novalgina-drops-500",
    "Novalgina gotas 500 mg/mL",
    "oral_drops",
    novalginaDrops,
    [strength("metamizole", "500", "mL", "salt")],
    ["Novalgina 500 mg/mL gotas"],
  ),
  presentation(
    "novalgina-solution-50",
    "Novalgina solução oral 50 mg/mL",
    "oral_solution",
    novalginaSolution,
    [strength("metamizole", "50", "mL", "salt")],
    ["Novalgina 50 mg/mL solução oral"],
  ),
  ...["500", "750"].map((value) =>
    presentation(
      "tylenol-tablet-" + value,
      "Tylenol " + value + " mg comprimido",
      "tablet",
      tylenol,
      [tablet("paracetamol", value)],
      ["Tylenol " + value + " mg"],
    ),
  ),
  presentation(
    "tylenol-dc-500-65",
    "Tylenol DC 500 mg + 65 mg comprimido",
    "tablet",
    tylenolDc,
    [tablet("paracetamol", "500"), tablet("caffeine", "65")],
    ["Tylenol DC 500 mg + 65 mg"],
  ),
  presentation(
    "clavulin-tablet-500-125",
    "Clavulin 500 mg + 125 mg comprimido",
    "tablet",
    clavulin,
    [tablet("amoxicillin", "500", "moiety"), tablet("clavulanic-acid", "125", "moiety")],
    ["Clavulin 500 mg + 125 mg"],
  ),
  presentation(
    "clavulin-bd-tablet-875-125",
    "Clavulin BD 875 mg + 125 mg comprimido",
    "tablet",
    clavulinBd,
    [tablet("amoxicillin", "875", "moiety"), tablet("clavulanic-acid", "125", "moiety")],
    ["Clavulin BD 875 mg + 125 mg"],
  ),
  presentation(
    "aerolin-inhaler-100",
    "Aerolin spray 100 mcg/dose",
    "inhaler",
    aerolin,
    [
      strength("salbutamol", "100", "actuation", "moiety", "mcg", {
        value: "120.5",
        unit: "mcg",
      }),
    ],
    ["Aerolin 100 mcg/dose spray"],
  ),
];
