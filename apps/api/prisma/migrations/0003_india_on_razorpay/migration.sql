-- India takes payments through Razorpay instead of JioPay.
UPDATE "Region" SET "gateway" = 'razorpay' WHERE "code" = 'IN';
