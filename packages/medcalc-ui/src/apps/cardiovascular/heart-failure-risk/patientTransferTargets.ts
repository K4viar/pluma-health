import { fields as maggic } from "@pluma/medcalc-presentation/forms/maggic-insuficiencia-cardiaca";
import { gwtgHfFields as gwtgHf } from "@pluma/medcalc-presentation/forms/risco-de-mortalidade-na-ic-gwtg";

export const patientTransferTargets = {
  "maggic-insuficiencia-cardiaca": maggic.filter((field) => field.name === "ageYears"),
  "risco-de-mortalidade-na-ic-gwtg": gwtgHf.filter((field) => field.name === "ageYears"),
};
