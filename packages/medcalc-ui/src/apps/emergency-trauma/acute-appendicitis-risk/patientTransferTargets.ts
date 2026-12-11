import { fields as alvarado } from "@pluma/medcalc-presentation/forms/alvarado-apendicite";
import { fields as air } from "@pluma/medcalc-presentation/forms/appendicitis-risk";

export const patientTransferTargets = {
  "alvarado-apendicite": alvarado.filter((field) => field.name === "wbc"),
  "appendicitis-risk": air.filter((field) => field.name === "wbc"),
};
