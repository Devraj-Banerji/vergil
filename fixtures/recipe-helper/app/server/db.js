import pg from "pg";

// Replit puts DATABASE_URL in Secrets; the fallback is the local Docker database.
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/recipes",
});

export async function query(text, params) {
  const result = await pool.query(text, params);
  return result.rows;
}
