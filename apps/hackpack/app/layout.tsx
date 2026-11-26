import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Hackpack — your hackathon submission kit",
  description: "Turn a short project description into a README, a 90-second demo script and a submission blurb.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
