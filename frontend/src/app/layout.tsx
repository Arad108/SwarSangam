import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import "@fontsource-variable/inter";
import "@fontsource-variable/noto-sans-devanagari";
import "@fontsource/tiro-devanagari-hindi";
import "./globals.css";

import { HealthBanner } from "@/components/HealthBanner";

export const metadata: Metadata = {
  title: "SwarSangam",
  description: "Sing together, in step with the original music.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <div className="mx-auto flex max-w-6xl flex-col px-6 pb-20">
          <header className="flex items-baseline gap-3 py-6">
            <Link href="/" className="font-display text-3xl tracking-wide">
              स्वरसंगम
            </Link>
            <span className="text-muted text-xs uppercase tracking-[0.35em]">SwarSangam</span>
          </header>
          <HealthBanner />
          <main>{children}</main>
        </div>
      </body>
    </html>
  );
}
