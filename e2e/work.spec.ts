import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { idle, press, problems } from "./helpers.ts";

test.describe.configure({ mode: "serial" });
const card = (page: Page, text: string) => page.locator(".world .card", { hasText: text });
const shot = async (page: Page, name: string, project: string) => page.screenshot({ path: `test-results/shots/${project}-${name}.png` });
const folderOf = async (page: Page) => {
  const id = Number(new URL(page.url()).hash.replace("#map=", ""));
  return ((await (await page.request.get(`/api/state?map=${id}`)).json()) as { graph: { project: { folder: string } } }).graph.project.folder;
};
test("会話マップから切り出し、確認待ちを見て、成果物を確かめて完了にする", async ({ page }, info) => {
  await page.goto("/");
  await press(page, "全部開く");
  await card(page, "室内に照明は必要か").click();
  await expect(page.getByRole("group", { name: "作業" })).toHaveCount(0);
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name: "作業マップを作る" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("完成の姿")).toHaveValue("水やりの分かる植木鉢");
  await dialog.getByLabel("作業2", { exact: true }).fill("雨の日も動く");
  // 置き場は、ある場所に書き換えられ、次からもそこが出る
  const place = realpathSync(mkdtempSync(join(tmpdir(), "fork-talk-place-")));
  await expect(dialog.getByLabel("置き場")).toHaveValue(/projects-/);
  await dialog.getByLabel("置き場").fill(`${place}/ない`);
  await dialog.getByRole("button", { name: "作る" }).click();
  await expect(dialog.getByRole("alert")).toContainText("置き場のフォルダが見つかりません");
  await dialog.getByLabel("置き場").fill(place);
  await dialog.getByLabel("フォルダ名").scrollIntoViewIfNeeded();
  await shot(page, "作業マップを作る", info.project.name);
  await dialog.getByRole("button", { name: "作る" }).click();
  await expect(dialog).toHaveCount(0);
  await idle(page);
  await expect(card(page, "水やりの分かる植木鉢")).toContainText("未着手 0/2");
  await expect(page.getByRole("button", { name: "隙間を埋める" })).toHaveCount(0);
  const folder = await folderOf(page);
  expect(folder.startsWith(`${place}/`)).toBe(true);
  expect(((await (await page.request.get("/api/state")).json()) as { projectsRoot: string }).projectsRoot).toBe(place);
  expect(readFileSync(join(folder, "REQUIREMENTS.md"), "utf8")).toContain("雨の日も動く");

  // 切り出し
  const light = card(page, "乾くと光で分かる");
  await expect(light).toContainText("未着手");
  await light.click();
  const box = page.getByLabel("メッセージ");
  const say = async (text: string) => { await box.fill(text); await page.getByRole("button", { name: "送信" }).click(); };
  await say("やあ");
  await expect(page.locator(".msg.assistant").last()).toHaveText("はじめての「やあ」への返事です。");
  await expect(light).toContainText("未着手");
  await say("少しずつ作って");
  await expect(light).toContainText("作業中");
  await expect(page.locator(".msg.assistant").last()).toContainText("・模型.txt を書く");
  await idle(page);
  const bar = page.getByRole("status", { name: "Claude Codeの様子" });
  await expect(bar).toContainText("作業しています");
  await expect(bar).toContainText("模型.txt を書く");
  await expect(bar).toContainText(/[1-9]\d*秒/);
  await expect(light.locator(".state.running")).toHaveText("作業中");
  await expect(page.getByRole("button", { name: "作業中 1" })).toBeVisible();
  expect(await problems(page)).toEqual([]);
  await shot(page, "作業中", info.project.name);
  // 別のノードを見ている間に終わっても、状態は変わって見える
  await card(page, "雨の日も動く").click();
  await expect(light).toContainText("確認待ち");
  await expect(page.getByRole("button", { name: "作業中 1" })).toHaveCount(0);
  await light.click();
  await expect(page.locator(".msg.assistant").last()).toHaveText("模型ができました。暗い所で見てください。");
  await expect(page.getByRole("list", { name: "成果物" })).toContainText("光る模型");
  const waiting = page.getByRole("button", { name: "確認待ち 1" });
  await expect(waiting).toBeVisible();
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "確認待ち", info.project.name);

  // 会話マップには1行だけ出て、行き来できる
  await card(page, "水やりの分かる植木鉢").click();
  await page.getByRole("button", { name: "室内に照明は必要か" }).click();
  await expect(card(page, "室内に照明は必要か")).toContainText("製作中 0/2・確認待ち1件");
  await idle(page);
  await expect(page.getByRole("list", { name: "成果物" })).toContainText("光る模型");
  await shot(page, "扉", info.project.name);
  expect(await problems(page)).toEqual([]);
  // 一覧から選ぶと、その作業へ移る。並べ方は覚えている
  const queue = page.getByRole("region", { name: "確認待ちの一覧" });
  await waiting.click();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue.getByRole("button", { name: "マップごと" })).toHaveAttribute("aria-pressed", "true");
  await expect(queue.getByRole("heading")).toContainText("水やりの分かる植木鉢");
  await shot(page, "確認待ちの一覧", info.project.name);
  await queue.getByRole("button", { name: "新しい順" }).click();
  await expect(queue.getByRole("heading")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(queue).toHaveCount(0);
  await waiting.click();
  await expect(queue.getByRole("button", { name: "新しい順" })).toHaveAttribute("aria-pressed", "true");
  await queue.getByRole("button", { name: "乾くと光で分かる" }).click();
  await expect(queue).toHaveCount(0);
  await expect(page.locator(".about h2")).toHaveText("乾くと光で分かる");
  await page.getByRole("button", { name: "光る模型", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "完了にする" }).click();
  await expect(light).toContainText("完了");
  await expect(waiting).toHaveCount(0);
  await say("ありがとう");
  await expect(page.locator(".msg.assistant").last()).toContainText("続きの「ありがとう」");
  await expect(light).toContainText("完了");

  // 停止には理由を添える
  await card(page, "雨の日も動く").click();
  await page.getByLabel("状態を変える").selectOption("stopped");
  await page.getByLabel("停止の理由").fill("部品の到着を待っている");
  await page.getByRole("button", { name: "停止中にする" }).click();
  await expect(card(page, "雨の日も動く")).toContainText("停止中：部品の到着を待っている");
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "停止中", info.project.name);

  // 行き詰まったら保留にする。画面の上の数から外れ、理由は残る
  const rain = card(page, "雨の日も動く");
  await page.getByLabel("状態を変える").selectOption("review");
  await expect(waiting).toBeVisible();
  await page.getByLabel("状態を変える").selectOption("held");
  await expect(rain.locator(".state")).toHaveText("保留");
  await expect(waiting).toHaveCount(0);
  await expect(page.locator("header")).not.toContainText("保留");
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "保留", info.project.name);

  // あとで検討。置いた直後は勧めない。時間がたった答えに差し替えると、1つだけ勧め、また今度にできる
  await page.getByLabel("状態を変える").selectOption("later");
  await expect(rain.locator(".state")).toHaveText("あとで");
  const offer = page.getByRole("button", { name: /^手が空いたら/ });
  await expect(offer).toHaveCount(0);
  const nodeId = Number(await rain.locator("xpath=ancestor-or-self::*[@data-node][1]").getAttribute("data-node"));
  const mapId = Number(new URL(page.url()).hash.replace("#map=", ""));
  let rested = true;
  await page.route(/\/api\/state/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), later: rested ? { nodeId, mapId, title: "雨の日も動く", reason: "" } : null } });
  });
  await page.goto("/");
  await expect(offer).toHaveText("手が空いたら：雨の日も動く");
  await offer.click();
  await expect(page.locator(".about h2")).toHaveText("雨の日も動く");
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "あとで", info.project.name);
  rested = false;
  await page.getByRole("button", { name: "また今度" }).click();
  await expect(offer).toHaveCount(0);
  await expect(rain.locator(".state")).toHaveText("あとで");
  await page.unroute(/\/api\/state/);
});

