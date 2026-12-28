import type { D1Database } from "@cloudflare/workers-types";
import type {
  PaymentProvider,
  CreateCheckoutParams,
  CheckoutResult,
  WebhookResult,
} from "./provider";
import { OPENNODE_CHECKOUT_TTL_SECONDS, WebhookLookupError } from "./provider";
import { createPendingPayment, getPendingByHash, pendingToPaidOrder } from "./lightning/pending";
import { toMajorUnits } from "../../money";

/**
 * OpenNode — hosted Lightning checkout (custodial processor). Behaves like Stripe:
 * createCheckout returns a hosted page URL; the webhook reports settlement.
 * OpenNode does its own fiat→BTC conversion, so no rate lookup here.
 *
 * Its webhook can't echo a cart snapshot, so (unlike Stripe) we stash one in
 * pending_payments keyed by the charge id and read it back on settlement.
 * Webhooks are verified by HMAC: `hashed_order == HMAC-SHA256(api_key, id)`.
 */
const DEFAULT_BASE = "https://api.opennode.com";
const CHARGE_CREATE_TIMEOUT_MS = 10_000;
const CHARGE_LOOKUP_TIMEOUT_MS = 5_000;

async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function createOpenNodeProvider(
  db: D1Database,
  apiKey: string,
  baseUrl: string = DEFAULT_BASE,
): PaymentProvider {
  const base = baseUrl.replace(/\/+$/, "");

  return {
    async createCheckout(params: CreateCheckoutParams): Promise<CheckoutResult> {
      const currency = params.lineItems[0]?.currency ?? "usd";
      // Shipping is charged only when the in-app step already priced it against a
      // submitted address; the hosted OpenNode page cannot collect one.
      const shippingCents = params.selectedShipping?.amountCents ?? 0;
      const totalCents =
        params.lineItems.reduce((s, l) => s + l.amountCents * l.quantity, 0) + shippingCents;
      const origin = new URL(params.successUrl).origin;
      const publicId = params.metadata?.public_id ?? crypto.randomUUID();

      const res = await fetch(`${base}/v1/charges`, {
        method: "POST",
        headers: { Authorization: apiKey, "content-type": "application/json" },
        signal: AbortSignal.timeout(CHARGE_CREATE_TIMEOUT_MS),
        body: JSON.stringify({
          amount: toMajorUnits(totalCents, currency), // OpenNode wants the fiat main-unit amount (currency-scaled)
          currency: currency.toUpperCase(),
          description: `Order ${publicId.slice(0, 8)}`,
          order_id: publicId,
          // Per-provider route so OpenNode is verified as OpenNode even when it
          // ISN'T the store's default rail (the bare /api/webhook route verifies
          // as the DEFAULT provider — would reject an OpenNode callback if e.g.
          // Stripe is default). Matches the Lightning webhook pattern.
          callback_url: `${origin}/api/webhook/opennode`,
          success_url: params.successUrl,
          auto_settle: false,
          ttl: Math.floor(OPENNODE_CHECKOUT_TTL_SECONDS / 60),
        }),
      });
      if (!res.ok) throw new Error(`OpenNode charge failed: ${res.status}`);
      const j = (await res.json()) as {
        data?: { id?: string; hosted_checkout_url?: string };
      };
      const id = j.data?.id;
      const url = j.data?.hosted_checkout_url;
      if (!id || !url) throw new Error("OpenNode: malformed charge response");

      // Stash the cart snapshot — OpenNode's webhook won't return it.
      await createPendingPayment(db, {
        publicId,
        paymentHash: id, // charge id is the settlement key for OpenNode
        backend: "opennode",
        bolt11: null,
        amountSat: null,
        amountTotalCents: totalCents,
        currency,
        email: params.selectedShipping?.email ?? null,
        itemsJson: params.orderItemsJson ?? null,
        shippingCents,
        shippingLabel: params.selectedShipping?.label ?? null,
        shippingWeightGrams: params.selectedShipping?.weightGrams ?? null,
        deliveryMethod: params.selectedShipping?.deliveryMethod ?? null,
        shipAddressJson: params.selectedShipping
          ? JSON.stringify(params.selectedShipping.address)
          : null,
        reservationId: params.metadata?.reservation_id ?? null,
        expiresAt: null,
      });

      return { url };
    },

    async verifyWebhook(payload: string): Promise<WebhookResult> {
      // OpenNode posts application/x-www-form-urlencoded.
      const form = new URLSearchParams(payload);
      const id = form.get("id");
      const hashedOrder = form.get("hashed_order");
      if (!id || !hashedOrder) throw new Error("OpenNode: webhook missing id/hashed_order");

      const expected = await hmacSha256Hex(apiKey, id);
      if (hashedOrder.toLowerCase() !== expected) {
        throw new Error("OpenNode: bad webhook signature");
      }
      const pending = await getPendingByHash(db, id).catch((cause) => {
        throw new WebhookLookupError("OpenNode pending payment lookup unavailable", { cause });
      });
      if (pending?.backend !== "opennode") return { type: "opennode.unknown" };

      // The callback authenticates the charge ID only. Confirm the current
      // status directly before either settling payment or releasing stock.
      let status: string;
      try {
        const response = await fetch(`${base}/v2/charge/${encodeURIComponent(id)}`, {
          headers: { Authorization: apiKey },
          redirect: "error",
          signal: AbortSignal.timeout(CHARGE_LOOKUP_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`Charge lookup returned ${response.status}`);
        const { data } = await response.json<{ data?: { id?: string; status?: string } }>();
        if (data?.id !== id || typeof data.status !== "string") {
          throw new Error("Malformed charge lookup response");
        }
        status = data.status;
      } catch (cause) {
        throw new WebhookLookupError("OpenNode charge lookup unavailable", { cause });
      }

      if (status !== "paid") {
        return {
          type: `opennode.${status}`,
          releaseReservationId:
            status === "expired" ? (pending.reservation_id ?? undefined) : undefined,
        };
      }
      return {
        type: "opennode.paid",
        settlePendingPaymentId: id,
        order: pendingToPaidOrder(pending),
      };
    },
    // No refund: OpenNode refunds require a payout address — handle off-platform.
  };
}
