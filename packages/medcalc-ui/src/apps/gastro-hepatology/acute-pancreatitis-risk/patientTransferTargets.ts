import { fields as bisap } from "@pluma/medcalc-presentation/forms/bisap-mortalidade-de-pancreatite";
import { ransonFields as ranson } from "@pluma/medcalc-presentation/forms/ranson-pancreatite";

export const patientTransferTargets = {
  "bisap-mortalidade-de-pancreatite": bisap.filter((field) => field.name === "ageYears"),
  "ranson-pancreatite": ranson.filter((field) => field.name === "ageYears"),
};