test("会話マップなしで作業マップを始める。会話では作業の抜けを探せる", async ({ page }, info) => {
  await page.goto("/");
  await page.getByRole("button", { name: "＋新しいマップ" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("作業マップ").check();
  await dialog.getByLabel("何を作るか").fill("鳥の餌台");
  // 置き場は、最初の画面でも決められる。前に選んだ所が入っている
  await expect(dialog.getByLabel("置き場")).toHaveValue(/fork-talk-place-/);
  const place = realpathSync(mkdtempSync(join(tmpdir(), "fork-talk-first-")));
  await dialog.getByLabel("置き場").fill(place);
  await shot(page, "新しい作業マップ", info.project.name);
  await dialog.getByRole("button", { name: "次へ" }).click();
  await expect(dialog.getByLabel("完成の姿")).toHaveValue("鳥の餌台の完成");
  await expect(dialog.getByLabel("置き場")).toHaveValue(place);
  await expect(dialog.getByLabel("フォルダ名")).toHaveValue("wish-box");
  await dialog.getByRole("button", { name: "作る" }).click();
  await expect(card(page, "鳥の餌台の完成")).toBeVisible();
  expect(existsSync(await folderOf(page))).toBe(true);
  expect(await folderOf(page)).toBe(join(place, "wish-box"));
  await expect(page.getByText("元の考え")).toHaveCount(0);
  await page.getByRole("button", { name: "抜けを探す" }).click();
  await expect(page.getByText("はじめての「抜けている作業を探して」への返事です。")).toBeVisible();
});

test("次の作業を足し、枝を分け、合流させる", async ({ page }, info) => {
  await page.goto("/");
  await page.getByLabel("マップ", { exact: true }).selectOption({ label: await page.locator("option", { hasText: "鳥の餌台の完成" }).innerText() });
  await idle(page);
  await expect(page.getByRole("button", { name: "全部閉じる" })).toHaveCount(0);
  const cards = page.locator(".world .card");
  const before = await cards.count();
  const dialog = page.getByRole("dialog");
  const add = async (parent: string, title: string) => {
    await card(page, parent).last().hover();
    await page.getByRole("button", { name: `「${parent}」の下に作業を足す` }).click();
    await dialog.getByLabel("何をするか").fill(title);
    await dialog.getByLabel("すぐ Claude Code に進めてもらう").uncheck();
    await dialog.getByRole("button", { name: "足す" }).click();
    await expect(dialog).toHaveCount(0);
    await idle(page);
  };
  const last = (await cards.last().getAttribute("aria-label"))!;
  await add(last, "台を組む");
  await add("台を組む", "屋根を付ける");
  await add("台を組む", "餌皿を作る"); // 2つ目からは枝になる
  // パネルからも足せる
  await card(page, "餌皿を作る").click();
  await page.getByRole("button", { name: "＋次の作業" }).click();
  await dialog.getByLabel("何をするか").fill("餌皿を洗えるようにする");
  await dialog.getByLabel("すぐ Claude Code に進めてもらう").uncheck();
  await dialog.getByRole("button", { name: "足す" }).click();
  await idle(page);
  const x = async (t: string) => (await card(page, t).boundingBox())!;
  expect((await x("屋根を付ける")).x).toBeCloseTo((await x("台を組む")).x, 0);
  expect((await x("餌皿を作る")).x).toBeGreaterThan((await x("屋根を付ける")).x + 100);

  // いまある作業へつなぐ。新しい作業は増えない
  await add("屋根を付ける", "庭に立てる");
  await card(page, "餌皿を洗えるようにする").click();
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name: "合流させる" }).click();
  const choosing = page.getByRole("group", { name: "合流", exact: true });
  await card(page, "台を組む").click(); // 前にある作業は選べない
  await expect(choosing).toBeVisible();
  await shot(page, "合流を選ぶ", info.project.name);
  await card(page, "庭に立てる").click();
  await expect(choosing).toHaveCount(0);
  await expect(page.locator(".edge.merge")).toHaveCount(1);
  await idle(page);
  expect((await x("庭に立てる")).y).toBeGreaterThan((await x("餌皿を洗えるようにする")).y);
  await expect(cards).toHaveCount(before + 5);
  await expect(page.locator(".edge.merge")).toHaveCount(1);
  await page.getByRole("button", { name: "全体", exact: true }).click();
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "合流", info.project.name);
  await page.getByRole("button", { name: "横", exact: true }).click();
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "合流-横", info.project.name);
  await page.getByRole("button", { name: "樹形", exact: true }).click();
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.locator(".edge.merge")).toHaveCount(0);
  await page.getByRole("button", { name: "やり直す" }).click();
  await expect(page.locator(".edge.merge")).toHaveCount(1);
});

