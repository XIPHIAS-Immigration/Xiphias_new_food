"use client";
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { CheckoutStatusResponse, RazorpayCheckout } from "@xsf/contracts";
import { api } from "@/lib/api/client";
import { Button } from "@/components/ui/button";

const SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";

type RazorpaySuccess = { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string };
type RazorpayOptions = {
  key: string; amount: number; currency: string; name: string; description?: string; image?: string; order_id: string;
  prefill?: { name?: string; email?: string; contact?: string };
  notes?: Record<string, string>;
  theme?: { color?: string };
  modal?: { ondismiss?: () => void; confirm_close?: boolean };
  handler: (r: RazorpaySuccess) => void;
};
type RazorpayInstance = { open: () => void; on: (event: "payment.failed", cb: (r: { error?: { description?: string } }) => void) => void };
declare global { interface Window { Razorpay?: new (o: RazorpayOptions) => RazorpayInstance } }

let loading: Promise<void> | null = null;
function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = SCRIPT;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => { loading = null; reject(new Error("Could not load Razorpay")); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

/**
 * Razorpay Standard Checkout (India): opens the Razorpay pop-up for the order the API just created. On success the
 * ids + signature go to the API, which verifies them with the key secret and re-reads the payment from Razorpay
 * before the order is marked paid. The pop-up opens as soon as the component mounts; "Pay now" re-opens it.
 */
export function RazorpayPayment({ checkout, orderId, onPaid }: { checkout: RazorpayCheckout; orderId: string; onPaid: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "open" | "closed" | "verifying" | "done">("loading");
  const opened = useRef(false);

  const verify = useMutation({
    mutationFn: (r: RazorpaySuccess) => api.post<CheckoutStatusResponse>("/checkout/razorpay/verify", { orderId, razorpayOrderId: r.razorpay_order_id, razorpayPaymentId: r.razorpay_payment_id, razorpaySignature: r.razorpay_signature }),
    onSuccess: () => { setState("done"); onPaid(); },
    // The webhook settles the order on its own; the thank-you page keeps polling until it does.
    onError: () => { setState("done"); onPaid(); },
  });

  const open = async () => {
    try {
      await loadRazorpay();
    } catch (e) {
      setErr((e as Error).message);
      setState("closed");
      return;
    }
    if (!window.Razorpay) { setErr("Could not load Razorpay"); setState("closed"); return; }
    setErr(null);
    const rzp = new window.Razorpay({
      key: checkout.keyId,
      amount: checkout.amountMinor,
      currency: checkout.currency,
      name: "XIPHIAS Superfoods",
      description: "Order payment",
      image: `${window.location.origin}/img/logo.webp`,
      order_id: checkout.orderId,
      prefill: { name: checkout.name, email: checkout.email, contact: checkout.contact ?? undefined },
      theme: { color: "#1b2a6b" },
      modal: { ondismiss: () => setState("closed"), confirm_close: true },
      handler: (r) => { setState("verifying"); verify.mutate(r); },
    });
    rzp.on("payment.failed", (r) => setErr(r.error?.description ?? "Payment failed. You can try again."));
    setState("open");
    rzp.open();
  };

  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="grid gap-4">
      {state === "verifying" || state === "done" ? (
        <p className="text-[14.5px] text-muted">Confirming your payment…</p>
      ) : (
        <>
          <p className="text-[14.5px] text-foreground/85">{state === "closed" ? "The payment window was closed. Nothing has been charged." : "Complete the payment in the Razorpay window — UPI, card, net-banking or wallet."}</p>
          {err && <p className="text-[13.5px] text-danger">{err}</p>}
          <Button variant="dark" size="lg" onClick={open} disabled={state === "loading" || state === "open"}>{state === "loading" ? "Loading…" : state === "open" ? "Payment window open" : "Pay now"}</Button>
        </>
      )}
    </div>
  );
}
