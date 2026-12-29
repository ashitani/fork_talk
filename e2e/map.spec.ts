import { expect, test } from "@playwright/test";
import { idle, press, problems } from "./helpers.ts";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("count")).toHaveText("ノード 2/17");
});

for (const dir of ["樹形", "一覧", "横"]) {
  test(`${dir}：各粒度で重なりも欠けもない`, async ({ page }, info) => {
    await press(page, dir);
    for (const [name, count] of [["大枠", 4], ["流れ", 11], ["すべて", 17]] as const) {
      await press(page, name);
      await expect(page.getByTestId("count")).toHaveText(`ノード ${count}/17`);
      expect(await problems(page), name).toEqual([]);
      if (dir !== "横" && !info.project.name.includes("iphone")) {
        // 拡大しても、カードが地図の左右からはみ出さない
        const over = await page.evaluate(() => {
          const map = document.querySelector(".map")!.getBoundingClientRect();
          return [...document.querySelectorAll(".world .card")].map((el) => el.getBoundingClientRect()).filter((r) => r.left < map.left || r.right > map.right).length;
        });
        expect(over, name).toBe(0);
      }
      await page.screenshot({ path: `test-results/shots/${info.project.name}-${dir}-${name}.png` });
    }
    await press(page, "全体");
    // 全部のノードが地図の中に入る
    const map = (await page.locator(".map").boundingBox())!;
    for (const c of await page.locator(".world .card").all()) {
      const b = (await c.boundingBox())!;
      expect(b.x >= map.x && b.y >= map.y && b.x + b.width <= map.x + map.width && b.y + b.height <= map.y + map.height).toBe(true);
    }
    expect(await problems(page)).toEqual([]);
  });
}

test("ノードを押すと画面の中央へ来る", async ({ page }) => {
  await press(page, "すべて");
  const card = page.locator('[data-node="2"] .card');
  await card.click();
  await page.waitForTimeout(80);
  await idle(page);
  await expect(card).toHaveClass(/focused/);
  await expect(card).toBeInViewport({ ratio: 0.9 });
});

test("ピンチでは出ているノードは変わらず、手元の一点を中心に拡大・縮小する", async ({ page, isMobile }) => {
  test.skip(isMobile, "トラックパッドなし");
  await press(page, "すべて");
  const at = async (id: number) => (await page.locator(`[data-node="${id}"]`).boundingBox())!;
  const a = await at(2);
  const other = await at(1);
  const [x, y] = [a.x + a.width / 2, a.y + a.height / 2];
  await page.mouse.move(x, y);
  // トラックパッドのピンチは ctrl つきのホイールとして届く
  const pinch = async (d: number) => {
    await page.keyboard.down("Control");
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, d);
    await page.keyboard.up("Control");
    await page.waitForTimeout(150);
  };
  await pinch(10);
  const b = await at(2);
  expect(b.width / a.width).toBeCloseTo(Math.exp(-0.6), 2);
  expect(Math.hypot(b.x + b.width / 2 - x, b.y + b.height / 2 - y)).toBeLessThan(2);
  expect((await at(1)).height / other.height).toBeCloseTo(Math.exp(-0.6), 2);
  await expect(page.getByTestId("count")).toHaveText("ノード 17/17");
  await expect(page.getByRole("button", { name: "すべて" })).toHaveAttribute("aria-pressed", "true");
  expect(await problems(page)).toEqual([]);
  // 抽象度を変えても、大きさはそのまま
  await expect(page.getByRole("button", { name: "55%" })).toBeVisible();
  await press(page, "流れ");
  await expect(page.getByTestId("count")).toHaveText("ノード 11/17");
  await press(page, "55%");
  await expect(page.getByRole("button", { name: "100%" })).toBeVisible();
  await press(page, "拡大");
  await expect(page.getByRole("button", { name: "125%" })).toBeVisible();
  await press(page, "縮小");
  await expect(page.getByRole("button", { name: "100%" })).toBeVisible();
});

test("スクロールでは地図が動くだけで、端で止まる", async ({ page, isMobile }) => {
  test.skip(isMobile, "ホイールなし");
  await press(page, "すべて");
  const at = async (id: number) => (await page.locator(`[data-node="${id}"]`).boundingBox())!;
  const map = (await page.locator(".map").boundingBox())!;
  await page.mouse.move(map.x + 300, map.y + 400);
  const a = await at(1);
  await page.mouse.wheel(0, 200);
  await expect.poll(async () => Math.round((await at(1)).y - a.y)).toBe(-200);
  const b = await at(1);
  expect([b.x, b.width, b.height]).toEqual([a.x, a.width, a.height]);
  await expect(page.getByRole("button", { name: "すべて" })).toHaveAttribute("aria-pressed", "true");
  // 下の端まで行くと止まり、最後のノードは見えたまま
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 1000);
  await page.waitForTimeout(200);
  const end = await at(13);
  expect(end.y + end.height).toBeLessThanOrEqual(map.y + map.height);
  expect(end.y).toBeGreaterThan(map.y + map.height / 2);
  // 粒度のボタンを押しても、元の場所へ跳ばずにいま見ている所が残る
  await press(page, "すべて");
  await expect(page.locator('[data-node="1"]')).not.toBeInViewport();
  await expect(page.locator('[data-node="11"]')).toBeInViewport();
  await page.mouse.move(map.x + 300, map.y + 400);
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -1000);
  await expect.poll(async () => (await at(1)).y).toBeGreaterThan(map.y);
  expect((await at(1)).y).toBeLessThan(map.y + 150);
});