test("話し始めると要旨が2行に畳まれ、会話の欄が広く残る", async ({ page }, info) => {
  await page.goto("/");
  await page.getByLabel("マップ", { exact: true }).selectOption({ label: await page.locator("option", { hasText: "鳥の餌台の完成" }).innerText() });
  await idle(page);
  await page.locator(".world .card").last().click();
  const about = page.locator(".about");
  await about.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByLabel("要旨").fill("雨の日も餌が濡れない屋根を付ける。\n\n風で飛ばされず、掃除のときだけ片手で外せるようにする。屋根の傾きは、雨が庭側へ落ちる向きにそろえる。");
  await page.getByRole("button", { name: "保存" }).click();
  // 話す前は全部見える
  await expect(page.getByRole("button", { name: "要旨を畳む" })).toBeVisible();
  await page.getByLabel("メッセージ").fill("やあ");
  await page.getByRole("button", { name: "送信" }).click();
  await expect(page.locator(".msg.assistant").last()).toContainText("「やあ」");
  const more = page.getByRole("button", { name: "要旨をすべて読む" });
  await expect(more).toBeVisible();
  await idle(page);
  expect((await about.boundingBox())!.height).toBeLessThan(170);
  await shot(page, "要旨を畳む", info.project.name);
  await more.click();
  await expect(page.getByRole("button", { name: "要旨を畳む" })).toBeVisible();
  expect((await about.locator(".gist").boundingBox())!.height).toBeGreaterThan(80);
});

test("作業をフェーズのグループにまとめ、畳んで見渡し、直して解除する", async ({ page }, info) => {
  await page.goto("/");
  await page.getByRole("button", { name: "＋新しいマップ" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("作業マップ").check();
  await dialog.getByLabel("何を作るか").fill("本棚");
  await dialog.getByRole("button", { name: "次へ" }).click();
  await dialog.getByLabel("フォルダ名").fill("shelf");
  for (const [i, title] of ["寸法を決める", "板を切る", "組み立てる", "本を載せて試す"].entries()) {
    if (i > 1) await dialog.getByRole("button", { name: "＋作業" }).click();
    await dialog.getByLabel(`作業${i + 1}`, { exact: true }).fill(title);
  }
  await dialog.getByRole("button", { name: "作る" }).click();
  await expect(dialog).toHaveCount(0);

  const bar = page.getByRole("form", { name: "グループ" });
  await card(page, "板を切る").click();
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name: "グループにする" }).click();
  await expect(bar).toContainText("（1件）");
  await card(page, "本棚の完成").click(); // 完成の姿は選べない
  await expect(bar).toContainText("（1件）");
  await card(page, "組み立てる").click();
  await bar.getByLabel("グループの名前").fill("試作");
  await idle(page);
  await shot(page, "グループを選ぶ", info.project.name);
  await bar.getByRole("button", { name: "まとめる" }).click();
  const made = page.getByRole("group", { name: "グループ「試作」" });
  await expect(made).toContainText("0/2");
  await card(page, "寸法を決める").click();
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name: "グループにする" }).click();
  await bar.getByLabel("グループの名前").fill("要件定義");
  await bar.getByLabel("グループの名前").press("Enter");
  await expect(page.getByRole("group", { name: "グループ「要件定義」" })).toBeVisible();

  // グループの作業に足すと、同じグループに入る
  await card(page, "板を切る").click();
  await page.getByRole("button", { name: "＋枝を分ける" }).click();
  await expect(dialog.getByLabel("グループ「試作」に入れる")).toBeChecked();
  await dialog.getByLabel("何をするか").fill("塗料を選ぶ");
  await dialog.getByLabel("足したら、すぐ").uncheck();
  await dialog.getByRole("button", { name: "足す" }).click();
  await expect(made).toContainText("0/3");
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "グループ", info.project.name);
  await press(page, "横");
  expect(await problems(page)).toEqual([]);
  await shot(page, "グループ-横", info.project.name);
  await press(page, "樹形");

  // 畳むと1枚になり、読み込み直しても畳んだまま。中の状態も見える
  await card(page, "塗料を選ぶ").click();
  await page.getByLabel("状態を変える").selectOption("review");
  await made.getByRole("button", { name: "グループ「試作」を畳む" }).click();
  const closed = page.getByRole("button", { name: "グループ「試作」を開く" });
  await expect(closed).toContainText("製作中 0/3・確認待ち1件");
  await expect(card(page, "板を切る")).toHaveCount(0);
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "グループを畳む", info.project.name);
  await page.reload();
  await expect(closed).toBeVisible();
  // 中の作業へ移ると、ひとりでに開く
  await page.getByRole("button", { name: /^確認待ち/ }).click();
  await page.getByRole("region", { name: "確認待ちの一覧" }).getByRole("button", { name: "塗料を選ぶ" }).click();
  await expect(page.locator(".about h2")).toHaveText("塗料を選ぶ");
  await expect(card(page, "塗料を選ぶ")).toBeVisible();
  await expect(closed).toHaveCount(0);
  await made.getByRole("button", { name: "グループ「試作」を畳む" }).click();
  await closed.click();
  await expect(card(page, "板を切る")).toBeVisible();
  await idle(page);

  // 名前と顔ぶれを直し、解除する。元に戻せる
  await made.getByRole("button", { name: "試作", exact: true }).click();
  const pane = page.getByRole("region", { name: "グループの操作" });
  await expect(pane).toContainText("確認待ち1件");
  await expect(pane.getByRole("button", { name: "要件定義" })).toBeVisible();
  await pane.getByRole("button", { name: "名前と作業を直す" }).click();
  await expect(bar).toContainText("（3件）");
  await card(page, "塗料を選ぶ").click();
  await bar.getByLabel("グループの名前").fill("製作");
  await bar.getByRole("button", { name: "保存" }).click();
  const renamed = page.getByRole("group", { name: "グループ「製作」" });
  await expect(renamed).toContainText("0/2");
  await card(page, "板を切る").click();
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name: "グループ：製作" }).click();
  await pane.getByRole("button", { name: "グループを解除" }).click();
  await expect(renamed).toHaveCount(0);
  await expect(card(page, "板を切る")).toBeVisible();
  await press(page, "元に戻す");
  await expect(renamed).toBeVisible();

  // 始まりの丸で中に並べて足し、終わりの丸で次にグループを足す。空のグループもつなげる
  await page.getByRole("button", { name: "グループ「製作」の中に足す" }).click();
  await dialog.getByLabel("何をするか").fill("棚板を磨く");
  await dialog.getByLabel("足したら、すぐ").uncheck();
  await dialog.getByRole("button", { name: "足す" }).click();
  await expect(renamed).toContainText("0/3");
  await page.getByRole("button", { name: "グループ「製作」の次に足す" }).click();
  await dialog.getByLabel("グループ", { exact: false }).check();
  await dialog.getByLabel("グループの名前").fill("評価");
  await dialog.getByRole("button", { name: "足す" }).click();
  const empty = page.getByRole("group", { name: "グループ「評価」" });
  await expect(empty).toContainText("空");
  await expect(pane).toContainText("まだ空のグループです");
  await pane.getByRole("button", { name: "合流させる" }).click();
  await card(page, "本を載せて試す").click();
  await expect(pane.getByRole("button", { name: "本を載せて試す" })).toBeVisible();
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await page.getByRole("button", { name: "全体" }).click();
  await idle(page);
  await shot(page, "グループをつなぐ", info.project.name);
  await press(page, "横");
  await page.getByRole("button", { name: "全体" }).click();
  await idle(page);
  await shot(page, "グループをつなぐ-横", info.project.name);
  await press(page, "樹形");

  // チャットでも頼める
  await card(page, "本を載せて試す").click();
  await page.getByLabel("メッセージ").fill("試作で分けて作業に足して");
  await page.getByRole("button", { name: "送信" }).click();
  await expect(page.getByRole("group", { name: "グループ「試作」" })).toContainText("0/1");
  await idle(page);
  expect(await problems(page)).toEqual([]);
  // ほかのテストの数に混ざらないよう、片づける
  await page.getByLabel("マップの操作").click();
  await page.getByRole("button", { name: "マップを削除" }).click();
  await dialog.getByRole("button", { name: "削除" }).click();
  await expect(dialog).toHaveCount(0);
});

