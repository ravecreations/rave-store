import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { getPaymentProvider, defaultMethod } from "../../features/payments";
import { getStoreSettings } from "../../features/settings/db";
import { recordPaidWebhookOrder } from "../../features/orders/recordWebhook";
import { MAX_WEBHOOK_BYTES } from "../../features/payments/provider";
import { verifyPaymentWebhook } from "../../features/payments/verifyWebhook";
import { readBoundedText } from "../../features/http/requestBody";

export const prerender = false;

// Default-provider payment webhook (the store's primary rail — e.g. Stripe's
// dashboard points here). Additional rails running alongside it post to their own
// path, /api/webhook/<method>, since one endpoint can only verify one signature.
// Provider-agnostic: the provider verifies + normalizes; the helper persists + emails.
export const POST: APIRoute = async ({ request }) => {
  const payload = await readBoundedText(request, MAX_WEBHOOK_BYTES).catch(() => undefined);
  if (payload === undefined) return new Response("Invalid request body", { status: 400 });
  if (payload === null) return new Response("Webhook body is too large", { status: 413 });
  const origin = new URL(request.url).origin;
  const settings = await getStoreSettings(env.DB);
  const method = defaultMethod(settings);

  const result = await verifyPaymentWebhook(
    () => getPaymentProvider(method),
    payload,
    request.headers,
  );
  if (result instanceof Response) return result;

  await recordPaidWebhookOrder(result, origin, method, settings);
  return new Response("ok", { status: 200 });
};
