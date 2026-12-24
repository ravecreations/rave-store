import { describe, expect, it } from "vitest";
import { parseRefundAmount } from "./amount";

describe("parseRefundAmount", () => {
  it.each([
    ["27", "JPY", 27],
    [" 2.19 ", "USD", 219],
    [".5", "USD", 50],
    ["2.019", "BHD", 2019],
    ["0", "BHD", 0],
    ["90071992547409.91", "USD", Number.MAX_SAFE_INTEGER],
  ])("converts %s %s to %i minor units", (input, currency, expected) => {
    expect(parseRefundAmount(input, currency)).toBe(expected);
  });

  it.each([
    ["1.1", "JPY"],
    ["2.019", "USD"],
    ["", "USD"],
    ["-1", "USD"],
    ["0x10", "USD"],
    ["90071992547409.92", "USD"],
  ])("rejects an invalid or imprecise amount %s in %s", (input, currency) => {
    expect(parseRefundAmount(input, currency)).toBeNull();
  });
});
