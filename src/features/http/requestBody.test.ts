import { describe, expect, it, vi } from "vitest";
import {
  MAX_AUTH_BODY_BYTES,
  MAX_CHECKOUT_BODY_BYTES,
  readAuthForm,
  readBoundedText,
  readCheckoutForm,
} from "./requestBody";

function streamedRequest(body: ReadableStream<Uint8Array>): Request {
  // Node requires duplex for a request stream. Workers does not.
  const init = { method: "POST", body, duplex: "half" };
  return new Request("https://shop.example", init);
}

describe("readBoundedText", () => {
  it("counts UTF-8 bytes and decodes characters split across chunks", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([0xc3]));
        controller.enqueue(new Uint8Array([0xa9]));
        controller.close();
      },
    });
    const request = streamedRequest(stream);
    await expect(readBoundedText(request, 2)).resolves.toBe("é");
  });

  it("cancels an oversized stream with no declared length", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4));
      },
      cancel,
    });
    const request = streamedRequest(stream);
    await expect(readBoundedText(request, 3)).resolves.toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe("readCheckoutForm", () => {
  it("preserves multipart fields and file bytes", async () => {
    const form = new FormData();
    form.set("name", "José");
    form.set("file", new File([new Uint8Array([0, 255])], "example.bin"));
    const request = new Request("https://shop.example/checkout", { method: "POST", body: form });

    const parsed = await readCheckoutForm(request);
    expect(parsed?.get("name")).toBe("José");
    const file = parsed?.get("file") as File;
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([0, 255]));
  });

  it("rejects oversized forms before parsing", async () => {
    const body = new URLSearchParams({ name: "x".repeat(MAX_CHECKOUT_BODY_BYTES) });
    const request = new Request("https://shop.example/checkout", { method: "POST", body });
    await expect(readCheckoutForm(request)).resolves.toBeNull();
  });
});

describe("readAuthForm", () => {
  it("accepts a sign-in form and rejects one over the authentication limit", async () => {
    const url = "https://shop.example/account/login";
    const valid = new URLSearchParams({ email: "shopper@example.com" });
    const oversize = new URLSearchParams({ email: "x".repeat(MAX_AUTH_BODY_BYTES) });
    const form = await readAuthForm(new Request(url, { method: "POST", body: valid }));
    expect(form?.get("email")).toBe("shopper@example.com");
    await expect(
      readAuthForm(new Request(url, { method: "POST", body: oversize })),
    ).resolves.toBeNull();
  });
});
