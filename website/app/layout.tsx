import type { Metadata } from "next";
import { Archivo, Geist_Mono, Hanken_Grotesk } from "next/font/google";
import "@/app/globals.css";

const sans = Hanken_Grotesk({ variable: "--font-sans", subsets: ["latin"] });
const display = Archivo({ variable: "--font-display", subsets: ["latin"], axes: ["wdth"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const description =
  "Free, open-source maintenance for apps built with AI coding agents. Self-host it, connect Sentry, Vercel and GitHub, and get evidence-based diagnoses and verified fixes.";

export const metadata: Metadata = {
  title: { default: "Uptime: self-hosted maintenance for AI-built apps", template: "%s · Uptime" },
  description,
  metadataBase: new URL("https://uptime.ishmam.im"),
  openGraph: { title: "Uptime", description, type: "website", url: "/" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${display.variable} ${geistMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
