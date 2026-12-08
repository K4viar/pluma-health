// Keep the shipped portable profile conservative. Larger contexts and multiple
// slots consume real KV memory; a host-specific opt-in must be benchmarked.
export function inklingProfile(env: Readonly<Record<string, string | undefined>>) {
  const integer = (name: string, fallback: number, min: number, max: number) => {
    const value = env[name];
    if (value === undefined || value === "") return fallback;
    if (
      !/^\d+$/u.test(value) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) < min ||
      Number(value) > max
    )
      throw new Error(`Invalid ${name}: expected an integer in ${min}..${max}.`);
    return Number(value);
  };
  const parallel = integer("PEP_LOCAL_INKLING_PARALLEL", 1, 1, 4);
  const maxContext = integer("PEP_LOCAL_INKLING_CONTEXT", 4096, 4096, 73728);
  // Refuse an untested giant aggregate KV allocation even with explicit opt-in.
  if (parallel * maxContext > 73728)
    throw new Error("Inkling parallel × context exceeds the local profile KV budget.");
  return { parallel, maxContext, maxQueue: 16, queueTimeout: 90 };
}
