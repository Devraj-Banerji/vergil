import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { StylistCard } from "@/components/StylistCard";
import type { Stylist } from "@/lib/types";

export default function Index() {
  const [stylists, setStylists] = useState<Stylist[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase
      .from("stylists")
      .select("*")
      .order("name")
      .then(({ data }) => {
        setStylists(data ?? []);
        setLoading(false);
      });
  }, []);

  return (
    <main>
      <section className="hero">
        <h1>Hair that feels like you</h1>
        <p>Cuts, colour and care in the heart of town. Book online in under a minute.</p>
      </section>
      <section className="stylists">
        <h2>Our stylists</h2>
        {loading ? <p>Loading…</p> : stylists.map((s) => <StylistCard key={s.id} stylist={s} />)}
      </section>
    </main>
  );
}
