import { expect, type Page } from "@playwright/test";

export const idle = async (page: Page) => {
  await page.waitForTimeout(80);
  await expect(page.locator(".map")).toHaveAttribute("data-idle", "true");
};
export const press = async (page: Page, name: string) => {
  await page.getByRole("button", { name, exact: true }).click();
  await idle(page);
};

/** 実際に描かれた矩形で、重なりと文字の欠けを調べる */
export const problems = (page: Page) => page.evaluate(() => {
  const out: string[] = [];
  const items = [...document.querySelectorAll<HTMLElement>(".world .card, .world .fold button, .world .edge-label")]
    .map((el) => ({ el, r: el.getBoundingClientRect(), name: `${el.className}:${el.textContent!.slice(0, 12)}` }));
  items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
    if (a.el.closest(".node") && a.el.closest(".node") === b.el.closest(".node")) return; // 自分のボタン
    if (a.r.right > b.r.left + 0.5 && b.r.right > a.r.left + 0.5 && a.r.bottom > b.r.top + 0.5 && b.r.bottom > a.r.top + 0.5) out.push(`${a.name} × ${b.name}`);
  }));
  // 開閉のボタンは、下か右の縁の上にある
  for (const fold of document.querySelectorAll<HTMLElement>(".world .fold")) {
    const f = fold.getBoundingClientRect();
    const c = fold.parentElement!.querySelector(".card")!.getBoundingClientRect();
    const [x, y] = [f.x + f.width / 2, f.y + f.height / 2];
    if (f.width > c.width / 2 || Math.min(Math.abs(x - c.right), Math.abs(y - c.bottom)) > 1) out.push(`ボタンの位置: ${fold.parentElement!.textContent}`);
  }
  // タグと吹き出しは、カードの中で重ならない
  for (const tags of document.querySelectorAll<HTMLElement>(".world .tags")) {
    const card = tags.closest(".card")!.getBoundingClientRect();
    const rs = [...tags.children].map((el) => el.getBoundingClientRect());
    const talks = tags.querySelector(".talks")?.getBoundingClientRect();
    if (talks && (Math.abs(talks.right - card.right) > 14 || Math.abs(talks.bottom - card.bottom) > 14)) out.push(`吹き出しが右下にない: ${tags.textContent}`);
    if (rs.some((r) => r.right > card.right || r.bottom > card.bottom)) out.push(`はみ出し: ${tags.textContent}`);
  }
  for (const inner of document.querySelectorAll<HTMLElement>(".world .inner")) {
    const box = inner.getBoundingClientRect();
    for (const t of inner.querySelectorAll<HTMLElement>("h2, p")) {
      const r = t.getBoundingClientRect();
      if (r.bottom > box.bottom + 1 || r.right > box.right + 1) out.push(`はみ出し: ${t.textContent!.slice(0, 12)}`);
    }
  }
  return out;
});
