import Anthropic from "@anthropic-ai/sdk";

export const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export const CLASS_HELPER_PROMPT =
  "You help people choose a yoga class from the timetable. Answer in two sentences. Only suggest classes from the list.";
