import { expect, test, type Page } from "@playwright/test";
import { idle, press, problems } from "./helpers.ts";

test.describe.configure({ mode: "serial" });
const card = (page: Page, text: string) => page.locator(".world .card", { hasText: text });
const box = (page: Page) => page.getByLabel("メッセージ");
const send = async (page: Page, text: string) => {
  await box(page).fill(text);
  await box(page).press("Enter");
};

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await press(page, "全部開く");
});

test("ノードで会話し、出そろった選択肢をまとめてノードに分ける", async ({ page }, info) => {
  const split = page.getByRole("button", { name: "ノードに分ける" });
  await card(page, "置き場所の候補を試す").click();
  for (const t of ["一つ目", "二つ目", "案が三つ"]) {
    await expect(split).toHaveCount(0);
    await send(page, t);
    await expect(page.getByText(`「${t}」への返事です。`)).toBeVisible();
    await expect(page.getByRole("button", { name: "送信" })).toBeVisible();
  }
  await expect(split).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".msg", { hasText: "suggest" })).toHaveCount(0);
  await idle(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-会話.png` });
  await split.click();
  await expect(page.getByTestId("count")).toContainText("/20");
  await expect(split).toHaveCount(0);
  await press(page, "全部開く");
  // 会話の量は吹き出しで出し、ありふれたタグは出さない
  await expect(card(page, "置き場所の候補を試す").locator(".talks")).toHaveText("4");
  await expect(card(page, "乙の案").locator(".talks, .tag")).toHaveCount(0);
  await expect(page.locator(".world .tag")).toHaveCount(0);
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-吹き出し.png` });
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.getByTestId("count")).toContainText("/17");
});

test("日本語の変換を確定する Enter では送らない。Shift+Enter は改行", async ({ page }) => {
  await card(page, "室内に照明は必要か").click();
  await box(page).fill("へんかん");
  await box(page).evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
    const safari = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(safari, "keyCode", { value: 229 });
    el.dispatchEvent(safari);
  });
  await expect(box(page)).toHaveValue("へんかん");
  await box(page).press("Shift+Enter");
  await expect(box(page)).toHaveValue("へんかん\n");
  await expect(page.locator(".msg")).toHaveCount(0);
});

test("失敗は理由が見え、停止もできる", async ({ page }) => {
  await card(page, "室内に照明は必要か").click();
  await send(page, "失敗して");
  await expect(page.getByText("利用枠の上限に達しました")).toBeVisible();
  await expect(page.getByRole("button", { name: "もう一度答えてもらう" })).toBeVisible();
  await send(page, "ゆっくり");
  await expect(page.locator(".msg.assistant")).toContainText("ああ");
  // 別のノードへ移って戻っても、返答は続いている
  await card(page, "日当たりで場所を選ぶ").click();
  await card(page, "室内に照明は必要か").click();
  await expect(page.locator(".msg.assistant")).toContainText("ああ");
  await page.getByRole("button", { name: "停止" }).click();
  await expect(page.getByRole("button", { name: "送信" })).toBeVisible();
});

test("隙間を探し、候補を承認・却下する", async ({ page }, info) => {
  await page.getByRole("button", { name: "隙間を埋める" }).click();
  await expect(page.getByText("補完の候補を2件")).toBeVisible();
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await expect(page.getByTestId("count")).toHaveText("ノード 17/17");
  await page.screenshot({ path: `test-results/shots/${info.project.name}-候補.png` });
  await page.getByRole("button", { name: "承認して掘り下げる" }).click();
  await expect(page.getByTestId("count")).toHaveText("ノード 20/20");
  await expect(card(page, "AIの論点")).toBeVisible();
  // 余白を押すと選択が外れ、残りの候補の一覧が出る
  await page.locator(".map").click({ position: { x: 5, y: 5 } });
  await page.getByRole("button", { name: "橋渡し乙" }).last().click();
  await page.getByRole("button", { name: "却下する" }).click();
  await expect(card(page, "橋渡し乙")).toHaveCount(0);
  await idle(page);
  expect(await problems(page)).toEqual([]);
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.getByTestId("count")).toHaveText("ノード 17/17");
});

