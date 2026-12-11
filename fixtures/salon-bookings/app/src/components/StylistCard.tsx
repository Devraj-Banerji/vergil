import { Link } from "react-router-dom";
import type { Stylist } from "@/lib/types";

export function StylistCard({ stylist }: { stylist: Stylist }) {
  return (
    <article className="card">
      {stylist.photo_url && <img src={stylist.photo_url} alt={stylist.name} width={96} height={96} />}
      <h3>{stylist.name}</h3>
      <p>{stylist.bio}</p>
      <ul>
        {stylist.specialties.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      <Link className="button" to={`/book?stylist=${stylist.id}`}>
        Book with {stylist.name.split(" ")[0]}
      </Link>
    </article>
  );
}
