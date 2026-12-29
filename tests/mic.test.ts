import { expect, it } from "vitest";
import { explainSilence, isVirtual } from "../src/ui/mic.ts";

it("文字が出ない理由を、音が届いているかどうかで言い分ける", () => {
  const mic = (peak: number, device: string) => ({ peak, device });
  expect(explainSilence(mic(0.001, "ヘッドホン"))).toContain("「ヘッドホン」から音が届いていません");
  expect(explainSilence(mic(0.4, "内蔵"))).toContain("ブラウザの音声認識が文字を返しません");
});

it("声の入らない仮想マイクを見分ける", () => {
  expect(["BlackHole 2ch (Virtual)", "Headphones (Bluetooth)", "MacBook Proのマイク (Built-in)"].map(isVirtual)).toEqual([true, false, false]);
});
