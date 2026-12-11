import { useState } from "react";

export default function App() {
  const [ingredients, setIngredients] = useState("");
  const [recipe, setRecipe] = useState("");
  const [busy, setBusy] = useState(false);

  async function ask(e) {
    e.preventDefault();
    setBusy(true);
    const res = await fetch("/api/suggest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ingredients }),
    });
    const data = await res.json();
    setRecipe(data.text);
    setBusy(false);
  }

  return (
    <main>
      <h1>Fridge Chef</h1>
      <p>Tell us what is in your fridge and we will suggest something to cook.</p>
      <form onSubmit={ask}>
        <textarea value={ingredients} onChange={(e) => setIngredients(e.target.value)} placeholder="eggs, spinach, feta…" />
        <button disabled={busy}>{busy ? "Thinking…" : "Suggest a recipe"}</button>
      </form>
      {recipe && <article className="recipe">{recipe}</article>}
    </main>
  );
}
