import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ChessLens — Learn to see the board",
  description: "A chess analysis and learning workspace for improving one move at a time.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
