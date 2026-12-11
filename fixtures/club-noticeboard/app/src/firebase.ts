import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "{{FAKE:firebase_web}}",
  authDomain: "riverside-runners-club.firebaseapp.com",
  projectId: "riverside-runners-club",
  storageBucket: "riverside-runners-club.appspot.com",
  messagingSenderId: "804512339027",
  appId: "1:804512339027:web:5f2c8e91ab34d7c0",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const google = new GoogleAuthProvider();
export const db = getFirestore(app);
