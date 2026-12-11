import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Thread & Clay",
  description: "Handmade ceramics and textiles from a small studio.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="shop-header">
          <Link href="/">Thread &amp; Clay</Link>
          <nav>
            <Link href="/cart">Basket</Link>
            <Link href="/orders">My orders</Link>
            <Link href="/login">Sign in</Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
