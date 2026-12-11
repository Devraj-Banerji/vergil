import { useEffect, useState } from "react";
import { addDoc, collection, onSnapshot, orderBy, query, serverTimestamp } from "firebase/firestore";
import type { User } from "firebase/auth";
import { db } from "./firebase";

type Notice = { id: string; title: string; body: string; author: string };

export default function Board({ user }: { user: User | null }) {
  const [notices, setNotices] = useState<Notice[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  useEffect(() => {
    const q = query(collection(db, "notices"), orderBy("createdAt", "desc"));
    return onSnapshot(q, (snap) => setNotices(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Notice, "id">) }))));
  }, []);

  async function post(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    await addDoc(collection(db, "notices"), { title, body, author: user.displayName, uid: user.uid, createdAt: serverTimestamp() });
    setTitle("");
    setBody("");
  }

  return (
    <main>
      {user && (
        <form onSubmit={post} className="new-notice">
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" required />
          <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="What's happening?" required />
          <button>Post notice</button>
        </form>
      )}
      {notices.map((n) => (
        <article key={n.id} className="notice">
          <h2>{n.title}</h2>
          <p dangerouslySetInnerHTML={{ __html: n.body }} />
          <small>Posted by {n.author}</small>
        </article>
      ))}
    </main>
  );
}
