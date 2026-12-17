import {
  type Entry,
  protocol,
  drug,
  renalRange,
  amoxicillinRenal,
  amoxicillinClavulanate,
  urinary,
} from "./legacy";

export const infections: readonly Entry[] = [
  protocol(
    "pneumonia-comunitaria",
    "Pneumonia adquirida na comunidade (PAC) ambulatorial",
    ["PAC", "pneumonia", "tosse", "febre"],
    "Pneumologia",
    "Pneumonia adquirida na comunidade (PAC, tosse com febre ou escarro, infecção pulmonar) com indicação de antibioticoterapia ambulatorial.",
    "Confirmar PAC de baixo risco e reavaliar em 48–72 horas. Considerar azitromicina separadamente conforme resistência local e risco de QT longo.",
    [
      drug("amoxicilina", "penicilina", 500, "a cada 8 horas", "5 dias", {
        renalRules: amoxicillinRenal,
      }),
      drug("azitromicina", "macrolídeo", 500, "1 vez ao dia", "3 dias", {
        selection: "alternative",
      }),
    ],
    [
      "https://saude.curitiba.pr.gov.br/images/PNEUMONIA%20EM%20ADULTOS%20NA%20APS%201.pdf",
      "https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=05e88717-2ce3-4b1a-88af-c3f61a2d8cd5",
    ],
  ),
  protocol(
    "cistite-nao-complicada",
    "Cistite aguda não complicada",
    ["cistite", "ITU", "disúria", "urgência miccional", "polaciúria"],
    "Urologia",
    "Cistite aguda não complicada ou infecção do trato urinário inferior (disúria, urgência ou frequência miccional sem febre nem dor lombar).",
    "Aplicar em mulher adulta não gestante, sem suspeita de pielonefrite. Fosfomicina é alternativa para seleção clínica separada.",
    [
      drug("nitrofurantoína", "nitrofurano", 100, "a cada 6 horas", "5 dias", {
        instructions: "Usar cápsula de macrocristais com alimentos.",
        pregnancy: "block",
        renalRules: [
          {
            ...renalRange(
              "indexedEgfr",
              0,
              30,
              "Nitrofurantoína contraindicada neste protocolo com TFGe abaixo de 30 mL/min/1,73 m².",
            ),
            action: "block",
          },
        ],
      }),
      drug("fosfomicina trometamol", "fosfomicina", 3, "dose única", "1 dia", {
        unit: "g",
        renameSus: false,
        selection: "alternative",
        instructions: "Dose expressa em fosfomicina.",
      }),
    ],
    [urinary],
  ),
  protocol(
    "pielonefrite-aguda",
    "Pielonefrite aguda não complicada",
    ["pielonefrite", "dor lombar", "febre", "ITU alta"],
    "Urologia",
    "Pielonefrite aguda (infecção do trato urinário superior com febre, calafrios ou dor lombar) com indicação de manejo ambulatorial.",
    "Confirmar estabilidade, colher urocultura e verificar sensibilidade ou resistência local antes de selecionar ciprofloxacino oral.",
    [
      drug("ciprofloxacino", "fluoroquinolona", 500, "a cada 12 horas", "7 dias", {
        pregnancy: "block",
        lactation: "review",
        renalRules: [
          {
            ...renalRange(
              "creatinineClearance",
              0,
              15,
              "Individualizar o esquema em disfunção renal avançada ou diálise.",
            ),
            action: "block",
          },
          {
            ...renalRange(
              "creatinineClearance",
              15,
              30,
              "Confirmar ClCr e o intervalo ajustado antes da prescrição.",
            ),
            action: "adjust",
            frequency: "a cada 18 horas após confirmar ClCr de 15 a 29 mL/min",
          },
        ],
      }),
    ],
    [
      urinary,
      "https://www.dailymed.nlm.nih.gov/dailymed/fda/fdaDrugXsl.cfm?setid=74e2dd24-5c6e-4dde-a2ab-f2d2e61734d8&type=display",
    ],
  ),
  protocol(
    "faringoamigdalite-estreptococica",
    "Faringoamigdalite estreptocócica",
    ["faringite", "amigdalite", "odinofagia", "estreptococo"],
    "Otorrinolaringologia e oftalmologia",
    "Faringoamigdalite bacteriana estreptocócica aguda (dor de garganta, exsudato amigdaliano, odinofagia).",
    "Confirmar estreptococo do grupo A pelo teste indicado.",
    [
      drug("amoxicilina", "penicilina", 500, "a cada 12 horas", "10 dias", {
        renalRules: amoxicillinRenal,
      }),
    ],
    [
      "https://www.cdc.gov/group-a-strep/hcp/clinical-guidance/strep-throat.html",
      "https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=05e88717-2ce3-4b1a-88af-c3f61a2d8cd5",
    ],
  ),
  protocol(
    "rinossinusite-bacteriana",
    "Rinossinusite bacteriana aguda",
    ["sinusite", "rinossinusite", "dor facial", "secreção purulenta"],
    "Otorrinolaringologia e oftalmologia",
    "Rinossinusite bacteriana aguda (secreção nasal purulenta, pressão ou dor facial).",
    "Confirmar critérios clínicos de etiologia bacteriana e indicação de antibiótico.",
    [amoxicillinClavulanate()],
    [
      "https://aao-hnsfjournals.onlinelibrary.wiley.com/doi/10.1002/ohn.1344",
      "https://www.dailymed.nlm.nih.gov/dailymed/fda/fdaDrugXsl.cfm?setid=174cc098-fe49-4f1a-87e2-601c7573f0db&type=display",
    ],
  ),
  protocol(
    "celulite-erisipela",
    "Celulite ou erisipela ambulatorial",
    ["celulite", "erisipela", "eritema", "pele"],
    "Dermatologia",
    "Infecção aguda de pele ou partes moles (celulite ou erisipela com eritema localizado, calor e edema).",
    "Aplicar em infecção não purulenta sem sinais sistêmicos. Reavaliar em 48–72 horas e estender se a resposta for insuficiente.",
    [
      drug("cefalexina", "cefalosporina", 500, "a cada 6 horas", "5 dias", {
        renalRules: [
          {
            ...renalRange(
              "creatinineClearance",
              0,
              30,
              "Definir dose e intervalo pela ClCr e pela apresentação disponível.",
            ),
            action: "block",
          },
          {
            ...renalRange(
              "creatinineClearance",
              30,
              60,
              "Limitar a 1 g/dia após confirmar ClCr de 30 a 59 mL/min.",
            ),
            action: "adjust",
            frequency: "a cada 12 horas",
          },
        ],
      }),
    ],
    [
      "https://www.idsociety.org/practice-guideline/skin-and-soft-tissue-infections/",
      "https://www.dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=e8b3ece4-cf73-416c-8767-68f425df35f8",
    ],
  ),
];
