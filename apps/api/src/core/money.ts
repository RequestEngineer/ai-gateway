const SCALE = 1_000_000_000n;

/** Integer USD nanos. Floats are never used in wallet calculations. */
export function usd(value: string): bigint {
  if (typeof value !== "string" || !/^\d+(?:\.\d{1,9})?$/.test(value))
    throw new RangeError("Invalid USD amount");
  const [whole, fraction = ""] = value.split(".");
  const result = BigInt(whole!) * SCALE + BigInt(fraction.padEnd(9, "0"));
  if (result > 10n ** 29n) throw new RangeError("Amount is too large");
  return result;
}

export function decimalUsd(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  return `${negative ? "-" : ""}${absolute / SCALE}.${(absolute % SCALE).toString().padStart(9, "0")}`;
}

export function ceilDivide(value: bigint, divisor: bigint): bigint {
  if (value < 0n || divisor <= 0n)
    throw new RangeError("Invalid positive division");
  return (value + divisor - 1n) / divisor;
}

export function withMarkup(cost: bigint, markupBps: number): bigint {
  if (
    cost < 0n ||
    !Number.isSafeInteger(markupBps) ||
    markupBps < 0 ||
    markupBps > 1_000_000
  )
    throw new RangeError("Invalid markup");
  return ceilDivide(cost * BigInt(10_000 + markupBps), 10_000n);
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
}
export interface TokenRates {
  input: bigint;
  output: bigint;
  cachedInput: bigint;
  cacheWrite: bigint;
}

export function tokenCost(usage: TokenUsage, rates: TokenRates): bigint {
  for (const value of [
    usage.inputTokens,
    usage.cachedInputTokens,
    usage.cacheWriteTokens,
    usage.outputTokens,
  ]) {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError("Invalid token count");
  }
  const ordinary =
    usage.inputTokens - usage.cachedInputTokens - usage.cacheWriteTokens;
  if (ordinary < 0 || Object.values(rates).some((rate) => rate < 0n))
    throw new RangeError("Invalid usage or rate");
  return ceilDivide(
    BigInt(ordinary) * rates.input +
      BigInt(usage.cachedInputTokens) * rates.cachedInput +
      BigInt(usage.cacheWriteTokens) * rates.cacheWrite +
      BigInt(usage.outputTokens) * rates.output,
    1_000_000n,
  );
}
