import type {
  Population,
  MeasurementType,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/types";

export const POPULATIONS: {
  id: Population;
  name: string;
  source: string;
  ages: string;
  status: "active" | "source-pending";
  statusLabel: string;
}[] = [
  {
    id: "standard",
    name: "Padrão",
    source: "WHO/CDC",
    ages: "0-20a",
    status: "active",
    statusLabel: "ativo",
  },
  {
    id: "down-syndrome",
    name: "S. Down",
    source: "CDC/Zemel",
    ages: "0-20a",
    status: "active",
    statusLabel: "ativo",
  },
  {
    id: "turner-syndrome",
    name: "S. Turner",
    source: "SBP, curvas brasileiras",
    ages: "2–20 anos (meninas)",
    status: "source-pending",
    statusLabel: "estatura, peso e IMC nas curvas brasileiras",
  },
  {
    id: "achondroplasia",
    name: "Acondroplasia",
    source: "SBP, curvas europeias",
    ages: "até 20 anos, conforme a medida",
    status: "source-pending",
    statusLabel: "curvas europeias por sexo e medida",
  },
  {
    id: "preterm",
    name: "Prematuro",
    source: "Fenton e INTERGROWTH-21st",
    ages: "conforme a referência",
    status: "source-pending",
    statusLabel: "curvas por idade pós-menstrual",
  },
  {
    id: "williams-beuren",
    name: "Williams",
    source: "SBP, curvas brasileiras",
    ages: "2–18 anos",
    status: "source-pending",
    statusLabel: "estatura e peso nas curvas brasileiras",
  },
];

export const CHART_TYPES: {
  id: MeasurementType;
  name: string;
  unit: string;
}[] = [
  { id: "bmi", name: "IMC", unit: "kg/m²" },
  { id: "height", name: "Estatura", unit: "cm" },
  { id: "weight", name: "Peso", unit: "kg" },
  { id: "headCircumference", name: "PC", unit: "cm" },
];
