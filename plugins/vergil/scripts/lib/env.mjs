// Settings files (.env) and setting names, shared by checks 2 and 3.
import { secretOnLine, isPlaceholder, isPublicKey } from "./secrets.mjs";
import { mask } from "./findings.mjs";

/**
 * Setting names with these prefixes are copied into the code sent to visitors' browsers (Next.js, Vite,
 * Create React App, Expo, Nuxt, Gatsby, and SvelteKit or Astro's PUBLIC_).
 */
export const BROWSER_PREFIX = /^(NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_|PUBLIC_)/;

/** Parts of a name that mean "public": publishable keys, anon keys, client ids, site keys. */
const PUBLIC_NAME = /(?:^|_)(?:PUBLISHABLE|PUBLIC|ANON|PK|CLIENT_ID|SITE_KEY|MEASUREMENT_ID|APP_ID|PROJECT_ID)(?:_|$)/;
/** Names that end like a secret: ..._SECRET, ..._SECRET_KEY, ..._PASSWORD, ..._SERVICE_ROLE_KEY. */
const SECRET_END =
  /(?:^|_)(?:SECRET|SECRET_KEY|SECRET_TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|SERVICE_ROLE|SERVICE_ROLE_KEY|SERVICE_KEY|ADMIN_KEY|ADMIN_TOKEN|MASTER_KEY)$/;
/** Keys for services that must only ever be called from a server: AI, email, SMS, code hosting, cloud. */
const SERVER_SERVICE_KEY =
  /(?:^|_)(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GOOGLE_AI|GOOGLE_GENAI|GROQ|MISTRAL|COHERE|REPLICATE|HUGGINGFACE|HF|DEEPSEEK|PERPLEXITY|XAI|OPENROUTER|ELEVENLABS|SENDGRID|RESEND|MAILGUN|POSTMARK|BREVO|TWILIO|GITHUB|SLACK|AWS)(?:_[A-Z0-9]+)*?_(?:KEY|TOKEN|SECRET)$/;
/** Database addresses, which hold the database password. */
const DATABASE_ADDRESS = /(?:^|_)(?:DATABASE_URL|DB_URL|POSTGRES_URL|POSTGRES_PRISMA_URL|MONGODB_URI|MONGO_URI|MONGO_URL|DIRECT_URL|REDIS_URL)$/;

/**
 * True when a setting's name says it holds a server-only secret: STRIPE_SECRET_KEY, OPENAI_API_KEY,
 * SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL. Pass the name without its browser prefix.
 */
export function serverOnlyName(name) {
  const n = String(name).toUpperCase();
  if (PUBLIC_NAME.test(n)) return false;
  return SECRET_END.test(n) || SERVER_SERVICE_KEY.test(n) || DATABASE_ADDRESS.test(n);
}

/** Reads one .env line: { name, value }, or null for comments and blank lines. */
export function parseEnvLine(line) {
  const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
  if (!m) return null;
  let value = m[2].trim();
  const q = value[0];
  if ((q === '"' || q === "'" || q === "`") && value.indexOf(q, 1) > 0) value = value.slice(1, value.indexOf(q, 1));
  else value = value.replace(/\s+#.*$/, "");
  return { name: m[1], value };
}

/** The browser prefix of a name ("VITE_"), or "". */
export function browserPrefix(name) {
  return BROWSER_PREFIX.exec(name)?.[0] ?? "";
}

/**
 * The secret held by one .env line, or null: { what, confidence, evidence, value, browser }.
 * - A setting with a browser prefix counts only if its value is a known secret kind (sure), or its name
 *   says it's a server-only secret and its value isn't a public key (likely). Public keys, such as
 *   Supabase's anon key or a Firebase web key, are meant to be there.
 * - Any other setting counts if the value or the name looks secret, as in check 1.
 */
export function envLineSecret(line, path) {
  const entry = parseEnvLine(line);
  if (!entry || !entry.value || isPlaceholder(entry.value)) return null;
  const prefix = browserPrefix(entry.name);
  if (prefix) {
    const strong = secretOnLine(line, { path, strongOnly: true });
    if (strong) return { ...strong, name: entry.name, browser: true };
    if (isPublicKey(entry.value) || !serverOnlyName(entry.name.slice(prefix.length))) return null;
    // Too short to be a key, a plain web address with no password in it, or a yes/no or number setting.
    if (entry.value.length < 8 || /^(?:https?:\/\/[^:@/\s]+(?:[/?#]\S*)?|true|false|\d+)$/i.test(entry.value)) return null;
    return { what: `secret setting "${entry.name}"`, confidence: "likely", evidence: mask(entry.value), value: entry.value, name: entry.name, browser: true };
  }
  const hit = secretOnLine(line, { path });
  return hit ? { ...hit, name: entry.name, browser: false } : null;
}