test("一番上のノードで地図全体を整理し、1回で戻す。直した後はルールの案も頼める", async ({ page }, info) => {
  await card(page, "ベランダの家庭菜園").click();
  await send(page, "操作の話をまとめて");
  await expect(page.getByText("実行した操作：")).toBeVisible();
  await expect(page.getByRole("button", { name: "今の指摘をルールに足す" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId("count")).toHaveText("ノード 18/18");
  await idle(page);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-整理.png` });
  expect(await problems(page)).toEqual([]);
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.getByTestId("count")).toHaveText("ノード 17/17");
});

test("書きかけはチャットごとに残り、ノードのチャットからも地図を変えられる", async ({ page }) => {
  const talk = () => card(page, "室内に照明は必要か").click();
  await talk();
  await box(page).fill("書きかけ甲");
  await card(page, "日当たりで場所を選ぶ").click();
  await expect(box(page)).toHaveValue("");
  await box(page).fill("書きかけ乙");
  await page.reload();
  await press(page, "全部開く");
  await talk();
  await expect(box(page)).toHaveValue("書きかけ甲");
  await send(page, "操作の話をまとめて");
  await expect(page.getByText("実行した操作：")).toBeVisible();
  await expect(page.getByTestId("count")).toHaveText("ノード 18/18");
  await expect(box(page)).toHaveValue("");
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.getByTestId("count")).toHaveText("ノード 17/17");
  // 送った分は書きかけに残らない
  await card(page, "日当たりで場所を選ぶ").click();
  await talk();
  await expect(box(page)).toHaveValue("");
});

test("入力欄は書いた量に合わせて伸び、つまんで決めた高さは残る", async ({ page }, info) => {
  await card(page, "室内に照明は必要か").click();
  const height = async () => (await box(page).boundingBox())!.height;
  const start = await height();
  expect(start).toBeGreaterThan(110);
  await box(page).fill("あ\n".repeat(7));
  const grown = await height();
  expect(grown).toBeGreaterThan(start + 60);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-入力欄.png` });
  await box(page).fill("");
  expect(await height()).toBe(start);

  const grip = page.getByRole("separator", { name: "入力欄の高さ" });
  const drag = async (dy: number) => {
    const g = (await grip.boundingBox())!;
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + dy, { steps: 5 });
    await page.mouse.up();
  };
  await drag(-150);
  expect(await height()).toBe(start + 150);
  await card(page, "日当たりで場所を選ぶ").click();
  expect(await height()).toBe(start + 150);
  await page.reload();
  await press(page, "全部開く");
  await card(page, "室内に照明は必要か").click();
  expect(await height()).toBe(start + 150);
  // 上限まで引いても、送信ボタンと会話の場所は残る
  await drag(-700);
  await expect(page.getByRole("button", { name: "送信" })).toBeInViewport({ ratio: 1 });
  expect((await page.locator(".scroll").boundingBox())!.height).toBeGreaterThan(100);
  await drag(-50);
  await drag(60);
  expect(await height()).toBeLessThan(900 * 0.55 - 50);
  await grip.dblclick();
  expect(await height()).toBe(start);
});

test("書き出したファイルを読み込むと新しいマップになる", async ({ page }) => {
  await page.getByLabel("マップの操作").click();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByText("JSONに書き出す").click()]);
  await page.locator('input[type="file"]').setInputFiles(await file.path());
  await expect(page.getByLabel("マップ", { exact: true }).locator("option")).toHaveCount(2);
  await expect(page.getByTestId("count")).toContainText("/17");
});

