import { describe, expect, it, vi } from "vitest";
import { WebhookLookupError } from "./provider";
import { verifyPaymentWebhook } from "./verifyWebhook";

describe("verifyPaymentWebhook", () => {
  const headers = new Headers();

  it("reports provider initialization failures as service failures", async () => {
    const loadProvider = vi.fn().mockRejectedValue(new Error("vault read failed"));
    const result = await verifyPaymentWebhook(loadProvider, "event", headers);
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(503);
  });

  it.each([
    [new WebhookLookupError("payment lookup unavailable"), 503],
    [new Error("invalid event"), 400],
  ])("distinguishes verification failures from lookup outages", async (error, status) => {
    const verifyWebhook = vi.fn().mockRejectedValue(error);
    const result = await verifyPaymentWebhook(async () => ({ verifyWebhook }), "event", headers);
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(status);
  });

  it("passes the verified event through for settlement", async () => {
    const event = { type: "payment.paid" };
    const verifyWebhook = vi.fn().mockResolvedValue(event);
    await expect(
      verifyPaymentWebhook(async () => ({ verifyWebhook }), "event", headers),
    ).resolves.toBe(event);
    expect(verifyWebhook).toHaveBeenCalledWith("event", headers);
  });
});
