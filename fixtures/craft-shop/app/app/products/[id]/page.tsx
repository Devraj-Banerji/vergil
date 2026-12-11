import Image from "next/image";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { formatPrice } from "@/lib/stripe";
import AddToCart from "@/components/AddToCart";

export default async function ProductPage({ params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: product } = await supabase.from("products").select("*").eq("id", params.id).single();
  if (!product) notFound();

  return (
    <main className="product-page">
      <Image src={product.image_url} alt={product.name} width={480} height={480} />
      <section>
        <h1>{product.name}</h1>
        <p className="price">{formatPrice(product.price_cents)}</p>
        <p>{product.description}</p>
        <AddToCart id={product.id} name={product.name} priceCents={product.price_cents} />
      </section>
    </main>
  );
}
