import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: ".",
  outputDir: "../test-results",
  globalSetup: "./build.ts",
  reporter: [["list"], ["./median-reporter.ts"]],
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  // Tests mostly wait, so a CI machine can run one per core
  workers: process.env.CI ? 4 : undefined,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: { actionTimeout: 10_000 }
})
