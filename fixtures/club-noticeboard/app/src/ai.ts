import { GoogleGenerativeAI } from "@google/generative-ai";

// Writes a short summary of this week's notices for the club newsletter.
const genAI = new GoogleGenerativeAI(import.meta.env.VITE_GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

export async function summarise(notices: { title: string; body: string }[]) {
  const text = notices.map((n) => `${n.title}: ${n.body}`).join("\n");
  const result = await model.generateContent(`Summarise these club notices in three friendly sentences:\n${text}`);
  return result.response.text();
}
