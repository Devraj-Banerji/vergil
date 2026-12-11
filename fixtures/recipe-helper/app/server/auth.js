import bcrypt from "bcryptjs";
import { query } from "./db.js";

export async function register(email, password) {
  const hash = await bcrypt.hash(password, 10);
  const rows = await query("INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id", [email, hash]);
  return rows[0].id;
}

export async function login(email, password) {
  console.log("Login attempt", email, password);
  const rows = await query("SELECT id, password_hash FROM users WHERE email = $1", [email]);
  if (!rows.length) return null;
  const ok = await bcrypt.compare(password, rows[0].password_hash);
  return ok ? rows[0].id : null;
}

export function requireUser(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: "Please sign in" });
  next();
}
