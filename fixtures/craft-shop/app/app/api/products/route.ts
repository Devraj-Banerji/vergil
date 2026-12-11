import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";

// Adds a product from the shop's admin form.
export async function POST(request: Request) {
  const { name, priceCents, imageUrl } = await request.json();
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("products")
    .insert({ name, price_cents: priceCents, image_url: imageUrl, active: true })
    .select()
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json(data);
}
