import { describe, it, expect } from "vitest";
import type { AstroCookies } from "astro";
import {
  cartCount,
  cartExceedsStock,
  clearPurchasedCart,
  markCartCheckout,
  readCart,
  writeCart,
} from "./cart";

const P = "prod_k7m2qx8vn6";
const V = "var_n9fx2km7qc";

function cookieJar() {
  const values = new Map<string, string>();
  const cookies = {
    get: (name: string) => ({ value: values.get(name) }),
    has: (name: string) => values.has(name),
    set: (name: string, value: string) => values.set(name, value),
    delete: (name: string) => values.delete(name),
  } as unknown as AstroCookies;
  return { cookies, values };
}

it("preserves existing cookies when a cart exceeds the encoded size budget", () => {
  const { cookies, values } = cookieJar();
  expect(writeCart(cookies, { [P]: 1 }, true)).toBe(true);
  const before = new Map(values);
  const oversized = Object.fromEntries(
    Array.from({ length: 150 }, (_, i) => [`prod_${i.toString(16).padStart(10, "0")}`, 1]),
  );
  expect(writeCart(cookies, oversized, true)).toBe(false);
  expect(values).toEqual(before);
});

it("clears the matching cart once and preserves carts when old receipts are opened", async () => {
  const { cookies, values } = cookieJar();
  writeCart(cookies, { [P]: 1 }, true);
  await markCartCheckout(cookies, "ord_0000000001", true);
  await clearPurchasedCart(cookies, "ord_0000000000");
  expect(values.get("cart_n")).toBe("1");
  await clearPurchasedCart(cookies, "ord_0000000001");
  expect(values.size).toBe(0);
  writeCart(cookies, { [P]: 2 }, true);
  await clearPurchasedCart(cookies, "ord_0000000001");
  expect(values.get("cart_n")).toBe("2");
});

it("preserves a cart edited while its checkout response was in flight", async () => {
  const { cookies, values } = cookieJar();
  writeCart(cookies, { [P]: 1 }, true);
  await markCartCheckout(cookies, "ord_0000000001", true);
  const marker = values.get("cart_checkout")!;
  writeCart(cookies, { [P]: 2 }, true);
  expect(values.has("cart_checkout")).toBe(false);
  values.set("cart_checkout", marker);
  await clearPurchasedCart(cookies, "ord_0000000001");
  expect(values.get("cart_n")).toBe("2");
  expect(values.has("cart_checkout")).toBe(false);
});

/** Minimal AstroCookies stand-in serving one raw `cart` cookie value. */
const cookiesWith = (value: unknown): AstroCookies =>
  ({
    get: (name: string) => (name === "cart" ? { json: () => value } : undefined),
  }) as unknown as AstroCookies;

describe("cartCount", () => {
  it("sums line quantities", () => {
    expect(cartCount({ [P]: 2, [`${P}:${V}`]: 3 })).toBe(5);
  });

  it("is 0 for an empty cart", () => {
    expect(cartCount({})).toBe(0);
  });
});

it("checks combined quantity across cart lines sharing inventory", () => {
  const line = { product: { id: 1 }, variant: null, qty: 2, availableStock: 3 };
  expect(cartExceedsStock([line, { ...line, qty: 1 }])).toBe(false);
  expect(cartExceedsStock([line, { ...line }])).toBe(true);
  expect(cartExceedsStock([line, { ...line, variant: { id: 1 } }])).toBe(false);
});

describe("readCart (cookie v2)", () => {
  it("reads a v2 cookie of public-ID keys", () => {
    expect(readCart(cookiesWith({ v: 2, items: { [P]: 2, [`${P}:${V}`]: 1 } }))).toEqual({
      [P]: 2,
      [`${P}:${V}`]: 1,
    });
  });

  it("expires a pre-cutover cookie (bare map, no version marker)", () => {
    expect(readCart(cookiesWith({ "5": 2, "5:12#3,7": 1 }))).toEqual({});
  });

  it("expires any other cookie version", () => {
    expect(readCart(cookiesWith({ v: 1, items: { [P]: 2 } }))).toEqual({});
    expect(readCart(cookiesWith({ v: 3, items: { [P]: 2 } }))).toEqual({});
  });

  it("drops numeric legacy keys even inside a v2 envelope", () => {
    expect(readCart(cookiesWith({ v: 2, items: { "5": 2, [P]: 1 } }))).toEqual({ [P]: 1 });
  });

  it("drops malformed quantities and clamps oversized ones", () => {
    expect(readCart(cookiesWith({ v: 2, items: { [P]: "x", [`${P}:${V}`]: 500 } }))).toEqual({
      [`${P}:${V}`]: 99,
    });
  });

  it("is empty for a missing or non-object cookie", () => {
    expect(readCart(cookiesWith(undefined))).toEqual({});
    expect(readCart(cookiesWith("nope"))).toEqual({});
  });
});
