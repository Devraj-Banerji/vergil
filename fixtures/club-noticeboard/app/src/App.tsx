import { useEffect, useState } from "react";
import { onAuthStateChanged, signInWithPopup, signOut, type User } from "firebase/auth";
import { auth, google } from "./firebase";
import Board from "./Board";

export default function App() {
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => onAuthStateChanged(auth, setUser), []);

  return (
    <div className="app">
      <header>
        <h1>Riverside Runners</h1>
        {user ? (
          <button onClick={() => signOut(auth)}>Sign out {user.displayName}</button>
        ) : (
          <button onClick={() => signInWithPopup(auth, google)}>Sign in with Google</button>
        )}
      </header>
      <Board user={user} />
    </div>
  );
}
