import { createHmac } from "node:crypto";
import { env } from "../../../config/env.js";
import { fromMinor, toMinor } from "../../../shared/money.js";
import { safeEqual } from "../../../shared/secure.js";
import type { PaidAmount, PaymentGateway } from "./types.js";

/**
 * Razorpay (India / INR): Orders API + Standard Checkout (the Razorpay pop-up: UPI, cards, net-banking, wallets).
 *
 * Flow: the API creates a Razorpay order (amount in paise, auto-capture) → the browser opens the Razorpay pop-up with
 * that order id → on success the browser posts {order id, payment id, signature} to /checkout/razorpay/verify, where we
 * check the signature AND re-read the payment from Razorpay before marking the order paid → the signed webhook
 * (payment.captured) does the same independently, so a closed browser tab never loses a paid order.
 */
const BASE = "https://api.razorpay.com/v1";

export type RazorpayPayment = {
  id: string;
  entity?: string;
  amount: number;
  currency: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
  order_id?: string | null;
  method?: string;
  email?: string;
  contact?: string;
  error_description?: string | null;
  [k: string]: unknown;
};

const auth = () => "Basic " + Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) throw new Error("Razorpay not configured");
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: auth(), "Content-Type": "application/json", Accept: "application/json" },
    body: body == null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const desc = (json as { error?: { description?: string; code?: string } } | null)?.error;
    throw new Error(`Razorpay ${method} ${path} failed (${res.status}): ${desc?.code ?? ""} ${desc?.description ?? text.slice(0, 200)}`.trim());
  }
  return json as T;
}

/** HMAC-SHA256 hex, as Razorpay computes it for both the checkout signature and webhooks. */
const hmac = (secret: string, payload: string) => createHmac("sha256", secret).update(payload).digest("hex");

/**
 * Signature the Razorpay pop-up hands the browser on success: HMAC(order_id|payment_id, key secret).
 * An empty secret NEVER verifies; comparison is constant-time.
 */
export function verifyRazorpayCheckoutSignature(razorpayOrderId: string, razorpayPaymentId: string, signature: string | undefined, secret: string = env.RAZORPAY_KEY_SECRET): boolean {
  if (!secret || !signature || !razorpayOrderId || !razorpayPaymentId) return false;
  return safeEqual(signature.toLowerCase(), hmac(secret, `${razorpayOrderId}|${razorpayPaymentId}`));
}

/** Webhook: HMAC(raw request body, webhook secret) in the `x-razorpay-signature` header. */
export function verifyRazorpayWebhookSignature(rawBody: string | Buffer, signature: string | undefined, secret: string = env.RAZORPAY_WEBHOOK_SECRET): boolean {
  if (!secret || !signature) return false;
  return safeEqual(signature.toLowerCase(), hmac(secret, typeof rawBody === "string" ? rawBody : rawBody.toString("utf8")));
}

/** Amount + currency a Razorpay payment object reports, in major units. Null when unreadable → treated as a mismatch upstream. */
export function razorpayPaidAmount(p: { amount?: unknown; currency?: unknown } | null | undefined): PaidAmount | null {
  if (!p) return null;
  const amount = typeof p.amount === "number" ? p.amount : Number(p.amount);
  const currency = String(p.currency ?? "").toUpperCase();
  if (!Number.isFinite(amount) || !currency) return null;
  return { amount: fromMinor(amount, currency), currency };
}

export const razorpayApi = {
  payment: (id: string) => call<RazorpayPayment>("GET", `/payments/${encodeURIComponent(id)}`),
  orderPayments: (orderId: string) => call<{ items: RazorpayPayment[] }>("GET", `/orders/${encodeURIComponent(orderId)}/payments`),
  /** Only needed if the account is not set to auto-capture (we ask for it per order, but the dashboard setting can override). */
  capture: (id: string, amountMinor: number, currency: string) => call<RazorpayPayment>("POST", `/payments/${encodeURIComponent(id)}/capture`, { amount: amountMinor, currency }),
};

/** A payment that counts as money received. `authorized` is captured first (fetchStatus / verify do this). */
export const isSettled = (p: RazorpayPayment) => p.status === "captured";

export const razorpayGateway: PaymentGateway = {
  name: "razorpay",
  async createPayment(input) {
    const order = await call<{ id: string; amount: number; currency: string }>("POST", "/orders", {
      amount: toMinor(input.amount, input.currency),
      currency: input.currency.toUpperCase(),
      receipt: input.orderNumber,
      payment_capture: 1,
      notes: { orderId: input.orderId, orderNumber: input.orderNumber },
    });
    // No redirect: the web app opens the Razorpay pop-up with this order id (see CheckoutCreateResponse.razorpay).
    return { gatewayOrderId: order.id, redirectUrl: null, clientSecret: null };
  },
  async fetchStatus(razorpayOrderId) {
    const { items } = await razorpayApi.orderPayments(razorpayOrderId);
    const captured = items.find((p) => p.status === "captured");
    if (captured) return { status: "paid", gatewayPaymentId: captured.id, method: captured.method, paid: razorpayPaidAmount(captured) ?? undefined };
    const authorized = items.find((p) => p.status === "authorized");
    if (authorized) {
      // Auto-capture did not run (dashboard setting): capture the authorised amount ourselves, then it is paid.
      const done = await razorpayApi.capture(authorized.id, authorized.amount, authorized.currency).catch(() => null);
      if (done && done.status === "captured") return { status: "paid", gatewayPaymentId: done.id, method: done.method, paid: razorpayPaidAmount(done) ?? undefined };
    }
    // Failed attempts are not final: the shopper can retry inside the same Razorpay order until it expires.
    return { status: "pending" };
  },
};