test("要件を書いて作業を足すと、そのノードで作り始める", async ({ page }, info) => {
  await page.goto("/");
  await page.getByLabel("マップ", { exact: true }).selectOption({ label: await page.locator("option", { hasText: "鳥の餌台の完成" }).innerText() });
  await idle(page);
  await card(page, "庭に立てる").click();
  await page.getByRole("button", { name: "＋次の作業" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("何をするか").fill("看板");
  await dialog.getByLabel("要件").fill("木の板で作って");
  await shot(page, "作業を足す", info.project.name);
  await dialog.getByRole("button", { name: "足して進める" }).click();
  await expect(dialog).toHaveCount(0);
  // 足したノードの会話が開き、頼んだ言葉と途中の様子が見える
  await expect(page.locator(".about h2")).toHaveText("看板");
  await expect(page.locator(".msg.user")).toContainText("木の板で作って");
  await expect(page.getByRole("status", { name: "Claude Codeの様子" })).toBeVisible();
  await expect(page.locator(".msg.assistant").last()).toHaveText("模型ができました。暗い所で見てください。");
  await expect(card(page, "看板")).toContainText("確認待ち");
  // あとのテストのために片付ける
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(card(page, "看板")).toHaveCount(0);
});

test("Claude Codeが許可を尋ねたら画面に出て、本人の答えが届く", async ({ page }, info) => {
  await page.goto("/");
  await page.getByLabel("マップ", { exact: true }).selectOption({ label: await page.locator("option", { hasText: "鳥の餌台の完成" }).innerText() });
  await idle(page);
  await card(page, "台を組む").click();
  const say = async (text: string) => { await page.getByLabel("メッセージ").fill(text); await page.getByRole("button", { name: "送信" }).click(); };
  const ask = page.getByRole("alertdialog", { name: "許可の確認" });
  await say("公開して");
  await expect(ask).toContainText("git push origin main");
  await expect(card(page, "台を組む")).toContainText("許可待ち");
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "許可", info.project.name);
  // 別のノードを見ていても、上の「確認待ち」から気づける
  await card(page, "屋根を付ける").click();
  await expect(ask).toHaveCount(0);
  await page.getByRole("button", { name: /^確認待ち/ }).click();
  await page.getByRole("region", { name: "確認待ちの一覧" }).getByRole("button", { name: /台を組む.*許可待ち/ }).click();
  await expect(ask).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /^確認待ち/ }).click();
  await page.getByRole("region", { name: "確認待ちの一覧" }).getByRole("button", { name: /台を組む.*許可待ち/ }).click();
  await ask.getByRole("button", { name: "許可する" }).click();
  await expect(page.locator(".msg.assistant").last()).toHaveText("答えは allow でした。");
  await expect(ask).toHaveCount(0);
  await say("もう一度公開して");
  await ask.getByRole("button", { name: "断る" }).click();
  await expect(page.locator(".msg.assistant").last()).toHaveText("答えは deny でした。");
  await expect(page.getByRole("region", { name: "断られた操作" })).toHaveCount(0); // 本人が断ったものは出さない

  // 自動判定が断ったものは、返事のあとに許可できる
  await say("断られて");
  const refused = page.getByRole("region", { name: "断られた操作" });
  await expect(refused).toContainText("rm -rf build");
  await shot(page, "断られた操作", info.project.name);
  await refused.getByRole("button", { name: "許可して続けてもらう" }).click();
  await expect(page.locator(".msg.user").last()).toContainText("次の操作を許可します");
  await expect(page.locator(".msg.assistant").last()).toContainText("への返事です。");
  await expect(refused).toHaveCount(0);
});

