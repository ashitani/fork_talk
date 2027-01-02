import { expect, test, type Page } from "@playwright/test";
import { idle, press, problems } from "./helpers.ts";

test.describe.configure({ mode: "serial" });
const count = (page: Page) => page.getByTestId("count");
const card = (page: Page, text: string) => page.locator(".world .card", { hasText: text });
/** 歯車の中の操作を押す */
const act = async (page: Page, name: string) => {
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name, exact: true }).click();
};
const mapMenu = (page: Page) => page.getByLabel("マップの操作").click();
const undo = async (page: Page) => { await page.getByRole("button", { name: "元に戻す" }).click(); };

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(count(page)).toHaveText(/\/17$/);
  await press(page, "全部開く");
});
// 各テストは最後に「元に戻す」で初期状態へ返す

test("カードの下の＋から、子がなければ続き、あれば分岐を足せる", async ({ page }, info) => {
  const grow = (id: number) => page.locator(`[data-node="${id}"]`).getByRole("button", { name: /の下にノードを足す$/ });
  const dialog = page.getByRole("dialog");
  const first = (await (await page.request.get("/api/state")).json() as { graph: { nodes: { id: number }[]; edges: { fromId: number }[] } }).graph;
  const leaf = first.nodes.find((n) => !first.edges.some((e) => e.fromId === n.id))!.id;
  for (const dir of ["樹形", "一覧", "横"]) {
    await press(page, dir);
    await press(page, "全体");
    // ふだんは隠れていて、触れると出る。開閉のボタンとは重ならない
    await page.mouse.move(2, 2);
    await expect(grow(2)).toHaveCSS("opacity", "0");
    await page.locator('[data-node="2"] .card').hover();
    await expect(grow(2)).toHaveCSS("opacity", "1");
    const [a, b] = [(await grow(2).boundingBox())!, (await page.locator('[data-node="2"]').getByRole("button", { name: /を閉じる$/ }).boundingBox())!];
    expect(a.x >= b.x + b.width || a.y >= b.y + b.height).toBe(true);
    expect(await problems(page), dir).toEqual([]);
    await page.screenshot({ path: `test-results/shots/${info.project.name}-足すボタン-${dir}.png` });
  }
  await press(page, "樹形");
  for (const [id, heading, kind] of [[leaf, "続きを追加", "flow"], [2, "分岐を追加", "branch"]] as const) {
    await grow(id).click();
    await expect(dialog).toContainText(heading);
    await page.getByLabel("見出し", { exact: true }).fill("足したノード");
    await dialog.getByRole("button", { name: "追加", exact: true }).click();
    await expect(count(page)).toHaveText("ノード 18/18");
    const { graph } = await (await page.request.get("/api/state")).json() as { graph: { nodes: { id: number; title: string }[]; edges: { fromId: number; toId: number; kind: string }[] } };
    const made = graph.nodes.find((n) => n.title === "足したノード")!.id;
    expect(graph.edges.find((e) => e.toId === made)).toMatchObject({ fromId: id, kind });
    await idle(page);
    await undo(page);
    await expect(count(page)).toHaveText("ノード 17/17");
    await idle(page);
  }
});

test("分岐を足し、編集し、再読み込みしても残り、全部戻せる", async ({ page }) => {
  await card(page, "日当たりで場所を選ぶ").click();
  await idle(page);
  await act(page, "分岐を追加");
  await page.getByLabel("見出し", { exact: true }).fill("西日だけでも育つか");
  await page.getByLabel("種類").selectOption("question");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(count(page)).toHaveText("ノード 18/18");
  await idle(page);
  await expect(page.locator('[data-node="18"] .card')).toBeInViewport({ ratio: 0.9 });
  expect(await problems(page)).toEqual([]);

  await page.getByRole("button", { name: "編集", exact: true }).click();
  await expect(page.getByLabel("本文")).toHaveCount(0);
  await page.getByLabel("要旨").fill("葉物なら半日の光で足りる。");
  await page.getByRole("button", { name: "保存" }).click();
  // 要旨は地図には出さず、選んだときにパネルで見せる
  await expect(page.locator(".panel").getByText("葉物なら半日の光で足りる。")).toBeVisible();
  await expect(card(page, "葉物なら半日の光で足りる。")).toHaveCount(0);
  await expect(card(page, "西日だけでも育つか")).toBeVisible(); // 自分で付けた見出しは変わらない

  await page.reload();
  // 開閉の状態も残る
  await expect(count(page)).toHaveText("ノード 18/18");
  await undo(page);
  await undo(page);
  await expect(count(page)).toContainText("/17");
});

