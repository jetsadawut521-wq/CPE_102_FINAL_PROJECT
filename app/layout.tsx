import type { Metadata } from "next";
import "./globals.css";
import "../components/formation-projects.css";

export const metadata: Metadata = {
  title: "Muverse",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
