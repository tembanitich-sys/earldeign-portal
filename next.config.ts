import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  serverExternalPackages: ["@node-rs/argon2", "@react-pdf/renderer"],
  // PDF fonts are read from disk at runtime, so make sure they ship with the serverless function.
  // pdfkit loads its built-in fonts (Helvetica etc.) through a "#standard-fonts" import map that the
  // file tracer cannot follow, so those files and its data are listed here explicitly.
  outputFileTracingIncludes: (() => {
    const pdfFiles = [
      "./node_modules/@fontsource/inter/files/inter-latin-*-normal.woff",
      "./node_modules/pdfkit/package.json",
      "./node_modules/pdfkit/js/pdfkit.js",
      "./node_modules/pdfkit/js/standard-fonts/**/*",
      "./node_modules/pdfkit/js/data/**/*",
    ];
    // The PDF route, and JV pages whose actions email PDFs (e.g. Email invoice).
    return { "/api/pdf/**": pdfFiles, "/j/**": pdfFiles };
  })(),

  experimental: { serverActions: { bodySizeLimit: "12mb" } },
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
      ],
    }];
  },
};

export default nextConfig;
