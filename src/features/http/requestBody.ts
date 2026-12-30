async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** Read at most maxBytes from an untrusted body. Null means the limit was exceeded. */
export async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const body = await readBoundedBytes(request, maxBytes);
  return body === null ? null : new TextDecoder().decode(body);
}

export const MAX_CHECKOUT_BODY_BYTES = 64 * 1024;
export const MAX_AUTH_BODY_BYTES = 32 * 1024;

/** Preserve multipart bytes and reject oversized bodies before parsing. */
async function readBoundedForm(request: Request, maxBytes: number): Promise<FormData | null> {
  const body = await readBoundedBytes(request, maxBytes);
  return body === null ? null : new Response(body, { headers: request.headers }).formData();
}

export function readCheckoutForm(request: Request): Promise<FormData | null> {
  return readBoundedForm(request, MAX_CHECKOUT_BODY_BYTES);
}

export function readAuthForm(request: Request): Promise<FormData | null> {
  return readBoundedForm(request, MAX_AUTH_BODY_BYTES);
}
