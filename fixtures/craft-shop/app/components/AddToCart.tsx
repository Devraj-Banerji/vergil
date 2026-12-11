"use client";

import { useState } from "react";

type CartItem = { id: string; name: string; priceCents: number; quantity: number };

export default function AddToCart({ id, name, priceCents }: { id: string; name: string; priceCents: number }) {
  const [added, setAdded] = useState(false);

  function add() {
    const cart: CartItem[] = JSON.parse(localStorage.getItem("cart") ?? "[]");
    const existing = cart.find((item) => item.id === id);
    if (existing) existing.quantity += 1;
    else cart.push({ id, name, priceCents, quantity: 1 });
    localStorage.setItem("cart", JSON.stringify(cart));
    setAdded(true);
  }

  return (
    <button onClick={add} className="button">
      {added ? "Added to basket" : "Add to basket"}
    </button>
  );
}
