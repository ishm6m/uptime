import type { Metadata } from "next";
import { Archivo, Geist_Mono, Hanken_Grotesk } from "next/font/google";
import { connection } from "next/server";
import "./globals.css";

// All under the SIL Open Font License; downloaded at build time and served from this server.
const sans = Hanken_Grotesk({ variable: "--font-sans", subsets: ["latin"] });
const display = Archivo({ variable: "--font-display", subsets: ["latin"], axes: ["wdth"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Uptime — your AI-built software, looked after", template: "%s · Uptime" },
  description:
    "Open-source maintenance for apps built with AI coding agents. Connect Sentry, Vercel and GitHub; get evidence-based diagnoses, fix packets for Claude Code and Codex, and verified fixes.",
  metadataBase: new URL(process.env.UPTIME_PUBLIC_URL ?? "http://localhost:3000"),
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection(); // render every page per request, so its scripts get the CSP nonce (proxy.ts)
  return (
    <html lang="en" className={`${sans.variable} ${display.variable} ${geistMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
