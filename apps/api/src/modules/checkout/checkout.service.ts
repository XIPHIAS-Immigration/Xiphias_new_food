import type { Request, Response } from "express";
import type { Address, CheckoutCreateResponse, CheckoutStatusResponse, RazorpayVerifyBody } from "@xsf/contracts";
import { prisma } from "../../shared/prisma.js";
import { badRequest, conflict, notFound, unavailable } from "../../shared/errors.js";
import { dec, toMinor } from "../../shared/money.js";
import { nextOrderNumber } from "../../shared/ids.js";
import { env, enquiryMode, mockPaymentsAllowed } from "../../config/env.js";
import { enqueue } from "../../shared/outbox.js";
import { format } from "../../shared/money.js";
import { clearCookie, COOKIES, readCookie, setCookie } from "../../shared/cookies.js";
import { currentCart, evaluateCoupon, pricedLines, toDto, unitPriceOf } from "../cart/cart.service.js";
import { cartRepo } from "../cart/cart.repo.js";
import { totals } from "../cart/pricing.js";
import { gatewayFor, paymentsService } from "../payments/payments.service.js";
import { razorpayApi, razorpayPaidAmount, verifyRazorpayCheckoutSignature } from "../payments/gateways/razorpay.js";
import { assertCheckoutOpen } from "../regions/regions.service.js";
import { grantOrderAccess, hasOrderGrant } from "../orders/order-access.js";
import { reserveStock } from "./inventory.repo.js";

/** May this request see / act on the order as its buyer? Signed-in owner, or the order-access cookie set at checkout. */
const isBuyer = (req: Request | undefined, res: Response | undefined, order: { id: string; customerId: string | null }) =>
  Boolean(req && ((res?.locals.customer && order.customerId === res.locals.customer.id) || hasOrderGrant(req, order.id)));

type OrderForMessage = { number: string; currency: string; grandTotal: unknown; shippingTotal: unknown; shippingAddress: unknown; lines: { productName: string; variantTitle: string; qty: number }[] };

/**
 * Pre-filled WhatsApp message for an order request (enquiry mode). Plain text, built from the saved order,
 * so the customer only has to press "send". Nothing secret goes in it: the customer already knows all of it.
 */
export function whatsappUrlFor(o: OrderForMessage): string {
  const a = (o.shippingAddress ?? {}) as Partial<Address>;
  const items = o.lines.map((l) => `${l.qty} x ${l.productName} (${l.variantTitle})`).join("\n");
  const total = format(Number(o.grandTotal), o.currency);
  const text = [
    `Hi Xiphias Superfoods, I'd like to order. Request ${o.number}:`,
    items,
    `Total ${total} including delivery, to be confirmed.`,
    `Deliver to: ${[a.firstName, a.lastName].filter(Boolean).join(" ")}, ${[a.city, a.postalCode, a.countryCode].filter(Boolean).join(" ")}.`,
    "Please confirm availability, price and delivery time. Thank you!",
  ].join("\n");
  return `https://wa.me/${env.WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`;
}

