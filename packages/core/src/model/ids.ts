import { randomBytes } from "../runtime";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Short random id with a type prefix, e.g. newId("lyr") → "lyr_a8Fk2Lq9xZ". */
export function newId(prefix: string, size = 10): string {
  let id = "";
  for (const b of randomBytes(size)) id += ALPHABET[b % ALPHABET.length];
  return `${prefix}_${id}`;
}
