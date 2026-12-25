import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import {
  ThemeProvider,
  type ThemePreference,
} from "@/components/theme-provider";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "AutoApply Fintech",
  description:
    "Double-entry ledger, accounts, approvals, and CRM financial sync sandbox.",
};

function parseThemeCookie(raw: string | undefined): ThemePreference {
  if (raw === "dark" || raw === "light" || raw === "system") {
    return raw;
  }
  // FD-006: Light Matte is the primary default theme.
  return "light";
}

export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  const cookieStore = await cookies();
  const initialPreference = parseThemeCookie(
    cookieStore.get("ft_theme")?.value,
  );
  const initialHtmlClass = initialPreference === "dark" ? "dark" : undefined;
  const htmlClassName = [
    inter.variable,
    jetbrainsMono.variable,
    initialHtmlClass,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <html lang="en" className={htmlClassName} suppressHydrationWarning>
      <body className="min-h-screen bg-canvas font-sans text-text-primary antialiased">
        <ThemeProvider initialPreference={initialPreference}>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
