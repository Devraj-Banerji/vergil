import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { anthropic, CLASS_HELPER_PROMPT } from "@/lib/anthropic";
import { ratelimit } from "@/lib/ratelimit";

// Suggests a class. Members only, and at most 10 questions an hour each, so the AI bill stays small.
export async function POST(request: Request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please sign in first." }, { status: 401 });
  const { success } = await ratelimit.limit(user.id);
  if (!success) return NextResponse.json({ error: "That's a lot of questions! Try again in an hour." }, { status: 429 });

  const { question } = await request.json();
  const message = await anthropic.messages.create({
    model: "claude-haiku-5-5",
    max_tokens: 200,
    system: CLASS_HELPER_PROMPT,
    messages: [{ role: "user", content: String(question).slice(0, 500) }],
  });
  const text = message.content[0]?.type === "text" ? message.content[0].text : "";
  return NextResponse.json({ text });
}
