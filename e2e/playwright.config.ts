import { defineConfig } from "@playwright/test";

// inside.sh starts the servers: run this through run.sh.
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  // One database and one worker process: one test at a time.
  workers: 1,
  // No retries: a flaky test should be seen, not hidden.
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: { baseURL: "http://localhost:3000", actionTimeout: 15_000, trace: "retain-on-failure" },
  projects: [
    { name: "phone", use: { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true } },
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
  ],
});
