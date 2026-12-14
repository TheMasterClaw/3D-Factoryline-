import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: { unoptimized: true },
  poweredByHeader: false,
  // Blender jobs upload these into each sandbox at runtime.
  outputFileTracingIncludes: {
    "/api/blender/jobs": ["./scripts/blender/*.py", "./scripts/blender-job/*", "./BLENDER_OPS.md", "./public/models/wren-under-test.glb"],
  },
};

export default nextConfig;
