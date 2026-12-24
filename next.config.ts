import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// Security headers applied to every response. Next.js still needs inline
// scripts for hydration, so script-src keeps 'unsafe-inline' (no third-party
// script origins are allowed). Tighten with nonces if you add a CDN/proxy.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }] : []),
];

// Hosts allowed to submit forms (Server Actions). Behind a reverse proxy or a custom
// domain that doesn't forward the public host, sign-in is otherwise rejected as a
// cross-site request. APP_URL is always included; add more with ALLOWED_ORIGINS
// (comma-separated, e.g. "care.example.com,app.example.com").
function allowedOrigins() {
  const hosts = new Set<string>();
  for (const raw of [process.env.APP_URL ?? "", ...(process.env.ALLOWED_ORIGINS ?? "").split(",")]) {
    const v = raw.trim();
    if (!v) continue;
    try {
      hosts.add(new URL(v.includes("://") ? v : `https://${v}`).host);
    } catch {
      // ignore malformed entries
    }
  }
  return [...hosts];
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["pdfkit", "pg", "web-push", "nodemailer"],
  experimental: {
    serverActions: { bodySizeLimit: "2mb", allowedOrigins: allowedOrigins() },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      { source: "/api/(.*)", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
};

export default nextConfig;