test("削除には確認があり、続きはつながったまま", async ({ page }) => {
  await card(page, "置き場所の候補を試す").click();
  await act(page, "このノードを削除");
  await page.getByRole("button", { name: "やめる" }).click();
  await expect(count(page)).toHaveText("ノード 17/17");
  await act(page, "このノードを削除");
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await expect(count(page)).toHaveText("ノード 16/16");
  await idle(page);
  await page.screenshot({ path: `test-results/shots/${test.info().project.name}-削除後.png` });
  await page.locator(".map").focus().catch(() => {});
  await page.keyboard.press("ControlOrMeta+z");
  await expect(count(page)).toHaveText("ノード 17/17");
});

test("親からの線を消すと、配下ごと独立する", async ({ page }, info) => {
  const lines = page.locator(".world .edge");
  const before = await lines.count();
  await card(page, "置き場所の候補を試す").click();
  await idle(page);
  await act(page, "「日当たりで場所を選ぶ」からの線を消す");
  await expect(lines).toHaveCount(before - 1);
  await expect(count(page)).toHaveText("ノード 17/17");
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await expect(card(page, "置き場所の候補を試す")).toBeInViewport({ ratio: 0.9 });
  await page.screenshot({ path: `test-results/shots/${info.project.name}-線を消した後.png` });
  await page.getByLabel("その他の操作").click();
  await expect(page.getByRole("button", { name: /からの線を消す/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await undo(page);
  await expect(lines).toHaveCount(before);
});

test("マップの作成・切り分け・移動・削除", async ({ page }) => {
  await mapMenu(page);
  await expect(page.getByRole("button", { name: "マップを削除" })).toBeDisabled();
  await page.getByRole("button", { name: "＋新しいマップ" }).click();
  await page.getByLabel("マップ名").fill("別の話");
  await page.getByRole("button", { name: "作成" }).click();
  await expect(count(page)).toHaveText("ノード 1/1");

  await page.getByLabel("マップ", { exact: true }).selectOption("1");
  await expect(count(page)).toContainText("/17");
  await page.locator('[data-node="10"] .card').click();
  await page.getByLabel("その他の操作").click();
  await page.getByLabel("ここから別のマップへ移す").selectOption({ label: "別の話" });
  await expect(count(page)).toContainText("/4");
  await idle(page);
  expect(await problems(page)).toEqual([]);

  await mapMenu(page);
  await page.getByRole("button", { name: "マップを削除" }).click();
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await expect(count(page)).toContainText("/14");
  for (const n of ["/4", "/17", "/17"]) { await undo(page); await expect(count(page)).toContainText(n); }
  await expect(page.getByRole("button", { name: "元に戻す" })).toBeDisabled();
});

test("見出しと要旨は会話を送っても見え、その他の操作は歯車を押したときだけ出る", async ({ page }, info) => {
  await card(page, "置き場所の候補を試す").click();
  await idle(page);
  const about = page.locator(".about");
  const remove = page.getByRole("button", { name: "このノードを削除" });
  await expect(remove).toBeHidden();
  // 編集と歯車は、見出しと同じ行の右端
  const [name, pencil, gear] = await Promise.all([about.locator("h2"), about.getByRole("button", { name: "編集", exact: true }), about.getByLabel("その他の操作")].map(async (l) => (await l.boundingBox())!));
  const panel = (await page.locator(".panel").boundingBox())!;
  expect(Math.abs(pencil.y - name.y)).toBeLessThan(6);
  expect(pencil.x).toBeGreaterThan(name.x + name.width);
  expect(panel.x + panel.width - gear.x - gear.width).toBeLessThan(20);
  expect((await about.boundingBox())!.height).toBeLessThan(140);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-パネル.png` });
  await about.getByLabel("その他の操作").click();
  await expect(remove).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `test-results/shots/${info.project.name}-歯車.png` });
  await page.keyboard.press("Escape");
  await expect(remove).toBeHidden();
  await about.getByLabel("その他の操作").click();
  await page.getByLabel("メッセージ").click();
  await expect(remove).toBeHidden();
  await page.locator(".scroll").evaluate((el) => { el.insertAdjacentHTML("beforeend", "<p style='height:3000px'></p>"); el.scrollTop = 3000; });
  await expect(about.locator("h2")).toBeInViewport({ ratio: 1 });
  await expect(about.locator(".gist")).toBeInViewport({ ratio: 1 });
});

test("マップを複製すると、同じ中身のコピーに移る", async ({ page }) => {
  const maps = page.getByLabel("マップ", { exact: true });
  await mapMenu(page);
  await page.getByRole("button", { name: "マップを複製" }).click();
  await expect(maps.locator("option:checked")).toHaveText(/（コピー）（17）$/);
  await expect(maps.locator("option")).toHaveCount(2);
  await expect(count(page)).toContainText("/17");
  await undo(page);
  await expect(maps.locator("option")).toHaveCount(1);
});
