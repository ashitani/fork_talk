import react from "@vitejs/plugin-react";
import { tmpdir } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5173, proxy: { "/api": "http://127.0.0.1:5174" } },
  // 偽の claude を何度も起動するので、混んでいるときに備えて長めに待つ
  test: { include: ["tests/**/*.test.ts"], testTimeout: 20_000, env: { FORK_TALK_CLAUDE_LOGS: `${tmpdir()}/fork-talk-logs-unit-${process.pid}`, FORK_TALK_PROJECTS: `${tmpdir()}/fork-talk-projects-unit-${process.pid}`, FORK_TALK_OPEN: "true", FORK_TALK_CLAUDE: `${import.meta.dirname}/tests/fake-claude.mjs`, PORT: "9" } },
});
