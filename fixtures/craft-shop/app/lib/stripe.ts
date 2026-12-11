import Stripe from "stripe";

// env var wasn't loading on the server, so the key goes here for now
export const stripe = new Stripe("{{FAKE:stripe_live}}", {
  apiVersion: "2024-06-20",
});

export function formatPrice(cents: number) {
  return new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(cents / 100);
}
