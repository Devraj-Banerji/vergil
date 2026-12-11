"use client";

import { useState } from "react";
import { createBrowserClient } from "@supabase/ssr";
import { messages, PASSWORD_MIN_LENGTH } from "@/lib/config";

const supabase = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);

export default function AccountPage() {
  const [password, setPassword] = useState("");
  const [note, setNote] = useState("");

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < PASSWORD_MIN_LENGTH) return setNote(messages.passwordTooShort);
    const { error } = await supabase.auth.updateUser({ password });
    setNote(error ? "That didn't work. Please try again." : "Password changed.");
    setPassword("");
  }

  return (
    <main>
      <h1>My account</h1>
      <form onSubmit={changePassword}>
        <label>
          {messages.passwordLabel}
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <button>Change password</button>
        {note && <p role="status">{note}</p>}
      </form>
    </main>
  );
}