test("音声で入力する。オンは続き、沈黙で切れても続き、送信後の結果は混ざらない", async ({ page }) => {
  await page.addInitScript(() => {
    class Fake {
      onresult: ((e: object) => void) | null = null; onend: (() => void) | null = null; onerror: ((e: object) => void) | null = null;
      start(track?: object) { Object.assign(window, { rec: this, track }); }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
      hear(...t: string[]) { this.onresult?.({ results: t.map((transcript) => [{ transcript }]) }); }
    }
    Object.assign(window, { SpeechRecognition: Fake, webkitSpeechRecognition: Fake, asked: [] });
    Object.defineProperty(navigator, "mediaDevices", { value: {
      getUserMedia: async (c: { audio: { deviceId?: { exact: string } } }) => {
        (window as unknown as { asked: unknown[] }).asked.push(c.audio.deviceId?.exact);
        return new AudioContext().createMediaStreamDestination().stream;
      },
      enumerateDevices: async () => [["default", "既定 - 内蔵"], ["hole", "BlackHole 2ch (Virtual)"], ["in", "内蔵"]].map(([deviceId, label]) => ({ kind: "audioinput", deviceId, label })),
    } });
  });
  type W = { rec: { hear(...t: string[]): void; onend(): void; onerror(e: object): void }; old: W["rec"]; sent: W["rec"]; asked: string[]; track?: object };
  const ready = page.getByPlaceholder("話してください…");
  await page.reload();
  await press(page, "全部開く");
  await page.locator('[data-node="2"] .card').click();
  const mic = page.getByRole("button", { name: "音声入力" });
  await box(page).fill("前置き。");
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  await expect(ready).toBeVisible();
  // Chrome任せにせず macOS の既定を名指しし、その音を認識へ渡す
  expect(await page.evaluate(() => [(window as unknown as W).asked, !!(window as unknown as W).track])).toEqual([["default"], true]);
  await page.evaluate(() => (window as unknown as W).rec.hear("苗を分けて", "日なたに置く"));
  await expect(box(page)).toHaveValue("前置き。苗を分けて日なたに置く");
  await page.waitForTimeout(1100);
  await page.evaluate(() => { const w = window as unknown as W; w.old = w.rec; w.rec.onend(); });
  expect(await page.evaluate(() => (window as unknown as W).old !== (window as unknown as W).rec)).toBe(true);
  await page.evaluate(() => (window as unknown as W).rec.hear("ことにする"));
  await expect(box(page)).toHaveValue("前置き。苗を分けて日なたに置くことにする");
  await page.evaluate(() => { const w = window as unknown as W; w.sent = w.rec; });
  await box(page).press("Enter");
  await page.evaluate(() => (window as unknown as W).sent.hear("遅れて届いた声"));
  await expect(box(page)).toHaveValue("");
  // オンのまま、次の発言を空の欄から聞き取る
  await expect(mic).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(() => { const w = window as unknown as W; return w.rec !== w.sent; })).toBe(true);
  await page.evaluate(() => (window as unknown as W).rec.hear("次の話"));
  await expect(box(page)).toHaveValue("次の話");
  // 手で直すと、直した文章の続きになる
  await page.evaluate(() => { const w = window as unknown as W; w.sent = w.rec; });
  await box(page).fill("直した。");
  await expect.poll(() => page.evaluate(() => { const w = window as unknown as W; return w.rec !== w.sent; })).toBe(true);
  await page.evaluate(() => (window as unknown as W).rec.hear("続き"));
  await expect(box(page)).toHaveValue("直した。続き");
  // 別のチャットへ移っても、読み込み直しても続く。切ればそのまま
  await card(page, "ベランダの家庭菜園").click();
  await expect(ready).toBeVisible();
  await page.reload();
  await card(page, "ベランダの家庭菜園").click();
  await expect(ready).toBeVisible();
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await press(page, "全部開く");
  await page.locator('[data-node="2"] .card').click();
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("「前置き。苗を分けて日なたに置くことにする」への返事です。")).toBeVisible();

  // 空の結果しか返らないときは、黙っていないで知らせる。文字が届いたら消す
  await box(page).fill("");
  await mic.click();
  await expect(ready).toBeVisible();
  await page.evaluate(() => (window as unknown as W).rec.hear("", ""));
  const silence = page.getByText(/文字を返しません|音が届いていません/);
  await expect(silence).toBeVisible({ timeout: 8000 });
  await page.evaluate(() => (window as unknown as W).rec.hear("", "届いた"));
  await expect(silence).toBeHidden();
  await expect(box(page)).toHaveValue("届いた");
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "false");
  await box(page).fill("");

  // 選んだマイクは覚えておき、聞き取り中に替えたらすぐ切り替わる
  await mic.click();
  await expect(ready).toBeVisible();
  await page.getByLabel("マイク", { exact: true }).selectOption({ label: "内蔵" });
  await expect.poll(() => page.evaluate(() => (window as unknown as W).asked.at(-1))).toBe("in");
  await expect(ready).toBeVisible();
  await mic.click();
  await expect(mic).toHaveAttribute("aria-pressed", "false");

  await mic.click();
  await expect(ready).toBeVisible();
  await page.evaluate(() => { const { rec } = window as unknown as W; rec.onerror({ error: "not-allowed" }); rec.onend(); });
  await expect(page.getByText("マイクの使用が許可されていません")).toBeVisible();
  await expect(mic).toHaveAttribute("aria-pressed", "false");
});

