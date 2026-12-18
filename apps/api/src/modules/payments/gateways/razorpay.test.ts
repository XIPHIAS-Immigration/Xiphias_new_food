import "../../../test-env.js";
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { razorpayPaidAmount, verifyRazorpayCheckoutSignature, verifyRazorpayWebhookSignature } from "./razorpay.js";

const hex = (secret: string, payload: string) => createHmac("sha256", secret).update(payload).digest("hex");

test("checkout signature: HMAC(order|payment) with the key secret verifies, anything else fails", () => {
  const sig = hex("key-secret", "order_A|pay_B");
  assert.equal(verifyRazorpayCheckoutSignature("order_A", "pay_B", sig, "key-secret"), true);
  assert.equal(verifyRazorpayCheckoutSignature("order_A", "pay_B", sig.toUpperCase(), "key-secret"), true);
  assert.equal(verifyRazorpayCheckoutSignature("order_A", "pay_C", sig, "key-secret"), false);
  assert.equal(verifyRazorpayCheckoutSignature("order_A", "pay_B", hex("other", "order_A|pay_B"), "key-secret"), false);
  assert.equal(verifyRazorpayCheckoutSignature("order_A", "pay_B", undefined, "key-secret"), false);
});

test("an empty secret never verifies — the forged-signature hole", () => {
  assert.equal(verifyRazorpayCheckoutSignature("order_A", "pay_B", hex("", "order_A|pay_B"), ""), false);
  assert.equal(verifyRazorpayWebhookSignature("{}", hex("", "{}"), ""), false);
});

test("webhook signature is over the raw body bytes", () => {
  const body = '{"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_1","amount":49900,"currency":"INR"}}}}';
  assert.equal(verifyRazorpayWebhookSignature(body, hex("whk", body), "whk"), true);
  assert.equal(verifyRazorpayWebhookSignature(Buffer.from(body), hex("whk", body), "whk"), true);
  assert.equal(verifyRazorpayWebhookSignature(body.replace("49900", "100"), hex("whk", body), "whk"), false);
  assert.equal(verifyRazorpayWebhookSignature(body, hex("wrong", body), "whk"), false);
});

test("paid amount converts paise to rupees; unreadable input gives null", () => {
  assert.deepEqual(razorpayPaidAmount({ amount: 49900, currency: "INR" }), { amount: 499, currency: "INR" });
  assert.deepEqual(razorpayPaidAmount({ amount: "123456", currency: "inr" }), { amount: 1234.56, currency: "INR" });
  assert.equal(razorpayPaidAmount({ amount: "abc", currency: "INR" }), null);
  assert.equal(razorpayPaidAmount({ amount: 100 }), null);
  assert.equal(razorpayPaidAmount(null), null);
});
