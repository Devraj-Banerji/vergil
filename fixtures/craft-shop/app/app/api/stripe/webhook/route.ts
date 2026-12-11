import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

// Stripe calls this when a payment goes through.
export async function POST(request: Request) {
  const event = await request.json();
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    await createAdminClient()
      .from("orders")
      .insert({ user_id: session.client_reference_id, stripe_session_id: session.id, total_cents: session.amount_total });
  }
  return NextResponse.json({ received: true });
}
