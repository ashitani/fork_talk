import { expect, it, vi } from "vitest";

vi.stubEnv("FORK_TALK_CLAUDE", new URL("./fake-claude.mjs", import.meta.url).pathname);
const { looksRomaji, toJapanese } = await import("../server/romaji.ts");

it("ローマ字で打たれた日本語だけを見分ける", () => {
  for (const text of ["kakikaete kudasai", "hai", "kyou wa ii tenki desu ne", "tsukutte moraemasu ka", "kakikaetekudasai", "chotto matte", "nyaa"]) {
    expect(looksRomaji(text), text).toBe(true);
  }
  // 英語や、日本語が混ざったもの、URL・コードは直さない
  for (const text of ["hello world", "Please make it smaller", "i want to go", "kakikaete 下さい", "https://example.com", "npm test", "", "   ", "foo_bar()"]) {
    expect(looksRomaji(text), text).toBe(false);
  }
});

it("表にある文は日本語にし、日本語でないと判断された文はもとのまま返す", async () => {
  expect(await toJapanese("kakikaete kudasai")).toBe("書き換えてください");
  expect(await toJapanese("hai")).toBe("はい");
  // 判定で落ちたものは、AI を呼ばずにそのまま
  expect(await toJapanese("hello world")).toBe("hello world");
  // AI が日本語でないと答えたら、もとのまま
  expect(await toJapanese("kyou wa ii tenki desu ne")).toBe("kyou wa ii tenki desu ne");
});