test("利用状況のページで、枠と使った量の移り変わりを見る", async ({ page }, info) => {
  await page.goto("/");
  await idle(page);
  await page.getByRole("button", { name: "利用状況" }).click();
  await expect(page).toHaveURL(/#usage$/);
  const usage = page.getByRole("region", { name: "Claudeの利用状況" });
  await expect(usage.getByRole("meter", { name: "5時間の枠" })).toHaveAttribute("aria-valuenow", "48");
  await expect(usage.getByRole("meter", { name: "追加利用" })).toHaveAttribute("aria-valuenow", "29");
  await expect(usage.locator(".limits")).toContainText("$11.45上限 $40.00");
  await expect(usage.getByRole("heading", { name: /^追加利用 24時間で \$9\.45/ })).toBeVisible();
  await expect(usage.getByRole("img", { name: "追加利用（24時間）" }).locator("rect.extra").first()).toBeVisible();
  await expect(usage.getByRole("cell", { name: "watering" })).toBeVisible();
  await shot(page, "利用状況-24時間", info.project.name);
  for (const range of ["7日", "30日"]) {
    await usage.getByRole("button", { name: range }).click();
    const plot = usage.getByRole("img", { name: `使った量（${range}）` });
    await plot.scrollIntoViewIfNeeded();
    const box = (await plot.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.9, box.y + 100);
    await expect(usage.locator(".tip")).toContainText("合計");
    await page.screenshot({ path: `test-results/shots/${info.project.name}-利用状況-${range}.png` });
  }
  // 開き直しても同じページで、戻ると地図になる
  await page.reload();
  await expect(usage.getByRole("cell", { name: "watering" })).toBeVisible();
  await page.getByRole("button", { name: "Fork Talk" }).click();
  await expect(usage).toHaveCount(0);
  await expect(page).toHaveURL(/#map=\d+$/);
  await idle(page);
});

test("すべてのマップを一覧で見渡し、探す・改名・複製・削除ができる", async ({ page }, info) => {
  await page.goto("/");
  await idle(page);
  await page.getByRole("button", { name: "すべてのマップ" }).click();
  const list = page.getByRole("region", { name: "すべてのマップ" });
  const rows = list.locator("tbody tr");
  await expect(rows).toHaveCount(3);
  // ロゴを押すと地図に戻る
  await page.getByRole("button", { name: "Fork Talk" }).click();
  await expect(list).toHaveCount(0);
  await idle(page);
  await page.getByRole("button", { name: "すべてのマップ" }).click();
  // 優先は3つまで。選ぶと、指定なしで開いたときに出る
  const star = rows.filter({ hasText: "鳥の餌台" }).getByRole("button", { name: "優先" });
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");
  await shot(page, "すべてのマップ", info.project.name);
  await page.goto("about:blank");
  await page.goto("/");
  await idle(page);
  await expect(page.getByLabel("マップ", { exact: true }).locator("option:checked")).toContainText("★ 鳥の餌台");
  await page.getByLabel("マップの操作").click();
  await page.getByRole("button", { name: "優先から外す" }).click();
  await expect(page.getByLabel("マップ", { exact: true }).locator("option:checked")).not.toContainText("★");
  await page.getByRole("button", { name: "すべてのマップ" }).click();
  await list.getByRole("button", { name: "作業マップ" }).click();
  await expect(rows).toHaveCount(2);
  await list.getByLabel("マップを探す").fill("餌台");
  await expect(rows).toHaveCount(1);
  await expect(rows.getByRole("button", { name: "複製" })).toBeDisabled();
  await rows.getByRole("button", { name: "名前を変更" }).click();
  await page.getByRole("textbox", { name: "マップ名" }).fill("鳥の餌台2");
  await page.getByRole("button", { name: "変更", exact: true }).click();
  await expect(rows).toContainText("鳥の餌台2");
  await rows.getByRole("button", { name: "削除" }).click();
  await expect(page.getByRole("dialog")).toContainText("作業フォルダと成果物は残ります");
  await page.getByRole("dialog").getByRole("button", { name: "削除" }).click();
  await expect(rows).toHaveCount(0);
  await list.getByLabel("マップを探す").fill("");
  await list.getByRole("button", { name: "会話マップ" }).click();
  await rows.first().getByRole("button", { name: "複製" }).click();
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: "コピー" }).getByRole("button", { name: "見本" }).click();
  await expect(list).toHaveCount(0);
  await idle(page);
  await expect(page.getByLabel("マップ", { exact: true })).toContainText("コピー");
  expect(await problems(page)).toEqual([]);
});