export const checkoutService = {
  async create(req: Request, res: Response, input: { notes?: string; marketingOptIn: boolean }): Promise<CheckoutCreateResponse> {
    const region = res.locals.region;
    const shopper = res.locals.customer;
    const cart = await currentCart(req, res);
    if (!cart || cart.lines.length === 0) throw badRequest("CART_EMPTY", "Your cart is empty");
    // Legal / logistics switch (CHECKOUT_CLOSED_*): refuse before asking for anything else.
    await assertCheckoutOpen(region, (cart.shippingAddress as Address | null)?.countryCode);
    // No real gateway keys and the mock gateway is not allowed here (production): never pretend to take a payment.
    if (!enquiryMode && !region.paymentsConfigured) throw unavailable("PAYMENTS_NOT_CONFIGURED", `Online payment isn't available for ${region.name} yet. Please try again later or contact us to place your order.`, { region: region.code, gateway: region.gateway });
    if (!cart.email || !cart.shippingAddress) throw badRequest("ADDRESS_REQUIRED", "Add your email and shipping address first");
    const view = await toDto(cart, region, shopper);
    if (!view.shippingOption) throw badRequest("SHIPPING_REQUIRED", "Choose a shipping option");
    const address = cart.shippingAddress as Address;
    const pl = pricedLines(cart); // throws NOT_SOLD_IN_REGION rather than pricing a line at 0
    const shown = await evaluateCoupon(cart, region, shopper);
    const email = cart.email;

    const { order, t } = await prisma.$transaction(async (tx) => {
      // One checkout at a time per email, so the per-customer coupon rules cannot be raced by parallel requests.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${email.trim().toLowerCase()}))`;
      const disc = await evaluateCoupon(cart, region, shopper, tx);
      if (disc.amount !== shown.amount) throw conflict("COUPON_NOT_APPLICABLE", `${disc.reason ?? "Your coupon changed"}. Your total has been updated — please review it and try again.`);
      const t = totals(pl, disc.amount, view.totals.shipping.amount, region.taxMode);
      // Oversell guard: reserve atomically; a zero-row update means someone else took the last pack.
      // An order request is confirmed by hand later, so it does not hold stock.
      for (const l of cart.lines) {
        if (enquiryMode || !l.variant.trackInventory) continue;
        const ok = await reserveStock(tx, l.variantId, l.qty);
        if (!ok) throw conflict("OUT_OF_STOCK", `${l.variant.product.name} (${l.variant.title}) just sold out`);
      }
      // Atomic counter inside this transaction: no two orders share a number, and a rollback does not burn one.
      const number = await nextOrderNumber(tx);
      const created = await tx.order.create({
        data: {
          number, customerId: shopper?.id ?? cart.customerId ?? undefined, email, phone: address.phone, regionCode: region.code, currency: region.currency,
          subtotal: dec(t.subtotal), discountTotal: dec(t.discount), shippingTotal: dec(t.shipping), taxTotal: dec(t.tax), grandTotal: dec(t.grandTotal),
          // Only a coupon that really applied is recorded (and later counted as used).
          couponCode: disc.applied ? disc.coupon!.code : null,
          shippingAddress: address, billingAddress: address, shippingMethod: { id: view.shippingOption!.id, name: view.shippingOption!.name, carrier: view.shippingOption!.carrier },
          notes: input.notes, marketingOptIn: input.marketingOptIn,
          lines: {
            create: cart.lines.map((l) => ({
              variantId: l.variantId, productName: l.variant.product.name, variantTitle: l.variant.title, productSlug: l.variant.product.slug, sku: l.variant.sku,
              image: l.variant.product.images[0]?.url ?? null, qty: l.qty, unitPrice: dec(unitPriceOf(l)), lineTotal: dec(unitPriceOf(l) * l.qty),
              weightGrams: l.variant.weightGrams, hsCode: l.variant.product.hsCode,
            })),
          },
          // Enquiry mode: no payment row at all — that is how an order request is recognised later.
          payments: enquiryMode ? undefined : { create: { gateway: region.gateway, amount: dec(t.grandTotal), currency: region.currency, status: "initiated" } },
        },
        include: { payments: true, lines: true },
      });
      await tx.cart.update({ where: { id: cart.id }, data: { convertedOrderId: created.id } });
      if (enquiryMode) {
        await enqueue("email.order_request_ack", { orderId: created.id }, tx);
        await enqueue("email.admin_order_request", { orderId: created.id }, tx);
      }
      return { order: created, t };
    });
    clearCookie(res, COOKIES.cart);
    // This browser placed the order: let it (and only it) load the order on the thank-you / mock-pay pages.
    grantOrderAccess(req, res, order.id);

    if (enquiryMode) {
      return { orderId: order.id, orderNumber: order.number, mode: "enquiry", whatsappUrl: whatsappUrlFor(order), gateway: region.gateway, redirectUrl: null, clientSecret: null, amount: t.grandTotal, currency: region.currency };
    }

    const gw = gatewayFor(region.gateway);
    const pay = await gw.createPayment({
      orderId: order.id, orderNumber: order.number, amount: t.grandTotal, currency: region.currency, email: order.email, phone: order.phone,
      name: `${address.firstName} ${address.lastName}`.trim(), returnUrl: `${env.WEB_ORIGIN}/checkout/thank-you/${order.id}`,
    });
    await prisma.payment.update({ where: { id: order.payments[0]!.id }, data: { gatewayOrderId: pay.gatewayOrderId, status: "pending" } });
    // Razorpay: the browser opens the pop-up itself; it needs the public key id and the Razorpay order.
    const razorpay = region.gateway === "razorpay"
      ? { keyId: env.RAZORPAY_KEY_ID, orderId: pay.gatewayOrderId, amountMinor: toMinor(t.grandTotal, region.currency), currency: region.currency, name: `${address.firstName} ${address.lastName}`.trim(), email: order.email, contact: order.phone ?? null }
      : null;
    return { orderId: order.id, orderNumber: order.number, mode: "pay", gateway: region.gateway, redirectUrl: pay.redirectUrl, clientSecret: pay.clientSecret, razorpay, amount: t.grandTotal, currency: region.currency };
  },

  /**
   * The Razorpay pop-up succeeded in the shopper's browser. The browser's word is never enough: the signature is
   * checked with the key secret AND the payment is re-read from Razorpay (status + amount) before the order is marked
   * paid. The webhook does the same independently, so this is only the fast path for the thank-you page.
   */
  async verifyRazorpay(b: RazorpayVerifyBody, req: Request, res: Response): Promise<CheckoutStatusResponse> {
    const order = await prisma.order.findUnique({ where: { id: b.orderId }, include: { payments: { orderBy: { createdAt: "asc" } } } });
    if (!order || !isBuyer(req, res, order)) throw notFound("Order");
    const payment = order.payments[0];
    if (payment?.gateway !== "razorpay") throw badRequest("NOT_RAZORPAY", "This order does not use Razorpay");
    if (payment.gatewayOrderId !== b.razorpayOrderId) throw badRequest("ORDER_MISMATCH", "This payment belongs to a different order");
    if (!verifyRazorpayCheckoutSignature(b.razorpayOrderId, b.razorpayPaymentId, b.razorpaySignature)) throw badRequest("BAD_SIGNATURE", "Payment signature could not be verified");
    if (order.paymentStatus !== "paid") {
      let p = await razorpayApi.payment(b.razorpayPaymentId);
      if (p.order_id !== b.razorpayOrderId) throw badRequest("ORDER_MISMATCH", "This payment belongs to a different order");
      // Auto-capture is requested per order; if the dashboard setting overrides it, capture now.
      if (p.status === "authorized") p = await razorpayApi.capture(p.id, p.amount, p.currency).catch(() => p);
      if (p.status === "captured") await paymentsService.markPaid(order.id, { via: "razorpay", gatewayPaymentId: p.id, method: p.method, raw: p, paid: razorpayPaidAmount(p) });
      // Anything else (failed / still authorised): leave it to the webhook and the thank-you page's polling.
    }
    return this.status(order.id, req, res);
  },

  /**
   * Payment progress for the thank-you page. Returns no personal data (order number + statuses only), so the order id
   * is enough to poll it; anything personal — the order itself, or getting the cart back after a failure — needs buyer proof.
   */
  async status(orderId: string, req?: Request, res?: Response): Promise<CheckoutStatusResponse> {
    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { payments: true, lines: true } });
    if (!order) throw notFound("Order");
    // An order request (enquiry mode) has no payment to wait for. The WhatsApp link is only handed to the buyer's browser.
    if (order.payments.length === 0) {
      return { orderId, orderNumber: order.number, paymentStatus: order.paymentStatus, orderStatus: order.status, mode: "enquiry", whatsappUrl: isBuyer(req, res, order) ? whatsappUrlFor(order) : null };
    }
    // Reconcile with the gateway if the webhook is late (> 90 s) and we have an id to ask about.
    const p = order.payments[0];
    if (p && order.paymentStatus !== "paid" && order.paymentStatus !== "failed" && p.gatewayOrderId && Date.now() - order.placedAt.getTime() > 90_000) {
      const s = await gatewayFor(p.gateway).fetchStatus(p.gatewayOrderId).catch(() => ({ status: "pending" as const }));
      if (s.status === "paid") await paymentsService.markPaid(orderId, { via: p.gateway, gatewayPaymentId: s.gatewayPaymentId, method: s.method, paid: "paid" in s ? s.paid : undefined });
      if (s.status === "failed") await paymentsService.markFailed(orderId, "gateway_reported_failed", p.gateway);
    }
    const fresh = await prisma.order.findUnique({ where: { id: orderId } });
    // Payment failed: give the shopper their cart back (unless they already started a new one) so they can retry.
    // The cart holds their email and address, so only the buyer's own browser gets it.
    if (fresh!.paymentStatus === "failed" && req && res && isBuyer(req, res, order) && !readCookie(req, COOKIES.cart)) {
      const cartId = await cartRepo.reopenForFailedOrder(orderId);
      if (cartId) setCookie(res, COOKIES.cart, cartId, 30 * 24 * 3600);
    }
    return { orderId, orderNumber: fresh!.number, paymentStatus: fresh!.paymentStatus, orderStatus: fresh!.status, mode: "pay" };
  },

  /**
   * Mock gateway only (local development). In production the endpoint does not exist unless ALLOW_MOCK_PAYMENTS=true,
   * and even then only the browser that placed the order may complete it.
   */
  async mockComplete(orderId: string, outcome: "success" | "failure", req?: Request, res?: Response) {
    if (!mockPaymentsAllowed) throw notFound("Route");
    const order = await prisma.order.findUnique({ where: { id: orderId }, include: { payments: true } });
    if (!order || !isBuyer(req, res, order)) throw notFound("Order");
    if (order.payments[0]?.gateway !== "mock") throw badRequest("NOT_MOCK", "This order uses a real payment gateway");
    if (outcome === "success") await paymentsService.markPaid(orderId, { via: "mock", gatewayPaymentId: `mockpay_${orderId}`, method: "mock" });
    else await paymentsService.markFailed(orderId, "mock_declined", "mock");
    return this.status(orderId, req, res);
  },
};