test("ドラッグすると、余白でもカードの上でも地図だけが動く", async ({ page, isMobile }) => {
  test.skip(isMobile, "マウスなし");
  await press(page, "すべて");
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

test("パネルの幅を変えられ、地図は収まり直し、幅は残る", async ({ page, isMobile }, info) => {
  test.skip(isMobile, "下部シート");
  await press(page, "すべて");
  const panel = page.locator(".panel");
  const width = async () => (await panel.boundingBox())!.width;
  const grip = page.getByRole("separator", { name: "パネルの幅" });
  const drag = async (dx: number) => {
    const g = (await grip.boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + 300);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2 + dx, g.y + 300, { steps: 5 });
    await page.mouse.up();
    await idle(page);
  };
  // 見ている場所は上下に跳ばない
  const map = (await page.locator(".map").boundingBox())!;
  await page.mouse.move(map.x + 300, map.y + 400);
  for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 1000);
  await expect(page.locator('[data-node="11"]')).toBeInViewport();
  await drag(-200);
  expect(await width()).toBe(580);
  await expect(page.locator('[data-node="11"]')).toBeInViewport();
  expect(await problems(page)).toEqual([]);
  const over = await page.evaluate(() => {
    const r = document.querySelector(".map")!.getBoundingClientRect();
    return [...document.querySelectorAll(".world .card")].map((e) => e.getBoundingClientRect()).filter((b) => b.left < r.left || b.right > r.right).length;
  });
  expect(over).toBe(0);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-パネル幅.png` });
  await page.reload();
  expect(await width()).toBe(580);
  // 広げきっても地図は残り、狭めきっても使える幅が残る
  await drag(-900);
  expect(await width()).toBe(1440 - 420);
  await drag(1000);
  expect(await width()).toBe(300);
  await grip.dblclick();
  expect(await width()).toBe(380);
});

test("子が複数あるノードは束ねて見せ、押すと1段だけ開く。閉じて、読み込み直しても残る", async ({ page }, info) => {
  const count = page.getByTestId("count");
  const shot = (name: string) => page.screenshot({ path: `test-results/shots/${info.project.name}-開閉-${name}.png` });
  const node = (id: number) => page.locator(`[data-node="${id}"]`);
  await expect(node(2).locator(".sheet")).toHaveCount(2);
  await expect(node(1).locator(".sheet")).toHaveCount(0);
  await expect(page.locator(".frame")).toHaveCount(0);
  await shot("閉");
  await node(2).locator(".card").click();
  await idle(page);
  await expect(count).toHaveText("ノード 11/17");
  await expect(node(2).locator(".sheet")).toHaveCount(0);
  await expect(node(8).locator(".sheet")).toHaveCount(2);
  await expect(node(9)).toHaveCount(0);
  expect(await problems(page)).toEqual([]);
  await shot("1段");
  // 開いているノードは、押しても選ぶだけ
  await node(2).locator(".card").click();
  await idle(page);
  await expect(count).toHaveText("ノード 11/17");
  await page.reload();
  await expect(count).toHaveText("ノード 11/17");
  // 閉じても、押したノードは画面上で動かない
  const at = async () => { const b = (await node(2).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  await idle(page);
  const before = await at();
  await node(2).getByRole("button", { name: /を閉じる/ }).click();
  await idle(page);
  await expect(count).toHaveText("ノード 2/17");
  const after = await at();
  expect(Math.hypot(after[0] - before[0], after[1] - before[1])).toBeLessThan(2);
  await press(page, "全部開く");
  await expect(count).toHaveText("ノード 17/17");
  await expect(page.locator(".sheet")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "すべて", exact: true })).toHaveAttribute("aria-pressed", "true");
  await press(page, "全部閉じる");
  await expect(count).toHaveText("ノード 2/17");
});

test("選んだ子孫がいるまま閉じると、そこまでの道すじだけが残る", async ({ page, isMobile }, info) => {
  test.skip(isMobile, "シートがボタンに重なる");
  const count = page.getByTestId("count");
  const node = (id: number) => page.locator(`[data-node="${id}"]`);
  for (const dir of ["樹形", "一覧", "横"]) {
    await press(page, dir);
    await press(page, "全部開く");
    await press(page, "全体");
    await node(10).locator(".card").click();
    await idle(page);
    await node(2).getByRole("button", { name: /を閉じる/ }).click();
    await idle(page);
    await expect(count).toHaveText("ノード 9/17");
    await expect(node(10).locator(".card")).toHaveClass(/focused/);
    await expect(node(2).locator(".sheet")).toHaveCount(1);
    expect(await problems(page), dir).toEqual([]);
    await page.screenshot({ path: `test-results/shots/${info.project.name}-開閉-半分-${dir}.png` });
    // ＋で残りも開き、もう一度半分にしてから、続けて閉じると全部閉じる
    await node(2).getByRole("button", { name: /を開く/ }).click();
    await idle(page);
    await expect(node(12)).toHaveCount(1);
    await node(2).getByRole("button", { name: /を閉じる/ }).click();
    await idle(page);
    await node(2).getByRole("button", { name: /を閉じる/ }).click();
    await idle(page);
    await expect(count).toHaveText("ノード 2/17");
    await expect(node(2).locator(".card")).toHaveClass(/focused/);
  }
});