test("上限で止まった作業の予約が見え、いま始められる。終業のあとは、確認を重ねないと開かない", async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await page.getByRole("button", { name: "＋新しいマップ" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("作業マップ").check();
  await dialog.getByLabel("何を作るか").fill("予約を試す");
  await dialog.getByRole("button", { name: "次へ" }).click();
  await dialog.getByLabel("フォルダ名").fill("reserve");
  await dialog.getByRole("button", { name: "作る", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await idle(page);
  const light = card(page, "乾くと光で分かる");
  await light.click();
  await page.getByLabel("メッセージ").fill("上限まで作って");
  await page.getByRole("button", { name: "送信" }).click();
  const bar = page.getByRole("status", { name: "予約" });
  await expect(bar).toContainText(/利用枠の上限です。.*ごろ、ひとりでに始めます/);
  await expect(light).toContainText(/に再開/);
  await expect(page.getByRole("button", { name: /^予約 1/ })).toBeVisible();
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "予約", info.project.name);

  // 上限の間に足した作業も預かる
  await page.getByRole("button", { name: /＋次の作業|＋枝を分ける/ }).click();
  await dialog.getByLabel("何をするか").fill("申し送った作業");
  await expect(dialog).toContainText("空なら、利用枠が戻る");
  await shot(page, "始める時刻", info.project.name);
  await dialog.getByRole("button", { name: "足して進める" }).click();
  await expect(card(page, "申し送った作業")).toContainText(/に開始/);
  await expect(page.getByRole("button", { name: /^予約 2/ })).toBeVisible();
  await bar.getByRole("button", { name: "予約をやめる" }).click();
  await expect(card(page, "申し送った作業")).toContainText("未着手");

  await light.click();
  await bar.getByRole("button", { name: "いま始める" }).click();
  await expect(light).toContainText("確認待ち");
  await expect(page.getByRole("button", { name: /^予約 \d/ })).toHaveCount(0);

  // 上限でなくても、夜に枠が戻るまで待ってもらえる。日時も変えられる
  await card(page, "雨ざらしで動く").click();
  const reserve = page.getByRole("button", { name: "予約", exact: true });
  await expect(reserve).toBeDisabled();
  await page.getByLabel("メッセージ").fill("あとで頼む");
  await shot(page, "予約のボタン", info.project.name);
  await reserve.click();
  await expect(bar).toContainText(/ごろ、ひとりでに始めます/);
  await expect(page.getByLabel("メッセージ")).toHaveValue("");
  await expect(page.locator(".msg.user").last()).toHaveText("あとで頼む");
  await expect(card(page, "雨ざらしで動く")).toContainText(/に開始/);
  const planned = await bar.innerText();
  await bar.getByRole("button", { name: "日時を変える" }).click();
  await expect(bar.getByRole("button", { name: "夜にまかせる" })).toHaveCount(0);
  const when = bar.getByLabel("始める日時");
  const year = new Date().getFullYear() + 1;
  await when.fill("2020-01-01T00:00");
  await bar.getByRole("button", { name: "決める" }).click();
  await expect(page.getByRole("alert")).toContainText("過ぎた日時");
  await when.fill(`${year}-03-04T05:06`);
  await bar.getByRole("button", { name: "決める" }).click();
  await expect(bar).toContainText(/3\/4.* 5:06ごろ、ひとりでに始めます/);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(when).toHaveCount(0);
  await bar.getByRole("button", { name: "日時を変える" }).click();
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "予約の日時", info.project.name);
  await bar.getByRole("button", { name: "夜にまかせる" }).click();
  await expect(bar).toHaveText(planned.replace(/\n/g, ""));
  await bar.getByRole("button", { name: "予約をやめる" }).click();
  await expect(bar).toHaveCount(0);

  // 勤務時間。画面の時計だけを動かす
  await page.getByRole("button", { name: "勤務時間" }).click();
  await dialog.getByLabel("始業", { exact: true }).fill("09:00");
  await dialog.getByLabel("終業").fill("18:00");
  await shot(page, "勤務時間", info.project.name);
  const day = new Date();
  day.setDate(day.getDate() + ((8 - day.getDay()) % 7 || 7)); // 次の月曜
  day.setHours(17, 45, 0, 0);
  await page.clock.install({ time: day });
  await dialog.getByRole("button", { name: "保存" }).click();
  await page.reload();
  const evening = page.locator(".evening");
  await expect(evening).toContainText("分で終業です。確認待ちが");
  await shot(page, "帰り支度", info.project.name);
  await evening.getByRole("button", { name: "確認待ちを棚卸しする" }).click();
  await expect(page.getByRole("region", { name: "確認待ちの一覧" })).toBeVisible();
  await page.keyboard.press("Escape");
  await evening.getByRole("button", { name: "閉じる" }).click();
  await expect(evening).toContainText("終業まで、あと");

  await page.clock.fastForward("20:00");
  await expect(dialog).toContainText("きょうはここまで");
  await shot(page, "終業", info.project.name);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dialog).toContainText("きょうはここまで");
  await dialog.getByRole("button", { name: "申し送りを書く" }).click();
  await expect(dialog.getByLabel("何をするか")).toBeVisible();
  await dialog.getByRole("button", { name: "やめる" }).click();
  await dialog.getByRole("button", { name: "まだやることがある" }).click();
  for (const go of ["いますぐ必要", "自分でやる", "それでも続ける"]) {
    const next = dialog.getByRole("button", { name: go });
    await expect(next).toBeDisabled();
    for (let i = 0; i < 6; i++) await page.clock.runFor(1000);
    await next.click();
  }
  await dialog.getByLabel("理由").fill("きょう中に出す書類があるため");
  for (let i = 0; i < 6; i++) await page.clock.runFor(1000);
  await shot(page, "終業の理由", info.project.name);
  await dialog.getByRole("button", { name: "次の始業まで開ける" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(evening).toContainText("時間外です");
  // 次の始業までは閉じず、その日の終業でまた閉じる
  await page.clock.fastForward("05:00:00");
  await expect(evening).toContainText("まで開けてあります");
  await expect(dialog).toHaveCount(0);
  await page.clock.fastForward("12:00:00");
  await expect(evening).toHaveCount(0);
  await page.clock.fastForward("08:00:00");
  await expect(dialog).toContainText("きょうはここまで");
  await page.request.post("/api/hours", { data: { hours: null } });
});

test("番号と直リンクをコピーし、直リンクからそのノードを開く", async ({ page }, info) => {
  // クリップボードの読み取りはブラウザごとに許可が違うので、写す中身を控えて確かめる
  await page.addInitScript(() => { navigator.clipboard.writeText = async (t) => { (window as unknown as { copied: string }).copied = t; }; });
  const copied = () => page.evaluate(() => (window as unknown as { copied: string }).copied);
  const { maps } = await (await page.request.get("/api/state")).json() as { maps: { id: number; progress: object | null }[] };
  const work = maps.find((m) => m.progress)!;
  const { graph } = await (await page.request.get(`/api/state?map=${work.id}`)).json() as { graph: { nodes: { id: number; title: string; work: object | null }[] } };
  const node = graph.nodes.find((n) => n.work)!;
  await page.goto(`/#node=${node.id}`);
  await expect(page.locator(".about h2")).toHaveText(node.title);
  await expect(page).toHaveURL(new RegExp(`#map=${work.id}$`));
  await page.getByRole("button", { name: `番号 #${node.id} をコピー` }).click();
  await expect(page.getByRole("status")).toContainText(`番号をコピーしました：#${node.id}`);
  expect(await copied()).toBe(`#${node.id}`);
  await idle(page);
  await shot(page, "番号", info.project.name);
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name: "直リンクをコピー" }).click();
  const url = await copied();
  expect(new URL(url).hash).toBe(`#node=${node.id}`);
  // 別のマップを開いたまま貼っても移れる
  await page.goto(`/?away#map=${maps.find((m) => !m.progress)!.id}`);
  await expect(page.locator(".world .card").first()).toBeVisible();
  await page.evaluate((hash) => { location.hash = hash; }, new URL(url).hash);
  await expect(page.locator(".about h2")).toHaveText(node.title);
  // 消えたノードなら、地図を出したまま知らせる
  await page.evaluate(() => { location.hash = "#node=999999"; });
  await expect(page.getByRole("alert")).toContainText("#999999 のノードを開けませんでした");
  await expect(page.locator(".about h2")).toHaveText(node.title);
});

