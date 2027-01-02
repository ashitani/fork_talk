// README の動画と写真を撮り直す：npm run shots（ffmpeg が必要）。1つだけなら npm run shots -- create
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator, type Page } from "@playwright/test";

const SIZE = { width: 1280, height: 760 };
const images = join(import.meta.dirname, "../images");
const root = join(import.meta.dirname, "../..");
const tmp = mkdtempSync(join(tmpdir(), "fork-talk-shots-"));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 場面ごとに、その時点の地図が入ったばかりのサーバーを使う */
async function withServer(port: number, scene: string, work: (url: string) => Promise<void>) {
  const url = `http://127.0.0.1:${port}/`;
  const server = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "serve.ts"), mkdtempSync(join(tmp, "db-")), scene],
    { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: ["ignore", "ignore", "inherit"] });
  const ended = new Promise<void>((r) => server.once("exit", () => r()));
  try {
    for (let i = 0; !(await fetch(`${url}api/state`).then((r) => r.ok, () => false)); i++) {
      if (i > 60 || server.exitCode !== null) throw new Error("撮影用のサーバーを起動できません");
      await wait(250);
    }
    await work(url);
  } finally {
    server.kill();
    await ended;
  }
}

const card = (page: Page, text: string) => page.locator(".world .card", { hasText: text });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const idle = async (page: Page) => {
  await wait(150);
  await page.locator('.map[data-idle="true"]').waitFor();
};
/** 「ノードに分ける」の返事は一度に届くので、文面で待つ */
const edited = async (page: Page) => {
  await page.getByText("実行した操作：").waitFor();
  await idle(page);
};
const answered = async (page: Page) => {
  await button(page, "停止").waitFor();
  await button(page, "送信").waitFor();
  await idle(page);
};

/** 画面には写らないマウスの代わりに、矢印を描く */
const drawCursor = () => addEventListener("DOMContentLoaded", () => {
  const el = document.createElement("div");
  el.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2v17l4.500-4 2.800 6.500 3-1.300-2.800-6.400H18Z" fill="#17262c" stroke="#fff" stroke-width="1.500"/></svg>';
  el.style.cssText = "position:fixed;left:-50px;top:0;z-index:99;pointer-events:none;transition:scale .12s;transform-origin:4px 2px";
  document.body.append(el);
  addEventListener("mousemove", (e) => { el.style.left = `${e.clientX - 4}px`; el.style.top = `${e.clientY - 2}px`; }, true);
  addEventListener("mousedown", () => { el.style.scale = "0.75"; }, true);
  addEventListener("mouseup", () => { el.style.scale = "1"; }, true);
});

interface Stage { page: Page; click: (target: Locator) => Promise<void>; type: (text: string) => Promise<void> }

/** 1場面を GIF にする。ready は撮り始める前の支度 */
const film = (name: string, ready: (page: Page) => Promise<void>, play: (stage: Stage) => Promise<void>) => async (url: string) => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: SIZE, colorScheme: "light", locale: "ja-JP" });
  await page.addInitScript(drawCursor);
  await page.goto(url);
  await idle(page);
  await ready(page);
  await idle(page);

  let at = { x: 640, y: 700 };
  const click = async (target: Locator) => {
    const b = (await target.boundingBox())!;
    const to = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    for (let i = 1; i <= 24; i++) {
      const k = (1 - Math.cos((Math.PI * i) / 24)) / 2;
      await page.mouse.move(at.x + (to.x - at.x) * k, at.y + (to.y - at.y) * k);
      await wait(16);
    }
    at = to;
    await wait(180);
    await page.mouse.down();
    await wait(110);
    await page.mouse.up();
  };
  const type = async (text: string) => {
    await click(page.getByLabel("メッセージ"));
    await page.keyboard.type(text, { delay: 18 });
    await wait(300);
    await click(button(page, "送信"));
  };
  await page.mouse.move(at.x, at.y);

  const frames: { file: string; at: number }[] = [];
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    const file = join(tmp, `${name}${String(frames.length).padStart(5, "0")}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ file, at: metadata.timestamp! });
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "png" });

  await play({ page, click, type });
  await cdp.send("Page.stopScreencast");
  const end = Date.now() / 1000;
  await browser.close();

  const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, (frames[i + 1]?.at ?? end) - f.at).toFixed(4)}`);
  writeFileSync(join(tmp, `${name}.txt`), `${list.join("\n")}\nfile '${frames.at(-1)!.file}'\n`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(tmp, `${name}.txt`),
    "-vf", "fps=12,split[a][b];[a]palettegen=max_colors=96:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle",
    join(images, `${name}.gif`)], { stdio: "inherit" });
};

const whole = async (page: Page) => { await button(page, "全体").click(); await idle(page); };

/** README の題字。アプリは使わず、title.html を写すだけ */
async function title() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 2 });
    await page.goto(`file://${join(import.meta.dirname, "title.html")}`);
    await page.locator(".title").screenshot({ path: join(images, "title.png"), omitBackground: true });
  } finally {
    await browser.close();
  }
}

