import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A self-contained server for `npx modelroute` and Docker.
  output: process.env.VERCEL ? undefined : "standalone",
  poweredByHeader: false,
  // Loads its WebAssembly file from disk, which bundling would break.
  serverExternalPackages: ["quickjs-emscripten"],
  // Bundled, so the published package does not have to install it.
  transpilePackages: ["pg"],
  // No page uses next/image, so the image endpoint does no work.
  images: { unoptimized: true },
  // The sandbox worker loads these at run time, where tracing cannot see them.
  outputFileTracingIncludes: {
    "/api/**": [
      "./node_modules/quickjs-emscripten/{package.json,dist/**/*}",
      "./node_modules/quickjs-emscripten-core/{package.json,dist/**/*}",
      "./node_modules/@jitl/quickjs-ffi-types/{package.json,dist/**/*}",
      "./node_modules/@jitl/quickjs-wasmfile-*/{package.json,dist/**/*}",
    ],
  },
  outputFileTracingExcludes: { "/*": ["./.modelroute/**/*"] },
  async rewrites() {
    // OpenAI clients expect the API under /v1.
    return [{ source: "/v1/:path*", destination: "/api/v1/:path*" }];
  },
  async redirects() {
    return [
      { source: "/dashboard/eval", destination: "/dashboard/nightshift", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
