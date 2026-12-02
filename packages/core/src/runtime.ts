// Typed access to globals present in every target runtime (browsers, Workers, Node ≥ 18),
// so core needs neither DOM nor Node typings.
const g = globalThis as unknown as {
  structuredClone<T>(value: T): T;
  crypto: { getRandomValues<T extends ArrayBufferView>(array: T): T };
};

export const clone = <T>(value: T): T => g.structuredClone(value);
export const randomBytes = (n: number): Uint8Array => g.crypto.getRandomValues(new Uint8Array(n));
