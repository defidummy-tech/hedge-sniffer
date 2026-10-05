// Web app manifest for the widget, so "Add to Home Screen" produces a real
// standalone app rather than a browser bookmark — own icon, no address bar.
//
// Icons are pre-rendered PNGs from scripts/make-icons.mjs rather than Next's
// ImageResponse: @vercel/og builds an invalid file:// URL for its bundled font on
// Windows and takes the whole request down with it.

export const dynamic = "force-static";

export function GET() {
  return Response.json({
    name: "Portfolio Widget",
    short_name: "Portfolio",
    description: "Net worth, today's move and the last 30 days.",
    start_url: "/portfolio/widget",
    scope: "/portfolio/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0b0f17",
    theme_color: "#0b0f17",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  }, { headers: { "content-type": "application/manifest+json" } });
}
