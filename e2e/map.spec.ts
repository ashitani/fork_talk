import { expect, test } from "@playwright/test";
import { idle, press, problems } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("count")).toHaveText("ノード 4/17");
});

for (const dir of ["樹形", "一覧", "横"]) {
  test(`${dir}：各粒度で重なりも欠けもない`, async ({ page }, info) => {
    await press(page, dir);
    for (const [name, count] of [["遠景", 4], ["中景", 17], ["近景", 17]] as const) {
      await press(page, name);
      await expect(page.getByTestId("count")).toHaveText(`ノード ${count}/17`);
      expect(await problems(page), name).toEqual([]);
      if (dir !== "横" && !info.project.name.includes("iphone")) {
        // 拡大しても、章の枠が地図の左右からはみ出さない
        const over = await page.evaluate(() => {
          const map = document.querySelector(".map")!.getBoundingClientRect();
          return [...document.querySelectorAll(".world .frame, .world .card")].map((el) => el.getBoundingClientRect()).filter((r) => r.left < map.left || r.right > map.right).length;
        });
        expect(over, name).toBe(0);
      }
      await page.screenshot({ path: `test-results/shots/${info.project.name}-${dir}-${name}.png` });
    }
    await press(page, "全体");
    expect(await problems(page)).toEqual([]);
  });
}

test("ノードを押すと画面の中央へ来る", async ({ page }) => {
  await press(page, "中景");
  const card = page.locator('[data-node="2"] .card');
  await card.click();
  await page.waitForTimeout(80);
  await idle(page);
  await expect(card).toHaveClass(/focused/);
  await expect(card).toBeInViewport({ ratio: 0.9 });
});

test("ホイールでは手元のノードが動かずに展開する", async ({ page, isMobile }) => {
  test.skip(isMobile, "ホイールなし");
  const card = page.locator('[data-node="9"]');
  const mid = async () => { const b = (await card.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  const before = await mid();
  await page.mouse.move(before[0], before[1]);
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -60); await page.waitForTimeout(16); }
  await page.waitForTimeout(250);
  await idle(page);
  await expect(page.getByTestId("count")).toHaveText("ノード 17/17");
  const after = await mid();
  expect(Math.hypot(after[0] - before[0], after[1] - before[1])).toBeLessThan(2);
  expect(await problems(page)).toEqual([]);
});

test("開いた直後にホイールを回しても、手元のノードが中心になる", async ({ page, isMobile }) => {
  test.skip(isMobile, "ホイールなし");
  // 読み込みからの経過時間を、開いた直後に見せかける
  await page.addInitScript(() => { const now = performance.now.bind(performance); const t0 = now(); performance.now = () => (now() - t0) / 20; });
  await page.reload();
  const node = page.locator('[data-node="9"]');
  const a = (await node.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(600);
  const b = (await node.boundingBox())!;
  expect(Math.abs(b.y + b.height / 2 - a.y - a.height / 2)).toBeLessThan(3);
});

test("ドラッグすると、余白でもカードの上でも地図だけが動く", async ({ page, isMobile }) => {
  test.skip(isMobile, "マウスなし");
  await press(page, "中景");
  const at = async (id: number) => (await page.locator(`[data-node="${id}"]`).boundingBox())!;
  const drag = async (x: number, y: number) => {
    const before = [await at(1), await at(2)];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y + 40, { steps: 5 });
    await page.mouse.up();
    const after = [await at(1), await at(2)];
    expect(after.map((b, i) => [Math.round(b.x - before[i].x), Math.round(b.y - before[i].y)])).toEqual([[80, 40], [80, 40]]);
  };
  await drag(60, 560);
  const card = await at(1);
  await drag(card.x + card.width / 2, card.y + card.height / 2);
  await expect(page.locator(".focused")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeDisabled();
});
