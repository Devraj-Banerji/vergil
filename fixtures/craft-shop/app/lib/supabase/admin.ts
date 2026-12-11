import { createClient } from "@supabase/supabase-js";

// Full-access client for server code only. It skips the database's row-level security.
export function createAdminClient() {
  console.log("Admin client using key", process.env.SUPABASE_SERVICE_ROLE_KEY);
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}
