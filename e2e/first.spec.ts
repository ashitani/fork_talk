import { expect, test } from "@playwright/test";

test("初めて起動した画面は空で、最初のノードから始められる", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByTestId("count")).toHaveText("ノード 0/0");
  await expect(page.getByLabel("マップ", { exact: true }).locator("option")).toHaveText(["はじめてのマップ（0）"]);
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeDisabled();
  await page.screenshot({ path: `test-results/shots/${info.project.name}-初回.png` });
  await page.getByRole("button", { name: "最初のノードを追加" }).click();
  await page.getByLabel("見出し", { exact: true }).fill("考えたいこと");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.getByTestId("count")).toHaveText("ノード 1/1");
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.getByTestId("count")).toHaveText("ノード 0/0");
  expect(errors).toEqual([]);
});