test("要旨の後ろのボタンで、会話と枝の内容から要旨をまとめ直す", async ({ page }, info) => {
  const refresh = page.getByRole("button", { name: "要旨を更新" });
  const gist = page.locator(".about .gist");
  // まとめる中身がないうちは押せない
  await card(page, "水の量は土で確かめる").click();
  await expect(refresh).toBeDisabled();
  await send(page, "水の話");
  await expect(page.getByText("「水の話」への返事です。")).toBeVisible();
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect(gist).toHaveText("まとめ：会話1件、枝なし");
  await expect(card(page, "水の量は土で確かめる")).toBeVisible();
  await page.screenshot({ path: `test-results/shots/${info.project.name}-要旨.png` });
  await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(gist).not.toHaveText(/まとめ/);
});

test("マップ作りのルールを画面で直すと、AIに渡る", async ({ page }, info) => {
  const open = async () => {
    await page.getByLabel("マップの操作").click();
    await page.getByRole("button", { name: "マップ作りのルール" }).click();
  };
  await open();
  const rules = page.getByLabel("ルール", { exact: true });
  await expect(rules).toHaveValue(/1つの階層は5個以下/);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-ルール.png` });
  await rules.fill("- 見出しは問いにする");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(rules).toHaveCount(0);
  await page.reload();
  await open();
  await expect(rules).toHaveValue("- 見出しは問いにする");
  await page.getByRole("button", { name: "やめる" }).click();
  await card(page, "ベランダの家庭菜園").click();
  await send(page, "ルールは？");
  await expect(page.getByText("守るルール：- 見出しは問いにする")).toBeVisible();
});

test("チャットの指摘をルールの案にし、確かめてから入れる", async ({ page }, info) => {
  await card(page, "ベランダの家庭菜園").click();
  await send(page, "今の指摘をルールに足して");
  const proposal = page.getByLabel("ルールの案");
  await expect(proposal).toContainText("書き直したルール");
  await expect(proposal.getByRole("button", { name: "ルールに入れる" })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `test-results/shots/${info.project.name}-ルールの案.png` });
  await page.reload();
  await card(page, "ベランダの家庭菜園").click();
  await page.getByRole("button", { name: "ルールに入れる" }).click();
  await expect(proposal).toHaveCount(0);
  await expect(page.locator(".msg.assistant").last()).toContainText("マップ作りのルールに入れました");
  await page.getByLabel("マップの操作").click();
  await page.getByRole("button", { name: "マップ作りのルール" }).click();
  await expect(page.getByLabel("ルール", { exact: true })).toHaveValue("- 書き直したルール\n- 新しい ルール");
});

test("「広げて」と頼めて、地図は勝手に変わらない", async ({ page }, info) => {
  const widen = page.getByRole("button", { name: "広げて", exact: true });
  await card(page, "種からの収穫は遠い").click();
  await widen.click();
  await expect(page.getByText("「広げて」への返事です。")).toBeVisible();
  await expect(page.getByRole("button", { name: "送信" })).toBeVisible();
  const [left, right] = [(await widen.boundingBox())!, (await page.getByRole("button", { name: "送信" }).boundingBox())!];
  expect(Math.abs(left.y + left.height / 2 - right.y - right.height / 2)).toBeLessThan(6);
  expect(left.x + left.width).toBeLessThan(right.x);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-広げて.png` });
  await expect(page.getByTestId("count")).toHaveText(/\/17$/);
});

