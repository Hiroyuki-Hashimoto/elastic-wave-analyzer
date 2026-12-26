import { defineConfig } from "vitest/config";

export default defineConfig({
  // Dedicated Vitest config avoids running VitePWA during unit tests.
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
