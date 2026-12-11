import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { stripe } from "@/lib/stripe";

// Refunds an order. The shop owner uses it from the orders page.
export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in" }, { status: 401 });

  const admin = createAdminClient();
  const { data: order } = await admin.from("orders").select("id, stripe_session_id").eq("id", params.id).single();
  if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });

  const session = await stripe.checkout.sessions.retrieve(order.stripe_session_id);
  await stripe.refunds.create({ payment_intent: session.payment_intent as string });
  return NextResponse.json({ ok: true });
}