test("別のマップへのリンクを足し、行き来する", async ({ page }, info) => {
  await page.goto("/");
  const first = await page.getByLabel("マップ", { exact: true }).inputValue();
  const made = await (await page.request.post("/api/commands", { data: { type: "createMap", title: "AIとの話し方" } })).json() as { graph: { map: { id: number } } };
  const work = (await (await page.request.get("/api/state")).json() as { maps: { id: number; title: string; progress: object | null }[] }).maps.find((m) => m.progress)!;
  await page.goto(`/?link#map=${made.graph.map.id}`);
  await card(page, "AIとの話し方").click();
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name: "分岐を追加" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("別のマップへのリンク").check();
  await dialog.getByLabel("リンクの先のマップ").selectOption(String(work.id));
  await shot(page, "リンクを足す", info.project.name);
  await dialog.getByRole("button", { name: "追加" }).click();
  await expect(dialog).toHaveCount(0);
  await idle(page);
  await expect(card(page, work.title)).toContainText("↗");
  const pane = page.getByRole("region", { name: "リンクの操作" });
  await expect(pane).toContainText(`マップ「${work.title}」へのリンクです`);
  expect(await problems(page)).toEqual([]);
  await shot(page, "リンク", info.project.name);
  // 先のマップの一番上が開き、そこから戻れる
  await pane.getByRole("button", { name: "マップを開く" }).click();
  await expect(page.locator(".about h2")).toHaveText(work.title);
  await shot(page, "リンクの先", info.project.name);
  await page.getByText("ここへのリンク：").getByRole("button", { name: "AIとの話し方" }).click();
  await expect(pane).toBeVisible();
  // どのカードを見ていても、上のメニューから戻れる。リンクのないマップには出ない
  const menu = page.getByLabel("マップの操作");
  const back = page.getByRole("button", { name: "「AIとの話し方」に戻る" });
  await menu.click();
  await expect(page.getByRole("button", { name: "名前を変更" })).toBeVisible();
  await expect(page.getByRole("button", { name: /に戻る$/ })).toHaveCount(0);
  await menu.click();
  await pane.getByRole("button", { name: "マップを開く" }).click();
  await expect(page.locator(".about h2")).toHaveText(work.title);
  await menu.click();
  await expect(back).toBeVisible();
  await shot(page, "リンク元に戻る", info.project.name);
  await back.click();
  await expect(pane).toBeVisible();

  // 作業マップにも足せる
  await pane.getByRole("button", { name: "マップを開く" }).click();
  await page.getByRole("button", { name: "＋枝を分ける" }).click();
  await dialog.getByLabel("別のマップへのリンク").check();
  await dialog.getByLabel("リンクの先のマップ").selectOption(first);
  await dialog.getByLabel("見出し").fill("もとの地図");
  await shot(page, "作業マップにリンクを足す", info.project.name);
  await dialog.getByRole("button", { name: "足す", exact: true }).click();
  await expect(card(page, "もとの地図")).toContainText("ノード");
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await shot(page, "作業マップのリンク", info.project.name);
});

