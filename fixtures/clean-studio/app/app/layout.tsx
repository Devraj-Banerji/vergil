import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Stillwater Yoga",
  description: "Classes for every body, every day.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <Link href="/">Stillwater Yoga</Link>
          <nav>
            <Link href="/timetable">Timetable</Link>
            <Link href="/account">My account</Link>
          </nav>
        </header>
        {children}
      </body>
    </html>
  );
}
