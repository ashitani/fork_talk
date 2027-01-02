import { expect, it } from "vitest";
import "./helpers.ts";
import { ModelId, modelList, resolved } from "../server/models.ts";

it("使えるモデルを Claude Code に聞き、呼び名がいま指すモデルも分かる", async () => {
  expect(resolved("sonnet")).toBe("sonnet");
  const { standard, models } = await modelList();
  expect(standard).toBe("Opus 5.6");
  expect(models.map((m) => m.id)).toEqual(["opus", "sonnet", "haiku", "claude-opus-5-5"]);
  expect(models.filter((m) => m.old).map((m) => m.name)).toEqual(["Opus 5.5"]);
  expect(resolved("sonnet")).toBe("claude-sonnet-5-6");
});

it("起動のオプションに見える名前は受け付けない", () => {
  expect(ModelId.safeParse("opus[1m]").success).toBe(true);
  for (const bad of ["--verbose", "", "a b"]) expect(ModelId.safeParse(bad).success).toBe(false);
});
