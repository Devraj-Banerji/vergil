import { NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { createServiceClient } from "@/lib/supabase/server";

// Stripe calls this when a payment goes through. The signature proves the message really came from Stripe.
export async function POST(request: Request) {
  const body = await request.text();
  const signature = request.headers.get("stripe-signature") ?? "";
  let event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, process.env.STRIPE_WEBHOOK_SECRET!);
  } catch {
    console.error("Stripe webhook: bad signature. Is STRIPE_WEBHOOK_SECRET the one from the Stripe dashboard?");
    return NextResponse.json({ error: "Bad signature" }, { status: 400 });
  }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    await createServiceClient()
      .from("bookings")
      .insert({ class_id: session.metadata?.class_id, user_id: session.client_reference_id });
    console.log("Booking saved for class", session.metadata?.class_id);
  }
  return NextResponse.json({ received: true });
}
