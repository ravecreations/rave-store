import { currencyDecimals } from "../../money";

/** Parse a merchant-entered major-unit amount without rounding off minor units. */
export function parseRefundAmount(
  value: FormDataEntryValue | null,
  currency: string,
): number | null {
  if (typeof value !== "string") return null;
  const amount = value.trim();
  if (!/^(?=.*\d)\d*(?:\.\d*)?$/.test(amount)) return null;
  const [whole, fraction = ""] = amount.split(".");
  const decimals = currencyDecimals(currency);
  if (fraction.length > decimals) return null;

  const minor = Number(whole + fraction.padEnd(decimals, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
}
