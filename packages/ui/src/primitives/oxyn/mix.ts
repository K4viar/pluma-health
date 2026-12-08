// Adapted from lokidotdev/oxyn-frontend (MIT)

/** Glide key for how much of animation `A` is on screen: 1 while it is the active one, 0 when it is gone. */
export type MixKey<A extends string> = `mix_${A}`;

/** `defaults` with every prop that was actually passed laid over it; an `undefined` prop keeps the default. */
export function withDefaults<T extends object>(
  defaults: T,
  props: { [P in keyof T]?: T[P] | undefined },
): T {
  const out = { ...defaults };
  for (const key in props) {
    const value = props[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}
