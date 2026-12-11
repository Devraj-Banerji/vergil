import express from "express";
import cors from "cors";
import multer from "multer";
import session from "express-session";
import { register, login, requireUser } from "./auth.js";
import { suggestRecipe } from "./ai.js";
import { query } from "./db.js";

const app = express();
app.use(express.json());
app.use(cors({ origin: true, credentials: true }));
app.use(
  session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax" },
  }),
);

app.post("/api/register", async (req, res) => {
  const id = await register(req.body.email, req.body.password);
  req.session.userId = id;
  res.json({ ok: true });
});

app.post("/api/login", async (req, res) => {
  const id = await login(req.body.email, req.body.password);
  if (!id) return res.status(401).json({ error: "Wrong email or password" });
  req.session.userId = id;
  res.json({ ok: true });
});

app.get("/api/recipes", requireUser, async (req, res) => {
  const rows = await query("SELECT id, title, body FROM recipes WHERE user_id = $1 ORDER BY id DESC", [req.session.userId]);
  res.json(rows);
});

app.post("/api/recipes", async (req, res) => {
  const { userId, title, body } = req.body;
  const rows = await query("INSERT INTO recipes (user_id, title, body) VALUES ($1, $2, $3) RETURNING id", [userId, title, body]);
  res.json(rows[0]);
});

app.post("/api/suggest", async (req, res) => {
  const text = await suggestRecipe(req.body.ingredients);
  res.json({ text });
});

app.get("/api/recipes/search", requireUser, async (req, res) => {
  const rows = await query(`SELECT id, title FROM recipes WHERE user_id = $1 AND title ILIKE '%${req.query.q}%'`, [req.session.userId]);
  res.json(rows);
});

const upload = multer({ dest: "uploads/" });
app.post("/api/photos", requireUser, upload.single("photo"), async (req, res) => {
  await query("UPDATE recipes SET photo = $1 WHERE id = $2 AND user_id = $3", [req.file.filename, req.body.recipeId, req.session.userId]);
  res.json({ ok: true });
});

app.delete("/api/recipes/:id", requireUser, async (req, res) => {
  await query("DELETE FROM recipes WHERE id = $1", [req.params.id]);
  res.json({ ok: true });
});

app.use(express.static("client/dist"));

app.listen(3000, () => console.log("Recipe helper running on port 3000"));
