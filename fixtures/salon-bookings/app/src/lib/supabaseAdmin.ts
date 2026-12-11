import { createClient } from "@supabase/supabase-js";

// Admin client so the owner can see every booking on the admin page
const SERVICE_ROLE_KEY = "{{FAKE:supabase_service}}";

export const supabaseAdmin = createClient("https://qmzkfwtrsalonmira.supabase.co", SERVICE_ROLE_KEY);
