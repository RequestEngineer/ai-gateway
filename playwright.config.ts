import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  expect: { timeout: 8000 },
  use: {
    baseURL: "http://127.0.0.1:4310",
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "npm run test:serve",
      url: "http://127.0.0.1:4311/health",
      reuseExistingServer: false,
      timeout: 60000,
    },
    {
      command: "npm run dev:web -- --port 4310",
      url: "http://127.0.0.1:4310",
      env: { API_PROXY_TARGET: "http://127.0.0.1:4311" },
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
});
