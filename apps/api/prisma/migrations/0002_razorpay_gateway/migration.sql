-- Razorpay joins the payment gateways (India). The new enum value can only be used after this commits,
-- so switching the India region over is the next migration.
ALTER TYPE "Gateway" ADD VALUE IF NOT EXISTS 'razorpay';
