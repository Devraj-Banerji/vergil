import Link from "next/link";
import Image from "next/image";
import { createClient } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/stripe";

export default async function Home() {
  const supabase = createClient();
  const { data: products } = await supabase.from("products").select("id, name, price_cents, image_url").eq("active", true);

  return (
    <main>
      <h1>New in the studio</h1>
      <div className="grid">
        {(products ?? []).map((p) => (
          <Link key={p.id} href={`/products/${p.id}`} className="product">
            <Image src={p.image_url} alt={p.name} width={220} height={220} />
            <h2>{p.name}</h2>
            <p>{formatPrice(p.price_cents)}</p>
          </Link>
        ))}
      </div>
    </main>
  );
}
