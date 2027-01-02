import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Claude Code は、この案内で読むファイルを絞る。古いと、かえって探し回ることになる
it("開発の文書の案内に、サーバーと画面のファイルが過不足なく載っている", () => {
  const files = ["server", "src"].flatMap((d) => readdirSync(d, { recursive: true, encoding: "utf8" }).map((f) => `${d}/${f}`))
    .filter((f) => /\.(tsx?|mjs|css)$/.test(f) && !f.endsWith(".d.ts"));
  const listed = [...readFileSync("docs/development.md", "utf8").matchAll(/`((?:server|src)\/[^`]+\.\w+)`/g)].map((m) => m[1]);
  expect([...new Set(listed)].sort()).toEqual(files.sort());
});
