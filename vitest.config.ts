import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@contracts/v1": path.resolve(__dirname, "./contracts/v1"),
    },
  },
  test: {
    environment: "node",
    include: [
      "tests/unit/**/*.test.ts",
      "tests/contract/**/*.test.ts",
      "tests/parity/**/*.test.ts",
      "tests/integration/**/*.test.ts",
    ],
    passWithNoTests: false,
  },
});
