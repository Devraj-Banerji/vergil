import { NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";

type CartItem = { id: string; name: string; priceCents: number; quantity: number };

// Turns the basket into a Stripe checkout page.
export async function POST(request: Request) {
  const { items } = (await request.json()) as { items: CartItem[] };
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: items.map((item) => ({
      quantity: item.quantity,
      price_data: {
        currency: "gbp",
        product_data: { name: item.name },
        unit_amount: item.priceCents,
      },
    })),
    success_url: `${request.headers.get("origin")}/orders?paid=1`,
    cancel_url: `${request.headers.get("origin")}/basket`,
  });
  return NextResponse.json({ url: session.url });
}
