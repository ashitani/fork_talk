import { getConnInfo } from "@hono/node-server/conninfo";
import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import QRCode from "qrcode";

export const LAN = process.env.FORK_TALK_LAN === "1";
const KEY = randomBytes(18).toString("base64url");
const same = (a: string) => a.length === KEY.length && timingSafeEqual(Buffer.from(a), Buffer.from(KEY));

/** この Mac からは自由に、LAN からは起動ごとに変わる合鍵つき URL を開いた端末だけ通す */
export const guard: MiddlewareHandler = async (c, next) => {
  const from = getConnInfo(c).remote.address ?? "";
  const local = from === "127.0.0.1" || from === "::1" || from === "::ffff:127.0.0.1";
  if (local) {
    // よそのサイトが名前解決を細工して、この Mac のブラウザ経由で触るのを防ぐ
    const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return c.json({ error: "許可されていない接続元です" }, 403);
  } else {
    const key = c.req.query("key");
    if (key && same(key)) {
      setCookie(c, "fork-talk", KEY, { httpOnly: true, sameSite: "Strict", path: "/", maxAge: 60 * 60 * 24 * 7 });
      return c.redirect("/");
    }
    if (!same(getCookie(c, "fork-talk") ?? "")) return c.text("Mac の画面に出ている QR コードか URL から開いてください", 403);
  }
  if (c.req.method !== "GET" && !c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "JSON で送ってください" }, 415);
  await next();
};

export async function announce(port: number) {
  console.log(`Fork Talk: http://127.0.0.1:${port}`);
  if (!LAN) return;
  const ip = Object.values(networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;
  if (!ip) return console.log("LAN のアドレスが見つかりません。Wi-Fi につながっているか確かめてください");
  const url = `http://${ip}:${port}/?key=${KEY}`;
  console.log(`\nスマートフォンから（同じ Wi-Fi）: ${url}\n${await QRCode.toString(url, { type: "terminal", small: true })}`);
}
