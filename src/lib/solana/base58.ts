/**
 * Minimal base58 (Bitcoin/Solana alphabet) codec.
 * Kept dependency-free so address validation works in edge, browser and test runtimes.
 */
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const INDEX = new Map<string, number>();
for (let i = 0; i < ALPHABET.length; i++) INDEX.set(ALPHABET[i]!, i);

export class Base58Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Base58Error";
  }
}

export function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const size = Math.ceil(((bytes.length - zeros) * 138) / 100) + 1;
  const b58 = new Uint8Array(size);
  let length = 0;
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i]!;
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 256 * b58[k]!;
      b58[k] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }
  let out = "";
  for (let i = 0; i < zeros; i++) out += "1";
  for (let i = size - length; i < size; i++) out += ALPHABET[b58[i]!];
  return out;
}

export function base58Decode(value: string): Uint8Array {
  if (value.length === 0) return new Uint8Array(0);
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  const size = Math.ceil(((value.length - zeros) * 733) / 1000) + 1;
  const bytes = new Uint8Array(size);
  let length = 0;
  for (let i = zeros; i < value.length; i++) {
    const ch = value[i]!;
    const digit = INDEX.get(ch);
    if (digit === undefined) {
      throw new Base58Error(`Invalid base58 character "${ch}" at position ${i}`);
    }
    let carry = digit;
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k--, j++) {
      carry += 58 * bytes[k]!;
      bytes[k] = carry % 256;
      carry = Math.floor(carry / 256);
    }
    length = j;
  }
  const out = new Uint8Array(zeros + length);
  out.set(bytes.subarray(size - length), zeros);
  return out;
}