test("長くなった会話は、続きを書くと新しい会話になると知らせ、前のままも選べる", async ({ page }, info) => {
  await page.goto("/");
  await page.getByRole("button", { name: "＋新しいマップ" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("作業マップ").check();
  await dialog.getByLabel("何を作るか").fill("引き継ぎを試す");
  await dialog.getByRole("button", { name: "次へ" }).click();
  await dialog.getByLabel("フォルダ名").fill("handover");
  await dialog.getByRole("button", { name: "作る", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await idle(page);
  await card(page, "乾くと光で分かる").click();
  const box = page.getByLabel("メッセージ");
  const say = async (text: string) => { await box.fill(text); await page.getByRole("button", { name: "送信" }).click(); };
  await say("長く話して");
  await expect(page.locator(".msg.assistant").last()).toContainText("長く話しました。");
  // モデルは次の発言から変わり、開き直しても残る
  const model = page.locator("form.composer").getByLabel("モデル");
  await expect(model).toHaveValue("standard");
  await model.selectOption("sonnet");
  await expect(model).toHaveValue("sonnet");
  // 目安は選ぶときだけ出し、選んだあとは名前だけの幅にする
  await expect(model.locator("option:checked")).toHaveText("Sonnet 5.6");
  await expect(model.locator("option")).toHaveText(["標準（Opus 5.6）", "Opus 5.6", "Sonnet 5.6", "Haiku 5.5", "Opus 5.5"]);
  expect((await model.boundingBox())!.width).toBeLessThan(130);
  await say("どのモデル？");
  await expect(page.locator(".msg.assistant").last()).toContainText("モデルは sonnet です");
  await page.reload();
  await card(page, "乾くと光で分かる").click();
  await expect(model).toHaveValue("sonnet");
  await say("長く話して");
  await expect(page.locator(".msg.assistant").last()).toContainText("長く話しました。");
  const bar = page.getByRole("status", { name: "会話の引き継ぎ" });
  await expect(page.getByRole("button", { name: "送信" })).toBeVisible();
  await expect(bar).toHaveCount(0); // 書き始めるまでは黙っている
  await box.fill("やあ");
  await expect(bar).toContainText("新しい会話で始めます");
  await shot(page, "会話の引き継ぎ", info.project.name);
  await bar.getByRole("button", { name: "前の会話のまま続ける" }).click();
  await expect(bar).toContainText("約18万トークン");
  await bar.getByRole("button", { name: "新しい会話にする" }).click();
  await expect(bar).toContainText("新しい会話で始めます");
  await page.getByRole("button", { name: "送信" }).click();
  await expect(page.locator(".msg.assistant").last()).toContainText("はじめての");
  // 長い会話でモデルを変えたときと、いまの2回
  await expect(page.locator(".handed")).toHaveText(["ここから新しい会話", "ここから新しい会話"]);
  await expect(page.locator(".handed + .msg")).toHaveText(["どのモデル？", "やあ"]);
  expect(await problems(page)).toEqual([]);
  await shot(page, "新しい会話の区切り", info.project.name);
});

test("一覧で頼むと近い作業に続き、タグで分類して絞り込める", async ({ page }, info) => {
  await page.goto("/");
  await page.getByRole("button", { name: "＋新しいマップ" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/^作業マップ/).check();
  await dialog.getByLabel("何を作るか").fill("貯金箱");
  await dialog.getByRole("button", { name: "次へ" }).click();
  await dialog.getByLabel("フォルダ名").fill("list-box");
  await dialog.getByRole("button", { name: "作る" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "一覧", exact: true }).click();
  const list = page.getByRole("region", { name: "作業の一覧" });
  const rows = list.getByRole("listitem");
  await expect(rows).toHaveCount(2);

  // 近い作業がなければ、新しい作業になる
  const box = list.getByLabel("頼みたいこと");
  // 予約の欄は、初めはオフで、送ったあとにもオフへ戻る（予約のつけ方は単体テストで見る）
  await expect(list.getByLabel("予約", { exact: true })).not.toBeChecked();
  await list.getByLabel("モデル").selectOption("sonnet");
  await box.fill("ふたを赤くしたい");
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await list.getByLabel("モデル").selectOption("standard");
  const made = rows.filter({ hasText: "短く：" });
  await expect(made).toContainText("見た目");
  await expect(rows).toHaveCount(3);

  // 近い作業があれば、その会話に続く。始まるまでは行き先が見える
  const waiting = page.getByRole("list", { name: "行き先を決めている頼みごと" });
  await box.fill("「雨ざらしで動く」を調べて");
  await box.press("Enter");
  await expect(waiting).toContainText("雨ざらしで動くの会話に続けます");
  await shot(page, "一覧と行き先", info.project.name);
  await list.getByRole("button", { name: /雨ざらしで動く/ }).click();
  await expect(waiting).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator(".msg.user")).toHaveText("「雨ざらしで動く」を調べて");
  await expect(page.locator(".msg.assistant").last()).toContainText("空でした。", { timeout: 20_000 });
  await expect(rows).toHaveCount(3);

  // タグを付けて絞る
  await page.getByLabel("タグを足す").fill("#丈夫さ");
  await page.getByLabel("タグを足す").press("Enter");
  const sieve = list.getByRole("group", { name: "タグで絞る" });
  await sieve.getByRole("button", { name: /^丈夫さ/ }).click();
  await expect(rows).toHaveCount(1);
  await shot(page, "一覧をタグで絞る", info.project.name);
  await sieve.getByRole("button", { name: "絞り込みをやめる" }).click();
  await sieve.getByRole("button", { name: /^タグなし/ }).click();
  await expect(rows).toHaveCount(1);
  await sieve.getByRole("button", { name: "絞り込みをやめる" }).click();
  await page.getByRole("button", { name: "タグ「丈夫さ」を外す" }).click();
  await expect(sieve.getByRole("button", { name: /^丈夫さ/ })).toHaveCount(0);

  // 合流の相手は地図で選び、やめると一覧に戻る。並べ方はマップごとに覚える
  await rows.filter({ hasText: "短く：" }).getByRole("button").first().click();
  await page.getByLabel("その他の操作").click();
  await page.getByRole("button", { name: "合流させる" }).click();
  await expect(page.locator(".map")).toBeVisible();
  await page.getByRole("button", { name: "やめる" }).click();
  await expect(list).toBeVisible();
  await page.reload();
  await expect(list).toBeVisible();
  // 作業を足す画面でも、近い作業を探せる
  await rows.filter({ hasText: "乾くと光で分かる" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "＋枝を分ける" }).or(page.getByRole("button", { name: "＋次の作業" })).click();
  await expect(dialog.getByLabel("近い作業があれば")).toBeChecked();
  await dialog.getByLabel("何をするか").fill("「乾くと光で分かる」を青に");
  await dialog.getByRole("button", { name: "足して進める" }).click();
  await expect(waiting).toContainText("乾くと光で分かるの会話に続けます");
  await waiting.getByRole("button", { name: "新しい作業にする" }).click();
  await expect(rows).toHaveCount(4);
  await page.getByRole("button", { name: "樹形", exact: true }).click();
  await idle(page);
  expect(await problems(page)).toEqual([]);
});
