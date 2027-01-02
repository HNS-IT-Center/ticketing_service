import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Toaster } from "react-hot-toast";
import { Geist } from "next/font/google";
import { cn } from "@/lib/utils";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from '@vercel/speed-insights/next';
import StaleDeployNotice from "@/components/app/StaleDeployNotice";
import { Suspense } from "react";
import { NavTracker } from "@/components/app/NavTracker";
import { currentBuildId } from "@/lib/build-id";
import { ThemeProvider } from "@/components/theme/ThemeProvider";

const geist = Geist({subsets:['latin'],variable:'--font-sans'});

// Icons come from the brand kit (hns-ticketing-service-brand/favicon): Next
// picks up app/favicon.ico, app/icon.svg and app/apple-icon.png by file
// convention; the Android icons and the manifest are served from public/.
export const metadata: Metadata = {
  title: "HNS Service Center — Service Ticket Management",
  description:
    "Manage your computer service requests, warranty claims, upgrades, and PC builds with ease.",
  manifest: "/site.webmanifest",
};

export const viewport: Viewport = {
  themeColor: "#1A4CA1",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // next-themes sets the "dark" class on <html> before React hydrates.
    <html lang="en" className={cn("font-sans", geist.variable)} suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:ital,opsz,wght@0,14..32,300..800;1,14..32,300..800&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <ThemeProvider>
        {children}
        {/* Remembers the list (and its filters) each "Kembali" goes back to. */}
        <Suspense fallback={null}>
          <NavTracker />
        </Suspense>
        {/* Explains, and offers a reload, when this page is older than the server. */}
        <StaleDeployNotice build={currentBuildId()} />
        <Toaster
          position="top-right"
          toastOptions={{
            duration: 3000,
            style: {
              background: "var(--popover)",
              color: "var(--popover-foreground)",
              borderRadius: "0.75rem",
              border: "1px solid var(--border)",
              boxShadow: "var(--shadow-lg)",
              fontSize: "0.9375rem",
              padding: "0.75rem 1rem",
            },
            success: {
              iconTheme: { primary: "var(--primary)", secondary: "var(--primary-foreground)" },
            },
            error: {
              // Long enough to read: some say what to check before trying again.
              duration: 8000,
              iconTheme: { primary: "var(--destructive)", secondary: "var(--destructive-foreground)" },
            },
          }}
        />
        </ThemeProvider>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
