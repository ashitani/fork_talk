import { expect, test } from "@playwright/test";
import { idle, press, problems } from "./helpers.ts";

test("下部シートを開いても、選んだノードが見えている", async ({ page }) => {
  await page.goto("/");
  await press(page, "すべて");
  await page.screenshot({ path: "test-results/shots/iphone-閉.png" });
  const card = page.locator('[data-node="2"] .card');
  await card.tap();
  await idle(page);
  await expect(page.getByLabel("メッセージ")).toBeInViewport({ ratio: 1 });
  const map = (await page.locator(".map").boundingBox())!;
  const c = (await card.boundingBox())!;
  expect(c.y).toBeGreaterThanOrEqual(map.y - 1);
  expect(c.y + c.height).toBeLessThanOrEqual(map.y + map.height + 1);
  // 章の名前は画面内に留まる
  await page.screenshot({ path: "test-results/shots/iphone-シート.png" });
  await page.getByRole("button", { name: "パネルを閉じる" }).tap();
  await expect(page.getByLabel("メッセージ")).toBeHidden();
  await idle(page);
  expect((await page.locator(".frame-label").first().boundingBox())!.x).toBeGreaterThanOrEqual(0);
  expect(await problems(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("2本指のピンチで拡大する", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("count")).toHaveText("ノード 4/17");
  await page.locator(".map").evaluate(async (el) => {
    const r = el.getBoundingClientRect();
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    el.setPointerCapture = () => {};
    const fire = (type: string, id: number, d: number) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: x, clientY: y + d, bubbles: true, button: 0 }));
    fire("pointerdown", 1, -40); fire("pointerdown", 2, 40);
    for (let d = 40; d <= 130; d += 6) { fire("pointermove", 1, -d); fire("pointermove", 2, d); await new Promise(requestAnimationFrame); }
    fire("pointerup", 1, -130); fire("pointerup", 2, 130);
  });
  await idle(page);
  await expect(page.getByRole("button", { name: "200%" })).toBeVisible();
  await expect(page.getByTestId("count")).toHaveText("ノード 4/17");
});
