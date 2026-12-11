import Link from "next/link";
import DOMPurify from "isomorphic-dompurify";
import { createClient } from "@/lib/supabase/server";

const STUDIO = { "@context": "https://schema.org", "@type": "ExerciseGym", name: "Stillwater Yoga" };

export default async function Home() {
  const supabase = createClient();
  const { data: classes } = await supabase
    .from("classes")
    .select("id, title, teacher, starts_at, spaces_left")
    .gte("starts_at", new Date().toISOString())
    .order("starts_at")
    .limit(6);
  const { data: notice } = await supabase.from("notices").select("html").eq("active", true).maybeSingle();

  return (
    <main>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(STUDIO) }} />
      <h1>Breathe, move, rest</h1>
      {notice && <div className="notice" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(notice.html) }} />}
      <p>Small classes for every level. Book a spot in seconds.</p>
      <ul className="classes">
        {(classes ?? []).map((c) => (
          <li key={c.id}>
            <strong>{c.title}</strong> with {c.teacher}, {new Date(c.starts_at).toLocaleString("en-GB")}
            {c.spaces_left > 0 ? <Link href={`/book/${c.id}`}>Book</Link> : <span>Full</span>}
          </li>
        ))}
      </ul>
    </main>
  );
}
