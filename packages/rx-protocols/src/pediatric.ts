import { PediatricCheckInput, type PediatricCheckResult } from "@pluma/contracts/rx/protocol";
import { Schema } from "effect";

const decode = Schema.decodeUnknownOption(PediatricCheckInput);
const positive = (value: number) => Number.isFinite(value) && value > 0;
const blocked = (message: string): PediatricCheckResult => ({ kind: "blocked", message });
const minimumDisplayable = 0.0001;
const maximumTolerance = 1e-8;

export function pediatricCheck(input: unknown): PediatricCheckResult {
  const decoded = decode(input);
  if (decoded._tag === "None")
    return blocked("Informe os valores e a fonte exigidos para conferir o cálculo.");
  const check = decoded.value;
  const source = URL.parse(check.sourceUrl);
  if (
    source?.protocol !== "https:" ||
    !source.hostname.includes(".") ||
    source.username ||
    source.password ||
    ![check.indication, check.sourceDocument, check.sourceLocation].every((value) => value.trim())
  )
    return blocked(
      "Informe indicação, documento com versão/data, seção ou página e URL HTTPS da fonte.",
    );
  if (check.ageMonths < check.minimumAgeMonths)
    return blocked("Idade informada inferior ao limite digitado. Resultado bloqueado.");

  if (check.kind === "volume") {
    const ml = check.weightKg * check.mlKg;
    if (!Number.isFinite(ml) || ml > check.maximumMl + maximumTolerance)
      return blocked(
        "Volume superior ao limite informado ou cálculo inválido. Resultado bloqueado.",
      );
    if (ml < minimumDisplayable)
      return blocked("Volume pequeno demais para a precisão de exibição. Resultado bloqueado.");
    return { kind: "volume", ml };
  }

  if (!check.medicine.trim()) return blocked("Identifique o medicamento e sua apresentação.");
  const mgPerDose =
    check.rule === "per_day"
      ? (check.weightKg * check.mgKg) / check.administrationsPerDay
      : check.weightKg * check.mgKg;
  const mgPerDay = mgPerDose * check.administrationsPerDay;
  if (!positive(mgPerDose) || !Number.isFinite(mgPerDay))
    return blocked("Resultado numérico inválido.");
  if (
    mgPerDose > check.maximumMgPerDose + maximumTolerance ||
    mgPerDay > check.maximumMgPerDay + maximumTolerance
  )
    return blocked(
      "A dose excede um limite informado. Resultado bloqueado sem redução automática.",
    );
  const concentrationMgMl = check.strengthMg / check.strengthMl;
  const mlPerDose = mgPerDose / concentrationMgMl;
  if (!positive(concentrationMgMl) || !Number.isFinite(mlPerDose))
    return blocked("Concentração ou volume inválido.");
  const dropsPerDose = check.dropsPerMl === undefined ? undefined : mlPerDose * check.dropsPerMl;
  if (dropsPerDose !== undefined && !Number.isFinite(dropsPerDose))
    return blocked("Conversão em gotas inválida.");
  if (
    [mgPerDose, mgPerDay, mlPerDose, concentrationMgMl, dropsPerDose ?? 1].some(
      (value) => value < minimumDisplayable,
    )
  )
    return blocked("Resultado pequeno demais para a precisão de exibição. Cálculo bloqueado.");
  return {
    kind: "medication",
    mgPerDose,
    mgPerDay,
    mlPerDose,
    concentrationMgMl,
    ...(dropsPerDose === undefined ? {} : { dropsPerDose }),
  };
}
