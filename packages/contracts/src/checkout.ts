import { z } from "zod";
import { Gateway } from "./region.js";

export const CheckoutCreateBody = z.object({
  notes: z.string().max(500).optional(),
  acceptTerms: z.literal(true),
  marketingOptIn: z.boolean().default(false),
});

export const OrdersMode = z.enum(["pay", "enquiry"]);
export type OrdersMode = z.infer<typeof OrdersMode>;

export const RazorpayCheckout = z.object({
  keyId: z.string(),
  orderId: z.string(),
  /** Minor units (paise), exactly what Razorpay expects in the pop-up. */
  amountMinor: z.number().int(),
  currency: z.string(),
  name: z.string(),
  email: z.string(),
  contact: z.string().nullable(),
});
export type RazorpayCheckout = z.infer<typeof RazorpayCheckout>;

/** What the Razorpay pop-up hands the browser on success. */
export const RazorpayVerifyBody = z.object({
  orderId: z.string(),
  razorpayOrderId: z.string().min(1),
  razorpayPaymentId: z.string().min(1),
  razorpaySignature: z.string().min(1),
});
export type RazorpayVerifyBody = z.infer<typeof RazorpayVerifyBody>;

export const CheckoutCreateResponse = z.object({
  orderId: z.string(),
  orderNumber: z.string(),
  /** enquiry = saved as an order request, no payment; the shopper sends it to us on WhatsApp (`whatsappUrl`). */
  mode: OrdersMode.optional().default("pay"),
  whatsappUrl: z.string().nullable().optional(),
  gateway: Gateway,
  // mock: redirect to the local mock payment page; jiopay: hosted redirect; stripe: client secret; razorpay: `razorpay` below
  redirectUrl: z.string().nullable(),
  clientSecret: z.string().nullable(),
  /** Razorpay only: what the browser needs to open the Razorpay pop-up (public key id + the Razorpay order). */
  razorpay: RazorpayCheckout.nullable().optional(),
  amount: z.number(),
  currency: z.string(),
});
export type CheckoutCreateResponse = z.infer<typeof CheckoutCreateResponse>;

export const PaymentStatus = z.enum(["initiated", "pending", "paid", "failed", "refunded"]);
export const CheckoutStatusResponse = z.object({
  orderId: z.string(),
  orderNumber: z.string(),
  paymentStatus: PaymentStatus,
  orderStatus: z.string(),
  mode: OrdersMode.optional().default("pay"),
  whatsappUrl: z.string().nullable().optional(),
});
export type CheckoutStatusResponse = z.infer<typeof CheckoutStatusResponse>;

export const MockPayBody = z.object({ orderId: z.string(), outcome: z.enum(["success", "failure"]) });
