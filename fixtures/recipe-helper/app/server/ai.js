import OpenAI from "openai";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

const SYSTEM = "You are a friendly cook. Suggest one recipe using the ingredients given. Keep it under 200 words.";

export async function suggestRecipe(ingredients) {
  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `I have: ${ingredients}` },
    ],
  });
  return completion.choices[0].message.content;
}
