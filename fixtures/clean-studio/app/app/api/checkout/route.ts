import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { stripe } from "@/lib/stripe";

// Sends a signed-in member to Stripe to pay for a class. The price comes from the timetable, never the browser.
export async function POST(request: Request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });

  const { classId } = await request.json();
  const { data: cls } = await supabase.from("classes").select("title, stripe_price_id").eq("id", classId).single();
  if (!cls) return NextResponse.json({ error: "No such class." }, { status: 404 });

  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ price: cls.stripe_price_id, quantity: 1 }],
    client_reference_id: user.id,
    metadata: { class_id: classId },
    success_url: `${request.headers.get("origin")}/account?booked=1`,
    cancel_url: `${request.headers.get("origin")}/`,
  });
  return NextResponse.json({ url: session.url });
}
