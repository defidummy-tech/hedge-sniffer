import type { Metadata } from "next";

// A distinct title matters beyond cosmetics: the launcher finds this window by its
// caption in order to pin it always-on-top, and the main dashboard's title would
// match the wrong window.
export const metadata: Metadata = {
  title: "Portfolio Widget",
  description: "Glanceable net worth, today's move and the last 30 days.",
};

export default function WidgetLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
