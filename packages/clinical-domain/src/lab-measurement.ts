import {
  type LabObservationValue,
  labUnitCompatible,
  normalizeLabAnalyte,
  normalizeLabUnit,
  parseLabValue,
  LabMeasuredAt,
} from "@pluma/contracts/clinical/lab-measurement";
import { Schema } from "effect";
import { AppError } from "@pluma/shared/errors";
import { clinicDate } from "./clinic-calendar";

type Measurement = {
  analyte: string;
  value: LabObservationValue;
  unit: string | null;
  measuredAt: string;
};

export function validateLabMeasurement(
  input: Measurement,
  { now, dateOfBirth }: { now: Date; dateOfBirth?: string },
): Measurement {
  const analyte = normalizeLabAnalyte(input.analyte);
  const unit = normalizeLabUnit(input.unit);
  const { value, measuredAt } = input;
  if (!analyte || analyte.length > 160)
    throw new AppError("Informe o nome do analito (até 160 caracteres).");
  if (unit && unit.length > 80) throw new AppError("Confira a unidade informada.");
  if (
    typeof value !== "number" &&
    value.kind === "qualitative" &&
    !parseLabValue(value.text, "qualitative")
  )
    throw new AppError("Informe o valor como numérico ou como limite, conforme o laudo.");
  if (!labUnitCompatible(analyte, value, unit))
    throw new AppError("Confira a unidade do resultado para esse analito.");
  if (!Schema.is(LabMeasuredAt)(measuredAt)) throw new AppError("Data da coleta inválida.");
  const day = measuredAt.length === 10 ? measuredAt : clinicDate(measuredAt);
  if (
    (dateOfBirth && day < dateOfBirth) ||
    (measuredAt.length === 10
      ? day > clinicDate(now.toISOString())
      : Date.parse(measuredAt) > now.getTime())
  )
    throw new AppError("A coleta não pode ser futura nem anterior ao nascimento.");
  return { analyte, unit, measuredAt, value };
}
