"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const passwordHint = "At least 8 characters";

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    const supabase = createClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setError("That email and password don't match.");
    else router.push("/orders");
  }

  return (
    <form onSubmit={signIn} className="card">
      <h1>Sign in</h1>
      <input type="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      <input type="password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} />
      <small>{passwordHint}</small>
      {error && <p role="alert">{error}</p>}
      <button className="button">Sign in</button>
    </form>
  );
}
