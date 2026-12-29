export interface Device { id: string; label: string }
export interface Mic { track: MediaStreamTrack; device: string; peak: number; stop(): void }

const KEY = "fork-talk-mic";
/** 選んだマイク。空なら自動（macOSの設定に従う） */
export const savedMic = (): string => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } };
export const saveMic = (id: string) => { try { localStorage.setItem(KEY, id); } catch { /* 覚えられなくても使える */ } };

/** BlackHole のように、ほかのアプリの音を流すだけで声の入らない装置 */
export const isVirtual = (label: string) => /virtual|blackhole|soundflower|loopback/i.test(label);

export async function listMics(): Promise<Device[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.label).map((d) => ({ id: d.deviceId, label: d.label }));
}

const open = (id?: string) => navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true });
const missing = (e: unknown) => ["OverconstrainedError", "NotFoundError"].includes((e as Error).name);

/**
 * 何も指定しないと、Chrome は macOS の設定ではなく自分の設定にあるマイクを使う。
 * そこで macOS の既定を指す "default" を名指しする。Safari にはこの ID がないので、ブラウザに任せる
 */
async function choose(id: string): Promise<MediaStream> {
  for (const wanted of id ? [id, "default"] : ["default"]) {
    try { return await open(wanted); } catch (e) { if (!missing(e)) throw e; }
  }
  const stream = await open();
  if (!isVirtual(stream.getAudioTracks()[0].label)) return stream;
  const real = (await listMics()).find((d) => !isVirtual(d.label));
  if (!real) return stream;
  stream.getTracks().forEach((t) => t.stop());
  return open(real.id);
}

export async function openMic(id: string, onLevel: (level: number) => void): Promise<Mic> {
  const stream = await choose(id);
  const track = stream.getAudioTracks()[0];
  const audio = new AudioContext();
  void audio.resume().catch(() => {});
  const meter = audio.createAnalyser();
  audio.createMediaStreamSource(stream).connect(meter);
  const wave = new Float32Array(meter.fftSize);
  const timer = setInterval(() => {
    meter.getFloatTimeDomainData(wave);
    const now = wave.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
    mic.peak = Math.max(mic.peak, now);
    onLevel(now);
  }, 80);
  const mic: Mic = {
    track, peak: 0, device: track.label.replace(/^(既定|Default) - /, "") || "名前の分からないマイク",
    stop: () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); void audio.close().catch(() => {}); },
  };
  return mic;
}

/** 話しても文字が出ないときに、どこで止まっているかを伝える */
export function explainSilence(mic: Pick<Mic, "peak" | "device">): string {
  return mic.peak < 0.02
    ? `マイク「${mic.device}」から音が届いていません。入力欄の下で別のマイクを選んでください`
    : `マイク「${mic.device}」の音は届いていますが、ブラウザの音声認識が文字を返しません`;
}
