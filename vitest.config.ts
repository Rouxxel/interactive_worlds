import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    exclude: ["node_modules/**", "dist/**", "tests/e2e/**"],
    // Vitest stubs CSS to "" (even `?raw`); the theme tests read these files as text (src/themes/themes.test.tsx).
    css: { include: [/\/src\/(index|themes\/[^/]+)\.css/] },
    projects: [
      {
        extends: true,
        test: {
          name: "dom",
          include: ["src/**/*.test.tsx"],
          environment: "jsdom",
        },
      },
      {
        extends: true,
        test: {
          name: "node",
          include: ["src/**/*.test.ts", "tools/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
  },
});
