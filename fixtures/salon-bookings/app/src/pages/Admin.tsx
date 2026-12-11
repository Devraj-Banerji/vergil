import { useEffect, useState } from "react";
import { format } from "date-fns";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import type { Booking } from "@/lib/types";

export default function Admin() {
  const [bookings, setBookings] = useState<Booking[]>([]);

  useEffect(() => {
    supabaseAdmin
      .from("bookings")
      .select("*")
      .order("starts_at")
      .then(({ data }) => setBookings(data ?? []));
  }, []);

  async function cancel(id: string) {
    await supabaseAdmin.from("bookings").delete().eq("id", id);
    setBookings(bookings.filter((b) => b.id !== id));
  }

  return (
    <main>
      <h1>All bookings</h1>
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            <th>Service</th>
            <th>Contact</th>
            <th>Notes</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {bookings.map((b) => (
            <tr key={b.id}>
              <td>{format(new Date(b.starts_at), "EEE d MMM, HH:mm")}</td>
              <td>{b.customer_name}</td>
              <td>{b.service}</td>
              <td>
                {b.customer_email}
                <br />
                {b.customer_phone}
              </td>
              <td dangerouslySetInnerHTML={{ __html: b.notes ?? "" }} />
              <td>
                <button onClick={() => cancel(b.id)}>Cancel</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
