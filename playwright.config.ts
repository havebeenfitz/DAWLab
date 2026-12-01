import { defineConfig } from "@playwright/test";

// UI tests: real components in Chromium against a small harness (e2e/harness).
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: "http://localhost:5199",
    viewport: { width: 1440, height: 860 },
    trace: "off",
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  webServer: {
    command: "npx vite --config e2e/harness/vite.config.ts",
    url: "http://localhost:5199",
    reuseExistingServer: !process.env.CI,
  },
});
