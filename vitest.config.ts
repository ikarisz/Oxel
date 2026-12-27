import { defineConfig } from "vitest/config";

const perf = process.env.PERF === "1";

export default defineConfig({
  test: {
    // Timing checks run alone (pnpm test:perf) so parallel test files don't skew them.
    include: perf ? ["packages/*/test/**/*.perf.ts"] : ["packages/*/src/**/*.test.ts", "packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "apps/*/src/**/*.test.ts"],
    fileParallelism: !perf,
  },
});
