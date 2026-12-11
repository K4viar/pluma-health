import type { CalculatorId } from "@pluma/medcalc-core/registry";
import { portedMetadata } from "@pluma/medcalc-core/ported-metadata";

type PresentationRenderer =
  { kind: "simple" | "questionnaire"; loadForm: () => Promise<unknown> } | { kind: "specialized" };

const presentations = {
  "abcd2-ait": { kind: "simple", loadForm: () => import("./forms/abcd2-ait") },
  "acid-base-electrolytes": {
    kind: "simple",
    loadForm: () => import("./forms/acid-base-electrolytes"),
  },
  aims65: { kind: "simple", loadForm: () => import("./forms/aims65") },
  "ajuste-posologico-da-vancomicina": {
    kind: "simple",
    loadForm: () => import("./forms/ajuste-posologico-da-vancomicina"),
  },
  "aldrete-e-kroulik": { kind: "simple", loadForm: () => import("./forms/aldrete-e-kroulik") },
  "alvarado-apendicite": { kind: "simple", loadForm: () => import("./forms/alvarado-apendicite") },
  "apache-ii": { kind: "simple", loadForm: () => import("./forms/apache-ii") },
  "apgar-score": { kind: "specialized" },
  "appendicitis-risk": { kind: "simple", loadForm: () => import("./forms/appendicitis-risk") },
  "atividade-da-doenca-de-crohn-cdai": {
    kind: "simple",
    loadForm: () => import("./forms/atividade-da-doenca-de-crohn-cdai"),
  },
  "audit-c": { kind: "questionnaire", loadForm: () => import("./forms/audit-c") },
  "barthel-index": { kind: "questionnaire", loadForm: () => import("./forms/barthel-index") },
  "bisap-mortalidade-de-pancreatite": {
    kind: "simple",
    loadForm: () => import("./forms/bisap-mortalidade-de-pancreatite"),
  },
  "bishop-score": { kind: "specialized" },
  "bmi-universal": { kind: "specialized" },
  "braden-scale": { kind: "questionnaire", loadForm: () => import("./forms/braden-scale") },
  cage: { kind: "simple", loadForm: () => import("./forms/cage") },
  "cam-icu-delirium": { kind: "simple", loadForm: () => import("./forms/cam-icu-delirium") },
  "candida-escore": { kind: "simple", loadForm: () => import("./forms/candida-escore") },
  "caprini-risco-de-tvp": {
    kind: "simple",
    loadForm: () => import("./forms/caprini-risco-de-tvp"),
  },
  "carga-tabagica": { kind: "simple", loadForm: () => import("./forms/carga-tabagica") },
  "chads-vasc": { kind: "specialized" },
  "chads2-escore": { kind: "simple", loadForm: () => import("./forms/chads2-escore") },
  "child-pugh-cirrose": { kind: "simple", loadForm: () => import("./forms/child-pugh-cirrose") },
  "ciwa-ar": { kind: "simple", loadForm: () => import("./forms/ciwa-ar") },
  "classificacao-do-controle-da-asma-gina-2025": {
    kind: "simple",
    loadForm: () => import("./forms/classificacao-do-controle-da-asma-gina-2025"),
  },
  "classificacao-funcional-nyha": {
    kind: "simple",
    loadForm: () => import("./forms/classificacao-funcional-nyha"),
  },
  "clearance-de-creatinina-ckd-epi": {
    kind: "simple",
    loadForm: () => import("./forms/clearance-de-creatinina-ckd-epi"),
  },
  "clearance-de-creatinina-mdrd": {
    kind: "simple",
    loadForm: () => import("./forms/clearance-de-creatinina-mdrd"),
  },
  "coma-four": { kind: "simple", loadForm: () => import("./forms/coma-four") },
  "conversao-de-benzodiazepinicos": {
    kind: "simple",
    loadForm: () => import("./forms/conversao-de-benzodiazepinicos"),
  },
  "conversao-de-corticoides": {
    kind: "simple",
    loadForm: () => import("./forms/conversao-de-corticoides"),
  },
  "conversao-de-gotas-min-para-ml-h": {
    kind: "simple",
    loadForm: () => import("./forms/conversao-de-gotas-min-para-ml-h"),
  },
  "conversao-de-opioides": {
    kind: "simple",
    loadForm: () => import("./forms/conversao-de-opioides"),
  },
  "conversao-entre-mcg-kg-min-e-ml-h": {
    kind: "simple",
    loadForm: () => import("./forms/conversao-entre-mcg-kg-min-e-ml-h"),
  },
  "cpis-pneumonia-hospitalar": {
    kind: "simple",
    loadForm: () => import("./forms/cpis-pneumonia-hospitalar"),
  },
  "criterios-gelf-linfoma-folicular": {
    kind: "simple",
    loadForm: () => import("./forms/criterios-gelf-linfoma-folicular"),
  },
  "crusade-sangramento-pos-iam": {
    kind: "simple",
    loadForm: () => import("./forms/crusade-sangramento-pos-iam"),
  },
  "curb-65": { kind: "specialized" },
  "das-28-pcr-artrite-reumatoide": {
    kind: "simple",
    loadForm: () => import("./forms/das-28-pcr-artrite-reumatoide"),
  },
  "das-28-vhs-artrite-reumatoide": {
    kind: "simple",
    loadForm: () => import("./forms/das-28-vhs-artrite-reumatoide"),
  },
  "deficit-de-ferro-corporal": {
    kind: "simple",
    loadForm: () => import("./forms/deficit-de-ferro-corporal"),
  },
  "doses-para-sequencia-rapida-de-iot": {
    kind: "simple",
    loadForm: () => import("./forms/doses-para-sequencia-rapida-de-iot"),
  },
  "estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk": {
    kind: "simple",
    loadForm: () =>
      import("./forms/estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk"),
  },
  "euroscore-ii-european-system-for-cardiac-operative-risk-evaluation": {
    kind: "simple",
    loadForm: () =>
      import("./forms/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation"),
  },
  "fetal-biometry": { kind: "specialized" },
  "fib-4": { kind: "simple", loadForm: () => import("./forms/fib-4") },
  "fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica": {
    kind: "simple",
    loadForm: () => import("./forms/fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica"),
  },
  "fisher-hemorragia-subaracnoide": {
    kind: "simple",
    loadForm: () => import("./forms/fisher-hemorragia-subaracnoide"),
  },
  "framingham-risco-de-doenca-cardiovascular": {
    kind: "simple",
    loadForm: () => import("./forms/framingham-risco-de-doenca-cardiovascular"),
  },
  "friedewald-ldl-colesterol": {
    kind: "simple",
    loadForm: () => import("./forms/friedewald-ldl-colesterol"),
  },
  "gad-7": { kind: "questionnaire", loadForm: () => import("./forms/gad-7") },
  gcs: { kind: "specialized" },
  "gest-calc": { kind: "specialized" },
  "glasgow-com-resposta-pupilar": {
    kind: "simple",
    loadForm: () => import("./forms/glasgow-com-resposta-pupilar"),
  },
  "glasgow-pediatrica": { kind: "specialized" },
  "glicemia-media-estimada-pela-hba1c": {
    kind: "simple",
    loadForm: () => import("./forms/glicemia-media-estimada-pela-hba1c"),
  },
  "gold-abe": { kind: "simple", loadForm: () => import("./forms/gold-abe") },
  "grace-escore-infarto-do-miocardio": {
    kind: "simple",
    loadForm: () => import("./forms/grace-escore-infarto-do-miocardio"),
  },
  "gradiente-de-abumina-soro-ascite-gasa": {
    kind: "simple",
    loadForm: () => import("./forms/gradiente-de-abumina-soro-ascite-gasa"),
  },
  "graduacao-na-angina-de-peito-ccs": {
    kind: "simple",
    loadForm: () => import("./forms/graduacao-na-angina-de-peito-ccs"),
  },
  "gravidade-da-cetoacidose-diabetica": {
    kind: "simple",
    loadForm: () => import("./forms/gravidade-da-cetoacidose-diabetica"),
  },
  "gravidade-da-dermatite-atopica-scorad": {
    kind: "simple",
    loadForm: () => import("./forms/gravidade-da-dermatite-atopica-scorad"),
  },
  "gravidade-da-psoriase-pasi": {
    kind: "simple",
    loadForm: () => import("./forms/gravidade-da-psoriase-pasi"),
  },
  "gravidade-do-tep-pesi": {
    kind: "simple",
    loadForm: () => import("./forms/gravidade-do-tep-pesi"),
  },
  "gravidade-endoscopica-da-colite-ulcerativa-uceis": {
    kind: "simple",
    loadForm: () => import("./forms/gravidade-endoscopica-da-colite-ulcerativa-uceis"),
  },
  "harvey-bradshaw-para-doenca-de-crohn": {
    kind: "simple",
    loadForm: () => import("./forms/harvey-bradshaw-para-doenca-de-crohn"),
  },
  "has-bled": { kind: "specialized" },
  "heart-score": { kind: "specialized" },
  "hipertermia-maligna": { kind: "simple", loadForm: () => import("./forms/hipertermia-maligna") },
  "idade-gestacional-por-capurro-somatico": {
    kind: "simple",
    loadForm: () => import("./forms/idade-gestacional-por-capurro-somatico"),
  },
  "ig-por-capurro-neurologico": {
    kind: "simple",
    loadForm: () => import("./forms/ig-por-capurro-neurologico"),
  },
  "imc-e-superficie-corporal": {
    kind: "simple",
    loadForm: () => import("./forms/imc-e-superficie-corporal"),
  },
  "infusao-bi-mg-kg-hour": {
    kind: "simple",
    loadForm: () => import("./forms/infusao-bi-mg-kg-hour"),
  },
  "interpretador-de-gasometria-arterial": {
    kind: "simple",
    loadForm: () => import("./forms/interpretador-de-gasometria-arterial"),
  },
  "iss-gravidade-no-trauma": {
    kind: "simple",
    loadForm: () => import("./forms/iss-gravidade-no-trauma"),
  },
  "katz-adl": { kind: "questionnaire", loadForm: () => import("./forms/katz-adl") },
  "kdigo-aki": { kind: "simple", loadForm: () => import("./forms/kdigo-aki") },
  "kdigo-ckd": { kind: "simple", loadForm: () => import("./forms/kdigo-ckd") },
  "khorana-risco-de-tev": {
    kind: "simple",
    loadForm: () => import("./forms/khorana-risco-de-tev"),
  },
  lawton: { kind: "simple", loadForm: () => import("./forms/lawton") },
  lee: { kind: "simple", loadForm: () => import("./forms/lee") },
  "lee-vasc": { kind: "simple", loadForm: () => import("./forms/lee-vasc") },
  "light-criteria": { kind: "simple", loadForm: () => import("./forms/light-criteria") },
  "maddrey-hepatopatia-alcoolica": {
    kind: "simple",
    loadForm: () => import("./forms/maddrey-hepatopatia-alcoolica"),
  },
  "maggic-insuficiencia-cardiaca": {
    kind: "simple",
    loadForm: () => import("./forms/maggic-insuficiencia-cardiaca"),
  },
  "mayo-completo-para-ucu": {
    kind: "simple",
    loadForm: () => import("./forms/mayo-completo-para-ucu"),
  },
  "meld-meld-na-cirrose": {
    kind: "simple",
    loadForm: () => import("./forms/meld-meld-na-cirrose"),
  },
  "modelo-de-risco-de-lille": {
    kind: "simple",
    loadForm: () => import("./forms/modelo-de-risco-de-lille"),
  },
  "nacional-para-alerta-precoce-2-news-2": {
    kind: "simple",
    loadForm: () => import("./forms/nacional-para-alerta-precoce-2-news-2"),
  },
  "neonatal-bilirubin": { kind: "specialized" },
  "new-ballard-score": { kind: "simple", loadForm: () => import("./forms/new-ballard-score") },
  nihss: { kind: "specialized" },
  "nivel-serico-total-de-fenitoina": {
    kind: "simple",
    loadForm: () => import("./forms/nivel-serico-total-de-fenitoina"),
  },
  padua: { kind: "simple", loadForm: () => import("./forms/padua") },
  "pao2-ideal-pela-idade": {
    kind: "simple",
    loadForm: () => import("./forms/pao2-ideal-pela-idade"),
  },
  "parkland-queimadura": { kind: "simple", loadForm: () => import("./forms/parkland-queimadura") },
  "pecarn-head-trauma": { kind: "simple", loadForm: () => import("./forms/pecarn-head-trauma") },
  "pediatric-fluids": { kind: "specialized" },
  "performance-ecog": { kind: "simple", loadForm: () => import("./forms/performance-ecog") },
  "performance-karnofsky-kps": {
    kind: "simple",
    loadForm: () => import("./forms/performance-karnofsky-kps"),
  },
  "pesi-simplificado-gravidade-do-tep": {
    kind: "simple",
    loadForm: () => import("./forms/pesi-simplificado-gravidade-do-tep"),
  },
  "phq-9": { kind: "questionnaire", loadForm: () => import("./forms/phq-9") },
  "pneumonia-disposition": { kind: "specialized" },
  "pressao-arterial-media-pam": {
    kind: "simple",
    loadForm: () => import("./forms/pressao-arterial-media-pam"),
  },
  "pressao-arterial-na-pediatria-1-a-13-anos": {
    kind: "simple",
    loadForm: () => import("./forms/pressao-arterial-na-pediatria-1-a-13-anos"),
  },
  "prognostico-no-mieloma-multiplo-r-iss": {
    kind: "simple",
    loadForm: () => import("./forms/prognostico-no-mieloma-multiplo-r-iss"),
  },
  "prognostico-paliativo-pap": {
    kind: "simple",
    loadForm: () => import("./forms/prognostico-paliativo-pap"),
  },
  "prognostico-paliativo-ppi": {
    kind: "simple",
    loadForm: () => import("./forms/prognostico-paliativo-ppi"),
  },
  qtc: { kind: "specialized" },
  "raimondi-coma": { kind: "simple", loadForm: () => import("./forms/raimondi-coma") },
  "ramsay-sedacao": { kind: "simple", loadForm: () => import("./forms/ramsay-sedacao") },
  "ranson-pancreatite": { kind: "simple", loadForm: () => import("./forms/ranson-pancreatite") },
  "rass-agitacao-sedacao": {
    kind: "simple",
    loadForm: () => import("./forms/rass-agitacao-sedacao"),
  },
  "relacao-pao2-fio2-ards": {
    kind: "simple",
    loadForm: () => import("./forms/relacao-pao2-fio2-ards"),
  },
  "relacao-proteina-creatinina-urinaria-amostra-isolada": {
    kind: "simple",
    loadForm: () => import("./forms/relacao-proteina-creatinina-urinaria-amostra-isolada"),
  },
  "renal-drug-dosing": { kind: "specialized" },
  "reposicao-de-bicarbonato": {
    kind: "simple",
    loadForm: () => import("./forms/reposicao-de-bicarbonato"),
  },
  "revised-geneva": { kind: "simple", loadForm: () => import("./forms/revised-geneva") },
  "risco-cardiaco-de-detsky": {
    kind: "simple",
    loadForm: () => import("./forms/risco-cardiaco-de-detsky"),
  },
  "risco-cardiaco-de-goldman": {
    kind: "simple",
    loadForm: () => import("./forms/risco-cardiaco-de-goldman"),
  },
  "risco-de-arritmia-ventricular": {
    kind: "simple",
    loadForm: () => import("./forms/risco-de-arritmia-ventricular"),
  },
  "risco-de-embolia-paradoxal-rope": {
    kind: "simple",
    loadForm: () => import("./forms/risco-de-embolia-paradoxal-rope"),
  },
  "risco-de-mortalidade-na-ic-gwtg": {
    kind: "simple",
    loadForm: () => import("./forms/risco-de-mortalidade-na-ic-gwtg"),
  },
  "risco-de-neutropenia-febril-mascc": {
    kind: "simple",
    loadForm: () => import("./forms/risco-de-neutropenia-febril-mascc"),
  },
  "rockall-hda": { kind: "specialized" },
  "rodwell-sepse-neonatal": {
    kind: "simple",
    loadForm: () => import("./forms/rodwell-sepse-neonatal"),
  },
  "rox-index": { kind: "simple", loadForm: () => import("./forms/rox-index") },
  "sampson-nih-ldl": { kind: "simple", loadForm: () => import("./forms/sampson-nih-ldl") },
  "san-francisco-sincope": {
    kind: "simple",
    loadForm: () => import("./forms/san-francisco-sincope"),
  },
  "saps-ii-gravidade-em-cti": {
    kind: "simple",
    loadForm: () => import("./forms/saps-ii-gravidade-em-cti"),
  },
  "sas-agitacao-sedacao": {
    kind: "simple",
    loadForm: () => import("./forms/sas-agitacao-sedacao"),
  },
  "saturacao-de-transferrina-ist": {
    kind: "simple",
    loadForm: () => import("./forms/saturacao-de-transferrina-ist"),
  },
  "sevilla-candidemia": { kind: "simple", loadForm: () => import("./forms/sevilla-candidemia") },
  "sic-sepsis-induced-coagulopathy": {
    kind: "simple",
    loadForm: () => import("./forms/sic-sepsis-induced-coagulopathy"),
  },
  sofa: { kind: "specialized" },
  "sore-throat": { kind: "simple", loadForm: () => import("./forms/sore-throat") },
  "spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2": {
    kind: "simple",
    loadForm: () => import("./forms/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2"),
  },
  "tamanho-de-tot-em-pediatria": {
    kind: "simple",
    loadForm: () => import("./forms/tamanho-de-tot-em-pediatria"),
  },
  "tash-risco-de-transfusao-macica": {
    kind: "simple",
    loadForm: () => import("./forms/tash-risco-de-transfusao-macica"),
  },
  "tc-precoce-aspects": { kind: "simple", loadForm: () => import("./forms/tc-precoce-aspects") },
  "teste-de-fagerstrom": { kind: "simple", loadForm: () => import("./forms/teste-de-fagerstrom") },
  "testosterona-livre-e-biodisponivel": {
    kind: "simple",
    loadForm: () => import("./forms/testosterona-livre-e-biodisponivel"),
  },
  "timi-no-iam-com-supra": {
    kind: "simple",
    loadForm: () => import("./forms/timi-no-iam-com-supra"),
  },
  "timi-no-iam-sem-supra": {
    kind: "simple",
    loadForm: () => import("./forms/timi-no-iam-sem-supra"),
  },
  tokuhashi: { kind: "simple", loadForm: () => import("./forms/tokuhashi") },
  tomita: { kind: "simple", loadForm: () => import("./forms/tomita") },
  "trauma-imaging-rules": { kind: "specialized" },
  "upper-gi-bleed": { kind: "specialized" },
  "volemia-estimada": { kind: "simple", loadForm: () => import("./forms/volemia-estimada") },
  "vte-diagnostic": { kind: "specialized" },
} as const satisfies Record<CalculatorId, PresentationRenderer>;

