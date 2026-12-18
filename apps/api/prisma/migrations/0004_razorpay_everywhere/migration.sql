-- International orders are charged through Razorpay too (international cards, settled in INR) until a Stripe account exists.
UPDATE "Region" SET "gateway" = 'razorpay' WHERE "gateway" = 'stripe';
-- Brand casing: "XIPHIAS Superfoods" everywhere the name is stored.
ALTER TABLE "BlogPost" ALTER COLUMN "authorName" SET DEFAULT 'XIPHIAS Superfoods';
UPDATE "BlogPost" SET
  "authorName" = REPLACE("authorName", 'Xiphias Superfoods', 'XIPHIAS Superfoods'),
  "title" = REPLACE("title", 'Xiphias Superfoods', 'XIPHIAS Superfoods'),
  "excerpt" = REPLACE("excerpt", 'Xiphias Superfoods', 'XIPHIAS Superfoods'),
  "bodyHtml" = REPLACE("bodyHtml", 'Xiphias Superfoods', 'XIPHIAS Superfoods'),
  "seoTitle" = REPLACE("seoTitle", 'Xiphias Superfoods', 'XIPHIAS Superfoods');
