import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 3,
  timeout: 40_000,
  expect: { timeout: 15_000 },
  use: { baseURL: "http://127.0.0.1:5199" },
  // DB を書き換えるテストは、ブラウザごとに別のサーバーを使う。Claude は決まった答えを返す偽物に替える
  webServer: [5199, 5198, 5197, 5196, 5195, 5194, 5193, 5192].map((port) => ({
    command: `PORT=${port} NODE_ENV=production FORK_TALK_DB=:memory: FORK_TALK_RULES=${import.meta.dirname}/test-results/rules-${port}-${process.pid}.md FORK_TALK_PROJECTS=${import.meta.dirname}/test-results/projects-${port}-${process.pid} FORK_TALK_CLAUDE_LOGS=${import.meta.dirname}/test-results/no-logs FORK_TALK_OPEN=true FORK_TALK_CLAUDE=${import.meta.dirname}/tests/fake-claude.mjs npx tsx ${port === 5194 ? "server/index.ts" : "tests/serve.ts"}`,
    url: `http://127.0.0.1:${port}/api/state`,
    reuseExistingServer: false,
  })),
  projects: [
    { name: "first", testMatch: "first.spec.ts", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, baseURL: "http://127.0.0.1:5194" } },
    { name: "chromium", testMatch: "map.spec.ts", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "webkit", testMatch: "map.spec.ts", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
    { name: "iphone", testMatch: ["map.spec.ts", "mobile.spec.ts"], use: { ...devices["iPhone 15"] } },
    { name: "edit-chromium", testMatch: "edit.spec.ts", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, baseURL: "http://127.0.0.1:5198" } },
    { name: "edit-webkit", testMatch: "edit.spec.ts", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 }, baseURL: "http://127.0.0.1:5197" } },
    { name: "ai-chromium", testMatch: "ai.spec.ts", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, baseURL: "http://127.0.0.1:5196" } },
    { name: "ai-webkit", testMatch: "ai.spec.ts", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 }, baseURL: "http://127.0.0.1:5195" } },
    { name: "work-chromium", testMatch: "work.spec.ts", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, baseURL: "http://127.0.0.1:5193" } },
    { name: "work-webkit", testMatch: "work.spec.ts", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 }, baseURL: "http://127.0.0.1:5192" } },
  ],
});
