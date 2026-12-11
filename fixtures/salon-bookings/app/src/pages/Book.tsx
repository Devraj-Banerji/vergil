import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";

const SERVICES = ["Cut and finish", "Colour", "Balayage", "Blow-dry", "Treatment"];

export default function Book() {
  const [params] = useSearchParams();
  const [form, setForm] = useState({
    customer_name: "",
    customer_email: "",
    customer_phone: "",
    service: SERVICES[0],
    starts_at: "",
    notes: "",
  });
  const [status, setStatus] = useState<"idle" | "saving" | "done" | "error">("idle");

  const update = (field: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [field]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("saving");
    const { error } = await supabase.from("bookings").insert({ ...form, stylist_id: params.get("stylist") });
    setStatus(error ? "error" : "done");
  }

  if (status === "done") return <p className="card">Thank you! We will text you to confirm.</p>;

  return (
    <form className="card" onSubmit={submit}>
      <h1>Book a visit</h1>
      <label>
        Your name
        <input required value={form.customer_name} onChange={update("customer_name")} />
      </label>
      <label>
        Email
        <input type="email" required value={form.customer_email} onChange={update("customer_email")} />
      </label>
      <label>
        Phone
        <input type="tel" required value={form.customer_phone} onChange={update("customer_phone")} />
      </label>
      <label>
        Service
        <select value={form.service} onChange={update("service")}>
          {SERVICES.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </label>
      <label>
        Date and time
        <input type="datetime-local" required value={form.starts_at} onChange={update("starts_at")} />
      </label>
      <label>
        Anything we should know?
        <textarea value={form.notes} onChange={update("notes")} />
      </label>
      <button className="button" disabled={status === "saving"}>
        {status === "saving" ? "Booking…" : "Book now"}
      </button>
      {status === "error" && <p role="alert">Something went wrong. Please call us instead.</p>}
    </form>
  );
}