test("注目度を付けると地図の見え方が変わり、もう一度押すと戻る", async ({ page }, info) => {
  const a = page.locator(".world .node", { hasText: "種からの収穫は遠い" });
  const b = page.locator(".world .node", { hasText: "室内に照明は必要か" });
  const level = (name: string) => page.getByRole("group", { name: "注目度" }).getByRole("button", { name });
  await a.locator(".card").click();
  await level("注目").click();
  await expect(level("注目")).toHaveAttribute("aria-pressed", "true");
  await expect(a.getByRole("img", { name: "注目" })).toBeVisible();
  await b.locator(".card").click();
  await level("微妙").click();
  await expect(b).toHaveClass(/faint/);
  await idle(page);
  expect(await problems(page)).toEqual([]);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-注目度.png` });
  await level("微妙").click();
  await expect(b).not.toHaveClass(/faint/);
  // 話して付ける
  await send(page, "これは面白い");
  await expect(page.getByText("を「注目」にしました")).toBeVisible();
  await expect(b.getByRole("img", { name: "注目" })).toBeVisible();
  // 注目したノードまでの道すじだけを残して閉じる
  const count = page.getByTestId("count");
  await press(page, "注目だけ");
  await expect(a).toBeVisible();
  await expect(b).toBeVisible();
  await expect(card(page, "置き場所の候補を試す")).toHaveCount(0);
  expect(await problems(page)).toEqual([]);
  await page.screenshot({ path: `test-results/shots/${info.project.name}-注目だけ.png` });
  // 共通の親の会話が開き、見比べを誘う。別のノードへ移ると消える
  const offer = page.getByRole("group", { name: "注目したノード" });
  const parent = page.locator(".about h2");
  await expect(parent).toHaveText("日当たりで場所を選ぶ");
  await expect(offer).toContainText("注目の2つを");
  await expect(offer).toBeInViewport({ ratio: 1 });
  await a.locator(".card").click();
  await expect(offer).toHaveCount(0);
  await card(page, "日当たりで場所を選ぶ").click();
  await expect(parent).toHaveText("日当たりで場所を選ぶ");
  await expect(offer).toHaveCount(0);
  await press(page, "注目だけ");
  await offer.getByRole("button", { name: "見比べる" }).click();
  await expect(offer).toHaveCount(0);
  await expect(page.locator(".msg.user").last()).toHaveText(/^注目した「.+」「.+」を見比べて$/);
  await expect(page.locator(".msg.assistant").last()).toContainText("への返事です。");
  await expect(page.getByRole("button", { name: "送信" })).toBeVisible();
  await press(page, "全部開く");
  await expect(count).toHaveText("ノード 17/17");
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "元に戻す" }).click();
  await expect(page.locator(".world .star")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "注目だけ" })).toBeDisabled();
});

test("3回話して別のノードへ移ると要旨が書き直され、前の要旨に戻せる", async ({ page }, info) => {
  const gist = page.locator(".about .gist");
  await card(page, "育つのは遅く傷むのは早い").click();
  const was = await gist.innerText();
  for (const t of ["一つ目", "二つ目", "三つ目"]) {
    await send(page, t);
    await expect(page.getByText(`「${t}」への返事です。`)).toBeVisible();
    await expect(page.getByRole("button", { name: "送信" })).toBeVisible();
  }
  await expect(gist).toHaveText(was);
  const renewed = page.waitForResponse((r) => r.url().endsWith("/api/gist/refresh"));
  await card(page, "種からの収穫は遠い").click();
  expect(await (await renewed).json()).toEqual({ changed: true });
  await card(page, "育つのは遅く傷むのは早い").click();
  await expect(gist).toContainText("まとめ：会話3件");
  await page.screenshot({ path: `test-results/shots/${info.project.name}-自動の要旨.png` });
  await page.getByRole("button", { name: "前の要旨に戻す" }).click();
  await expect(gist).toHaveText(was);
});
