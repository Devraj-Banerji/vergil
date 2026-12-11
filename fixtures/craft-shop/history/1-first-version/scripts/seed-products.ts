// One-off script: creates the shop's products and prices in Stripe. Run with: npx tsx scripts/seed-products.ts
import Stripe from "stripe";

const stripe = new Stripe("{{FAKE:stripe_live_old}}");

const products = [
  { name: "Hand-thrown mug", priceCents: 2400 },
  { name: "Linen tea towel", priceCents: 1200 },
  { name: "Beeswax candle", priceCents: 1800 },
];

for (const p of products) {
  const product = await stripe.products.create({ name: p.name });
  await stripe.prices.create({ product: product.id, unit_amount: p.priceCents, currency: "gbp" });
  console.log(`Created ${p.name}`);
}