export type SpecializedCalculatorId = {
  [Id in keyof typeof presentations]: (typeof presentations)[Id]["kind"] extends "specialized"
    ? Id
    : never;
}[keyof typeof presentations];

const searchTags = new Map(Object.values(portedMetadata).map(({ id, tags }) => [id, tags]));

function isPresentationId(id: string): id is CalculatorId {
  return Object.hasOwn(presentations, id);
}

export function getInstrumentPresentation<Id extends CalculatorId>(id: Id) {
  return presentations[id];
}

export function createPresentationCatalog<T extends { readonly id: string }>(catalog: {
  readonly count: number;
  readonly calculators: readonly T[];
}) {
  const ids = new Set<string>();
  const entries = catalog.calculators.map((descriptor) => {
    const { id } = descriptor;
    if (ids.has(id) || !isPresentationId(id)) {
      throw new Error(`Instrumento sem apresentação única no catálogo Lean: ${id}`);
    }
    ids.add(id);
    return { descriptor, renderer: getInstrumentPresentation(id), tags: searchTags.get(id) ?? [] };
  });
  if (ids.size !== catalog.count || ids.size !== Object.keys(presentations).length) {
    throw new Error("O catálogo Lean e o registro de apresentações têm instrumentos diferentes.");
  }
  return entries;
}
