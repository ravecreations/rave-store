import { WebhookLookupError, type PaymentProvider, type WebhookResult } from "./provider";

type WebhookProvider = Pick<PaymentProvider, "verifyWebhook">;

export async function verifyPaymentWebhook(
  loadProvider: () => Promise<WebhookProvider>,
  payload: string,
  headers: Headers,
): Promise<WebhookResult | Response> {
  let provider: WebhookProvider;
  try {
    provider = await loadProvider();
  } catch {
    return new Response("Payment provider temporarily unavailable", { status: 503 });
  }

  try {
    return await provider.verifyWebhook(payload, headers);
  } catch (error) {
    if (error instanceof WebhookLookupError) {
      return new Response("Payment provider temporarily unavailable", { status: 503 });
    }
    return new Response("Webhook verification failed", { status: 400 });
  }
}
