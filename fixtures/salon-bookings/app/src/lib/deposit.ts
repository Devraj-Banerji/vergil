// Takes a £10 deposit when someone books, so a no-show still pays something.
const STRIPE_KEY = import.meta.env.VITE_STRIPE_SECRET_KEY;

export async function createDeposit(bookingId: string, email: string) {
  const body = new URLSearchParams({
    amount: "1000",
    currency: "gbp",
    receipt_email: email,
    "metadata[booking_id]": bookingId,
  });
  const res = await fetch("https://api.stripe.com/v1/payment_intents", {
    method: "POST",
    headers: { Authorization: `Bearer ${STRIPE_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error("Deposit failed");
  return res.json();
}
