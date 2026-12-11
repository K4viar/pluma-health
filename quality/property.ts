export function propertyBudget(defaultRuns: number, milliseconds = 500) {
  const runs = process.env.PLUMA_PBT_RUNS;
  const numRuns = Number(runs ?? defaultRuns);
  const seed = process.env.PLUMA_PBT_SEED;
  if (!Number.isSafeInteger(numRuns) || numRuns < 1)
    throw new Error("PLUMA_PBT_RUNS must be a positive integer");
  if (seed !== undefined && (!seed.trim() || !Number.isSafeInteger(Number(seed))))
    throw new Error("PLUMA_PBT_SEED must be an integer");
  return {
    numRuns,
    ...(runs === undefined ? { interruptAfterTimeLimit: milliseconds } : {}),
    ...(seed === undefined ? {} : { seed: Number(seed) }),
  };
}
