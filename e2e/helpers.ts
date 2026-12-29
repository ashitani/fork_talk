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
  // 見出しと吹き出しはカードに収まり、吹き出しは見出しの最後の行の右端にある
  for (const card of document.querySelectorAll<HTMLElement>(".world .card")) {
    const box = card.getBoundingClientRect();
    const h = card.querySelector("h2")!;
    const r = h.getBoundingClientRect();
    if (r.bottom > box.bottom + 1 || r.right > box.right + 1) out.push(`はみ出し: ${h.textContent}`);
    const talks = card.querySelector(".talks")?.getBoundingClientRect();
    if (!talks) continue;
    const text = document.createRange();
    text.setStart(h.firstChild!, h.firstChild!.textContent!.length - 1);
    text.setEnd(h.firstChild!, h.firstChild!.textContent!.length);
    const end = text.getBoundingClientRect();
    if (talks.top > end.bottom || talks.bottom < end.top || talks.left < end.right || Math.abs(talks.right - box.right) > 18) out.push(`吹き出しの位置: ${h.textContent}`);
  }
  return out;
});