/** 長い一本道の会話から、地図ができる。最後の質問は、撮り始める前に済ませておく */
const create = film("create", async (page) => {
  await card(page, "傘を再発明する").click();
  await page.getByLabel("メッセージ").fill("気象コントロールみたいなのも方向としてはありか。技術的に可能なのかしらんけど。");
  await button(page, "送信").click();
  await answered(page);
  await button(page, "ノードに分ける").waitFor();
  await page.locator(".scroll").evaluate((el) => { el.scrollTop = 0; });
}, async ({ page, click }) => {
  await wait(700);
  const goal = await page.locator(".scroll").evaluate((el) => el.scrollHeight - el.clientHeight);
  for (let i = 1; i <= 50; i++) {
    await page.locator(".scroll").evaluate((el, top) => { el.scrollTop = top; }, goal * (1 - Math.cos((Math.PI * i) / 50)) / 2);
    await wait(25);
  }
  await wait(400);
  await click(button(page, "ノードに分ける"));
  await edited(page);
  await click(button(page, "全体"));
  await idle(page);
  await wait(2500);
});

/** ノードを移ると会話も切り替わり、どこからでも話し始められる */
const nodes = film("nodes", async (page) => {
  await whole(page);
  for (let i = 0; i < 2; i++) await page.getByLabel("拡大").click();
}, async ({ page, click, type }) => {
  await wait(500);
  for (const name of ["さしているあいだを快適にする", "さしたあとの不快を減らす"]) {
    await click(card(page, name));
    await page.locator(".msg").first().waitFor();
    await idle(page);
    await wait(1100);
  }
  await click(card(page, "片手がふさがるのを防ぐ"));
  await idle(page);
  await wait(300);
  await type("なんかいい方法あるかな。ドローン的なもので浮かすとか？");
  await answered(page);
  await wait(1800);
});

/** 話して決めたとおりに、地図が組み替わる */
const regroup = film("regroup", async (page) => {
  await card(page, "傘を再発明する").click();
  await page.locator(".msg").first().waitFor();
  await whole(page);
}, async ({ page, click, type }) => {
  await wait(2500);
  await type("それでわけて");
  await edited(page);
  await wait(300);
  await click(button(page, "全体"));
  await idle(page);
  await wait(3000);
});

const widen = film("widen", async (page) => {
  await whole(page);
  await card(page, "片手がふさがるのを防ぐ").click();
  await page.getByTitle("等倍に戻す").click();
}, async ({ page, click }) => {
  await wait(1800);
  await click(button(page, "広げて"));
  await answered(page);
  await wait(3000);
});

const focus = film("focus", whole, async ({ page, click }) => {
  await wait(1200);
  await click(card(page, "柄に前腕の輪を付けた傘"));
  await idle(page);
  await wait(500);
  await click(page.getByRole("group", { name: "注目度" }).getByRole("button", { name: "注目" }));
  await wait(900);
  await click(button(page, "注目だけ"));
  await idle(page);
  await wait(300);
  await click(button(page, "全体"));
  await idle(page);
  await wait(3000);
});

/** 横に並べた、ダークモードの写真。字が読めるよう、地図の所だけを撮る */
async function photo(url: string) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 2, colorScheme: "dark", locale: "ja-JP" });
  await page.goto(url);
  await idle(page);
  await button(page, "横").click();
  await whole(page);
  await page.locator(".map").screenshot({ path: join(images, "horizontal.png") });
  await browser.close();
}

/** 作業マップの写真。地図と、同じ作業を並べた一覧 */
const board = (name: string, shape?: string) => async (url: string) => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 2, colorScheme: "light", locale: "ja-JP" });
  await page.goto(url);
  await idle(page);
  if (shape) await button(page, shape).click();
  else await whole(page);
  await wait(500);
  await page.screenshot({ path: join(images, `${name}.png`) });
  await browser.close();
};

mkdirSync(images, { recursive: true });
try {
  const scenes: [name: string, scene: string, shoot: (url: string) => Promise<void>][] = [
    ["create", "create", create], ["nodes", "nodes", nodes], ["regroup", "regroup", regroup], ["widen", "widen", widen], ["focus", "focus", focus], ["horizontal", "focus", photo], ["work", "work", board("work")], ["list", "work", board("list", "一覧")],
  ];
  const wanted = scenes.filter(([name]) => process.argv.length < 3 || process.argv.includes(name));
  // 2つずつ並べて撮る。片方が失敗しても、もう片方のサーバーを止めるまで待つ
  const lane = async (port: number) => { for (let next = wanted.shift(); next; next = wanted.shift()) await withServer(port, next[1], next[2]); };
  const done = await Promise.allSettled([lane(5192), lane(5193), ...(process.argv.length < 3 || process.argv.includes("title") ? [title()] : [])]);
  for (const d of done) if (d.status === "rejected") throw d.reason;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
