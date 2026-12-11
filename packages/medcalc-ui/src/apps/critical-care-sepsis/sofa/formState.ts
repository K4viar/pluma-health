import { parseFiniteNumber } from "@pluma/medcalc-core/shared/lib/numbers";

import type {
  QSofaInput,
  SofaClassicInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sofa/schema";

export interface RawSofaFormState {
  respiratory: {
    pao2: string;
    fio2: string;
    respiratorySupport: "" | "yes" | "no";
  };
  coagulation: {
    platelets: string;
  };
  hepatic: {
    bilirubin: string;
  };
  cardiovascular: {
    map: string;
    vasoactiveStatus: "" | "none" | "present";
    dopamineInUse: boolean;
    dopamineDose: string;
    dobutamineInUse: boolean;
    epinephrineInUse: boolean;
    epinephrineDose: string;
    norepinephrineInUse: boolean;
    norepinephrineDose: string;
  };
  neurologic: {
    glasgow: string;
  };
  renal: {
    creatinine: string;
    urineOutput: string;
  };
}

export interface RawQSofaFormState {
  alteredMentalStatus: boolean | null;
  respiratoryRateGte22: boolean | null;
  systolicBloodPressureLte100: boolean | null;
}

export type FieldErrors = Partial<Record<string, string>>;

const ALLOWED_SOFA_FIELDS_BY_SECTION = {
  respiratory: ["pao2", "fio2", "respiratorySupport"],
  coagulation: ["platelets"],
  hepatic: ["bilirubin"],
  cardiovascular: [
    "map",
    "vasoactiveStatus",
    "dopamineInUse",
    "dopamineDose",
    "dobutamineInUse",
    "epinephrineInUse",
    "epinephrineDose",
    "norepinephrineInUse",
    "norepinephrineDose",
  ],
  neurologic: ["glasgow"],
  renal: ["creatinine", "urineOutput"],
} as const satisfies {
  [K in keyof RawSofaFormState]: readonly (keyof RawSofaFormState[K])[];
};

export function createInitialSofaFormState(): RawSofaFormState {
  return {
    respiratory: {
      pao2: "",
      fio2: "",
      respiratorySupport: "",
    },
    coagulation: {
      platelets: "",
    },
    hepatic: {
      bilirubin: "",
    },
    cardiovascular: {
      map: "",
      vasoactiveStatus: "",
      dopamineInUse: false,
      dopamineDose: "",
      dobutamineInUse: false,
      epinephrineInUse: false,
      epinephrineDose: "",
      norepinephrineInUse: false,
      norepinephrineDose: "",
    },
    neurologic: {
      glasgow: "",
    },
    renal: {
      creatinine: "",
      urineOutput: "",
    },
  };
}

export function createInitialQSofaFormState(): RawQSofaFormState {
  return {
    alteredMentalStatus: null,
    respiratoryRateGte22: null,
    systolicBloodPressureLte100: null,
  };
}

export function updateSofaFormField(
  previous: RawSofaFormState,
  path: string,
  value: string | boolean,
): RawSofaFormState {
  const keys = path.split(".");
  if (keys.length !== 2) return previous;

  const [rawSection, field] = keys;
  if (!rawSection || !field || !isSofaSection(rawSection)) return previous;

  const section = rawSection;
  const allowedFields = ALLOWED_SOFA_FIELDS_BY_SECTION[section];
  if (!allowedFields.some((allowed) => allowed === field)) return previous;

  if (section === "cardiovascular" && field === "vasoactiveStatus" && value === "none") {
    return {
      ...previous,
      cardiovascular: {
        ...previous.cardiovascular,
        vasoactiveStatus: "none",
        dopamineInUse: false,
        dopamineDose: "",
        dobutamineInUse: false,
        epinephrineInUse: false,
        epinephrineDose: "",
        norepinephrineInUse: false,
        norepinephrineDose: "",
      },
    };
  }

  if (section === "cardiovascular" && value === false) {
    const doseField =
      field === "dopamineInUse"
        ? "dopamineDose"
        : field === "epinephrineInUse"
          ? "epinephrineDose"
          : field === "norepinephrineInUse"
            ? "norepinephrineDose"
            : null;

    if (doseField) {
      return {
        ...previous,
        cardiovascular: {
          ...previous.cardiovascular,
          [field]: false,
          [doseField]: "",
        },
      };
    }
  }

  return {
    ...previous,
    [section]: {
      ...previous[section],
      [field]: value,
    },
  };
}

function isSofaSection(value: string): value is keyof RawSofaFormState {
  return Object.hasOwn(ALLOWED_SOFA_FIELDS_BY_SECTION, value);
}

function parseOptionalNumber(
  raw: string,
  options: {
    min: number;
    max: number;
    label: string;
    disallowRange?: [number, number];
    integer?: boolean;
    minExclusive?: boolean;
  },
): { value?: number; error?: string } {
  const value = parseFiniteNumber(raw);
  if (value === null)
    return raw.trim() ? { error: `${options.label}: informe um número válido.` } : {};

  if (
    options.disallowRange &&
    value > options.disallowRange[0] &&
    value < options.disallowRange[1]
  ) {
    return {
      error: `${options.label}: informe FiO2 como fração (0,21-1) ou porcentagem (21-100).`,
    };
  }

  if (options.integer && !Number.isInteger(value)) {
    return { error: `${options.label}: informe um número inteiro.` };
  }

  const isMinInvalid = options.minExclusive ? value <= options.min : value < options.min;
  if (isMinInvalid || value > options.max) {
    return { error: `${options.label}: valor plausível entre ${options.min} e ${options.max}.` };
  }

  return { value };
}

export function buildSofaInput(form: RawSofaFormState): {
  input: SofaClassicInput;
  errors: FieldErrors;
} {
  const errors: FieldErrors = {};

  const pao2 = parseOptionalNumber(form.respiratory.pao2, {
    min: 20,
    max: 700,
    label: "PaO2",
  });
  if (pao2.error) errors["respiratory.pao2"] = pao2.error;

  const fio2 = parseOptionalNumber(form.respiratory.fio2, {
    min: 0.21,
    max: 100,
    label: "FiO2",
    disallowRange: [1, 21],
  });
  if (fio2.error) errors["respiratory.fio2"] = fio2.error;

  const platelets = parseOptionalNumber(form.coagulation.platelets, {
    min: 0,
    max: 1000,
    label: "Plaquetas",
  });
  if (platelets.error) errors["coagulation.platelets"] = platelets.error;

  const bilirubin = parseOptionalNumber(form.hepatic.bilirubin, {
    min: 0,
    max: 80,
    label: "Bilirrubina",
  });
  if (bilirubin.error) errors["hepatic.bilirubin"] = bilirubin.error;

  const map = parseOptionalNumber(form.cardiovascular.map, {
    min: 20,
    max: 250,
    label: "PAM",
  });
  if (map.error) errors["cardiovascular.map"] = map.error;

  const dopamineDose = parseOptionalNumber(form.cardiovascular.dopamineDose, {
    min: 0,
    max: 200,
    label: "Dose de dopamina",
  });
  if (dopamineDose.error) errors["cardiovascular.dopamineDose"] = dopamineDose.error;

  const epinephrineDose = parseOptionalNumber(form.cardiovascular.epinephrineDose, {
    min: 0,
    max: 5,
    label: "Dose de adrenalina",
  });
  if (epinephrineDose.error) errors["cardiovascular.epinephrineDose"] = epinephrineDose.error;

  const norepinephrineDose = parseOptionalNumber(form.cardiovascular.norepinephrineDose, {
    min: 0,
    max: 5,
    label: "Dose de noradrenalina",
  });
  if (norepinephrineDose.error)
    errors["cardiovascular.norepinephrineDose"] = norepinephrineDose.error;

  const glasgow = parseOptionalNumber(form.neurologic.glasgow, {
    min: 3,
    max: 15,
    label: "Glasgow",
    integer: true,
  });
  if (glasgow.error) errors["neurologic.glasgow"] = glasgow.error;

  const creatinine = parseOptionalNumber(form.renal.creatinine, {
    min: 0,
    max: 20,
    label: "Creatinina",
  });
  if (creatinine.error) errors["renal.creatinine"] = creatinine.error;

  const urineOutput = parseOptionalNumber(form.renal.urineOutput, {
    min: 0,
    max: 10000,
    label: "Diurese",
  });
  if (urineOutput.error) errors["renal.urineOutput"] = urineOutput.error;

  const hasSelectedVasoactive =
    form.cardiovascular.dopamineInUse ||
    form.cardiovascular.dobutamineInUse ||
    form.cardiovascular.epinephrineInUse ||
    form.cardiovascular.norepinephrineInUse;
  const hasCardiovascularEntry =
    form.cardiovascular.map.trim() !== "" ||
    form.cardiovascular.dopamineDose.trim() !== "" ||
    form.cardiovascular.epinephrineDose.trim() !== "" ||
    form.cardiovascular.norepinephrineDose.trim() !== "" ||
    hasSelectedVasoactive;

  if (form.cardiovascular.vasoactiveStatus === "" && hasCardiovascularEntry) {
    errors["cardiovascular.vasoactiveStatus"] =
      "Confirme se há vasoativo ou inotrópico do SOFA em uso.";
  } else if (form.cardiovascular.vasoactiveStatus === "present" && !hasSelectedVasoactive) {
    errors["cardiovascular.vasoactiveStatus"] = "Selecione pelo menos um agente em uso.";
  }

  if (
    form.cardiovascular.vasoactiveStatus === "present" &&
    form.cardiovascular.dopamineInUse &&
    dopamineDose.value != null &&
    dopamineDose.value <= 0
  ) {
    errors["cardiovascular.dopamineDose"] =
      "Dose de dopamina: informe dose > 0 mcg/kg/min quando em uso.";
  }

  if (
    form.cardiovascular.vasoactiveStatus === "present" &&
    form.cardiovascular.epinephrineInUse &&
    epinephrineDose.value != null &&
    epinephrineDose.value <= 0
  ) {
    errors["cardiovascular.epinephrineDose"] =
      "Dose de adrenalina: informe dose > 0 mcg/kg/min quando em uso.";
  }

  if (
    form.cardiovascular.vasoactiveStatus === "present" &&
    form.cardiovascular.norepinephrineInUse &&
    norepinephrineDose.value != null &&
    norepinephrineDose.value <= 0
  ) {
    errors["cardiovascular.norepinephrineDose"] =
      "Dose de noradrenalina: informe dose > 0 mcg/kg/min quando em uso.";
  }

  return {
    input: {
      mode: "sofa",
      respiratory: {
        pao2: pao2.value,
        fio2: fio2.value,
        respiratorySupport:
          form.respiratory.respiratorySupport === ""
            ? undefined
            : form.respiratory.respiratorySupport === "yes",
      },
      coagulation: {
        platelets: platelets.value,
      },
      hepatic: {
        bilirubin: bilirubin.value,
      },
      cardiovascular: {
        map: map.value,
        vasoactiveStatus:
          form.cardiovascular.vasoactiveStatus === ""
            ? undefined
            : form.cardiovascular.vasoactiveStatus,
        dopamine: {
          inUse: form.cardiovascular.dopamineInUse,
          dose: dopamineDose.value,
        },
        dobutamine: {
          inUse: form.cardiovascular.dobutamineInUse,
        },
        epinephrine: {
          inUse: form.cardiovascular.epinephrineInUse,
          dose: epinephrineDose.value,
        },
        norepinephrine: {
          inUse: form.cardiovascular.norepinephrineInUse,
          dose: norepinephrineDose.value,
        },
      },
      neurologic: {
        glasgow: glasgow.value,
      },
      renal: {
        creatinine: creatinine.value,
        urineOutput: urineOutput.value,
      },
    },
    errors,
  };
}

export function buildQSofaInput(form: RawQSofaFormState): {
  input: QSofaInput | null;
  errors: FieldErrors;
} {
  const { alteredMentalStatus, respiratoryRateGte22, systolicBloodPressureLte100 } = form;
  if (
    alteredMentalStatus === null ||
    respiratoryRateGte22 === null ||
    systolicBloodPressureLte100 === null
  ) {
    return {
      input: null,
      errors: { qsofa: "Responda Sim ou Não para os três critérios do qSOFA." },
    };
  }

  return {
    input: {
      mode: "qsofa",
      alteredMentalStatus,
      respiratoryRateGte22,
      systolicBloodPressureLte100,
      glasgow: undefined,
      respiratoryRate: undefined,
      systolicBloodPressure: undefined,
    },
    errors: {},
  };
}
