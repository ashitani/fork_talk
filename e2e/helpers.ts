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
  const items = [...document.querySelectorAll<HTMLElement>(".world .card, .world .badge, .world .frame-label, .world .edge-label")]
    .map((el) => ({ el, r: el.getBoundingClientRect(), name: `${el.className}:${el.textContent!.slice(0, 12)}` }));
  items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
    if (a.el.parentElement === b.el.parentElement && a.el.closest(".node")) return; // 自分のバッジ
    if (a.r.right > b.r.left + 0.5 && b.r.right > a.r.left + 0.5 && a.r.bottom > b.r.top + 0.5 && b.r.bottom > a.r.top + 0.5) out.push(`${a.name} × ${b.name}`);
  }));
  for (const inner of document.querySelectorAll<HTMLElement>(".world .inner")) {
    const box = inner.getBoundingClientRect();
    for (const t of inner.querySelectorAll<HTMLElement>("h2, p")) {
      const r = t.getBoundingClientRect();
      if (r.bottom > box.bottom + 1 || r.right > box.right + 1) out.push(`はみ出し: ${t.textContent!.slice(0, 12)}`);
    }
  }
  return out;
});
