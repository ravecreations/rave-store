import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { readCart, resolveCart, writeCart, CART_QTY_MAX } from "../../features/cart/cart";
import { cartKey } from "../../features/cart/key";
import { getProductByPublicId } from "../../features/products/db";
import { resolveBuyNowSelection } from "../../features/products/variants";
import { parsePublicId } from "../../features/ids/publicId.ts";
import { getStoreSettings } from "../../features/settings/db";
import { readCheckoutForm } from "../../features/http/requestBody";

export const prerender = false;

// POST /api/cart — add / update / remove a line, then back to the cart.
// Lines are keyed by product[:variant][#extras] public-ID tuples. `add` resolves
// the chosen variant + extras (validated against D1); `update`/`remove` act on
// the line key. Numeric row IDs are never accepted.
export const POST: APIRoute = async ({ request, cookies, url, redirect }) => {
  const form = await readCheckoutForm(request).catch(() => undefined);
  if (form === undefined) return new Response("Invalid cart form.", { status: 400 });
  if (form === null) return new Response("Cart body is too large.", { status: 413 });
  const action = String(form.get("_action"));
  const cart = readCart(cookies);
  const partial = request.headers.get("x-partial") === "1";
  // Cart switched off in Settings → browse-only; refuse all cart mutations.
  if (!(await getStoreSettings(env.DB)).cartEnabled) {
    return partial ? new Response(null, { status: 204 }) : redirect("/", 303);
  }
  const done = () => (partial ? new Response(null, { status: 204 }) : redirect("/cart", 303));
  const secure = url.protocol === "https:";
  const save = async () => {
    if (writeCart(cookies, cart, secure)) return done();
    // Unavailable lines are invisible in the cart. Reclaim their space before
    // asking the shopper to remove items they can actually see.
    const { lines } = await resolveCart(env.DB, cart);
    const available = Object.fromEntries(lines.map(({ key, qty }) => [key, qty]));
    if (writeCart(cookies, available, secure)) return done();
    return redirect(
      `/cart?error=${encodeURIComponent("Your cart is full. Remove an item before adding more.")}`,
      303,
    );
  };

  // ── update / remove: operate on the exact line key ──────────────────────────
  if (action === "update" || action === "remove") {
    const key = String(form.get("key") ?? "");
    if (Object.hasOwn(cart, key)) {
      if (action === "remove") {
        delete cart[key];
      } else {
        const rawQty = form.get("qty");
        const qty = typeof rawQty === "string" && rawQty.trim() ? Number(rawQty) : NaN;
        if (!Number.isSafeInteger(qty) || qty < 0) {
          return new Response("Enter a non-negative whole number for quantity.", { status: 400 });
        }
        if (qty === 0) delete cart[key];
        else cart[key] = Math.min(qty, CART_QTY_MAX);
      }
    }
    return save();
  }

  // ── add: product + (required) variant + (optional) extras ───────────────────
  const productPublicId = parsePublicId(form.get("product_id"), "product");
  const product = productPublicId ? await getProductByPublicId(env.DB, productPublicId) : null;
  if (!product || !product.active || !product.public_id) return done();

  const selection = await resolveBuyNowSelection(
    env.DB,
    product,
    form.get("variant_id"),
    form.getAll("extra"),
  );
  if ("error" in selection) {
    return redirect(`/products/${product.slug}?error=${encodeURIComponent(selection.error)}`, 303);
  }
  const { variant, extras } = selection;
  if ((variant?.stock ?? product.stock) <= 0) {
    return redirect(`/products/${product.slug}?error=Sold+out`, 303);
  }

  const key = cartKey(
    product.public_id,
    variant?.public_id,
    extras.flatMap((e) => (e.public_id ? [e.public_id] : [])),
  );
  cart[key] = Math.min((cart[key] ?? 0) + 1, CART_QTY_MAX);

  return save();
};
