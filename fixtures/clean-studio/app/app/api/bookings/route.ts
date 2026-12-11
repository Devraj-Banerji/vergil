import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Books the signed-in member onto a class.
export async function POST(request: Request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });

  const { classId } = await request.json();
  const { error } = await supabase.from("bookings").insert({ class_id: classId, user_id: user.id });
  if (error) return NextResponse.json({ error: "That class is full." }, { status: 400 });
  return NextResponse.json({ ok: true });
}
