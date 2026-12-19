import type { NextConfig } from "next";

const config: NextConfig = {
  // PGlite and the Postgres driver run only on the server; keep them out of the bundler.
  serverExternalPackages: ["@electric-sql/pglite", "postgres", "@huggingface/transformers", "onnxruntime-node"],
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/(.*)",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
      ],
    }];
  },
};

export default config;
