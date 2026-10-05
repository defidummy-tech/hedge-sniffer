import type { Metadata, Viewport } from "next";

// A distinct title matters beyond cosmetics: the launcher finds this window by its
// caption in order to pin it always-on-top, and the main dashboard's title would
// match the wrong window.
export const metadata: Metadata = {
  title: "Portfolio Widget",
  description: "Glanceable net worth, today's move and the last 30 days.",
  manifest: "/portfolio/widget/manifest.webmanifest",
  appleWebApp: {
    capable: true,          // iOS: launch from the home screen without Safari chrome
    title: "Portfolio",
    statusBarStyle: "black-translucent",
  },
  formatDetection: { telephone: false, date: false, address: false, email: false },
  // iOS does not read icons from the manifest; it wants apple-touch-icon.
  icons: {
    icon: [{ url: "/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#0b0f17",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  // Phones inset the status bar and home indicator; without this the content
  // renders underneath them.
  viewportFit: "cover",
};

export default function WidgetLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
