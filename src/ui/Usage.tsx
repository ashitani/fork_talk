import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ExtraUsage, LimitKind, Usage, UsageHour } from "../types.ts";
import { api } from "./api.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Range = "day" | "week" | "month";
/** 期間の長さと、棒1本の幅 */
const RANGES: [Range, string, days: number, step: number][] = [["day", "24時間", 1, 1], ["week", "7日", 7, 3], ["month", "30日", 30, 24]];
const LIMITS: Record<LimitKind, string> = { session: "5時間の枠", weekly_all: "1週間の枠" };
const PLOT = { top: 14, bottom: 24, left: 44, right: 14, height: 200 };

const two = (n: number) => String(n).padStart(2, "0");
const clock = (d: Date) => `${d.getHours()}:${two(d.getMinutes())}`;
const day = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
const when = (iso: string) => { const d = new Date(iso); return d.toDateString() === new Date().toDateString() ? clock(d) : `${day(d)} ${clock(d)}`; };
const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString()}`;
/** 追加利用は実際の請求なので、いつも端数まで出す */
const money = (n: number, currency: string) => new Intl.NumberFormat("ja-JP", { style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(n);
const many = (n: number) => (n >= 1e8 ? `${(n / 1e8).toFixed(1)}億` : n >= 1e4 ? `${Math.round(n / 1e4).toLocaleString()}万` : n.toLocaleString());
const nameOf = (place: string) => place.split("/").filter(Boolean).at(-1) ?? place;
const REST = "ほか";

/** 目盛りの上端。切りのよい数にする */
function ceiling(max: number) {
  const unit = 10 ** Math.floor(Math.log10(max || 1));
  return [1, 2, 4, 5, 10].map((k) => k * unit).find((v) => v >= max)!;
}

interface Slot { from: number; to: number; parts: Map<string, number>; total: number }
/** 期間を同じ幅に区切る。区切りは、手元の時計の0時にそろえる */
function slotsOf(hours: UsageHour[], days: number, step: number, group: (place: string) => string): Slot[] {
  const last = new Date();
  last.setMinutes(0, 0, 0);
  last.setHours(Math.floor(last.getHours() / step) * step);
  const slots = Array.from({ length: days * 24 / step }, (_, i): Slot => {
    const at = new Date(last);
    at.setHours(at.getHours() - i * step);
    return { from: at.getTime(), to: at.getTime() + step * HOUR, parts: new Map(), total: 0 };
  }).reverse();
  for (const h of hours) {
    const slot = slots.findLast((s) => s.from <= Date.parse(h.hour));
    if (!slot || !h.cost) continue;
    const key = group(h.place);
    slot.parts.set(key, (slot.parts.get(key) ?? 0) + h.cost);
    slot.total += h.cost;
  }
  return slots;
}

/** 幅に合わせて描く。指した所の説明は tip が返す */
function Plot({ name, from, to, top, unit, ticks, draw, tip }: {
  name: string; from: number; to: number; top: number; unit: (v: number) => string; ticks: number;
  draw: (x: (t: number) => number, y: (v: number) => number, at: number | null) => ReactNode;
  tip: (t: number) => { at: number; body: ReactNode } | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [over, setOver] = useState<number | null>(null);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => setW(box.current!.clientWidth));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const { height, left, right, bottom } = PLOT;
  const x = (t: number) => left + ((t - from) / (to - from)) * (w - left - right);
  const y = (v: number) => height - bottom - (v / top) * (height - bottom - PLOT.top);
  const span = to - from;
  // 横の目盛りは、1日なら4時間ごと、ほかは日ごと（30日なら5日ごと）
  const marks: Date[] = [];
  const m = new Date(from);
  m.setHours(0, 0, 0, 0);
  const jump = span <= DAY ? 4 : span <= 8 * DAY ? 24 : 120;
  for (; m.getTime() <= to; m.setHours(m.getHours() + jump)) if (m.getTime() >= from) marks.push(new Date(m));
  const hit = over === null ? null : tip(over);
  return (
    <div className="plot" ref={box} onPointerLeave={() => setOver(null)}
      onPointerMove={(e) => setOver(from + ((e.clientX - box.current!.getBoundingClientRect().left - left) / (w - left - right)) * span)}>
      {w > 0 && (
        <svg width={w} height={height} role="img" aria-label={name}>
          {Array.from({ length: ticks + 1 }, (_, i) => (top * i) / ticks).map((v) => (
            <g key={v}><line className="grid" x1={left} x2={w - right} y1={y(v)} y2={y(v)} /><text x={left - 8} y={y(v) + 4} textAnchor="end">{unit(v)}</text></g>
          ))}
          {marks.map((d) => x(d.getTime()) < w - right - 12 && <text key={d.getTime()} x={x(d.getTime())} y={height - 6} textAnchor="middle">{span <= DAY ? (d.getHours() ? `${d.getHours()}時` : day(d)) : day(d)}</text>)}
          {draw(x, y, hit?.at ?? null)}
        </svg>
      )}
      {hit && <div className="tip" style={x(hit.at) > w / 2 ? { right: w - x(hit.at) + 14 } : { left: x(hit.at) + 14 }}>{hit.body}</div>}
    </div>
  );
}

export function UsagePage({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<Usage | null>(null);
  const [error, setError] = useState("");
  const [range, setRange] = useState<Range>("day");
  useEffect(() => {
    const load = () => { if (!document.hidden) api.usage().then((u) => { setData(u); setError(""); }, (e: Error) => setError(e.message)); };
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  return (
    <section className="map-list usage" aria-label="Claudeの利用状況">
      <div className="inner">
        <div className="row">
          <h2>Claudeの利用状況</h2>
          <div className="seg" role="group" aria-label="期間">
            {RANGES.map(([r, name]) => <button key={r} aria-pressed={range === r} onClick={() => setRange(r)}>{name}</button>)}
          </div>
          <button onClick={onClose}>地図に戻る</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {data ? <Report data={data} range={range} /> : !error && <p className="hint"><span className="dots">会話記録を数えています</span></p>}
      </div>
    </section>
  );
}

/** 追加利用の、今月の累計と上限。full は、枠を使い切っていて、いまここから使われること */
function Extra({ extra: { enabled, used, cap, currency }, full }: { extra: ExtraUsage; full: boolean }) {
  const percent = cap && used !== null ? (used / cap) * 100 : null;
  return (
    <div className="limit">
      <h3>追加利用（今月）{enabled && full && <small className="now">いま使用中</small>}</h3>
      <p>{used !== null && <b>{money(used, currency)}</b>}<small>{!enabled ? "オフ" : cap === null ? "上限なし" : `上限 ${money(cap, currency)}`}</small></p>
      {enabled && percent !== null && <div className={`gauge ${percent >= 80 ? "high" : ""}`} role="meter" aria-label="追加利用" aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.min(100, percent)}%` }} /></div>}
    </div>
  );
}

function Report({ data, range }: { data: Usage; range: Range }) {
  const [, name, days, step] = RANGES.find(([r]) => r === range)!;
  // 色は30日の合計で決めて、期間を替えても変えない
  const totals = new Map<string, number>();
  for (const h of data.hours) totals.set(h.place, (totals.get(h.place) ?? 0) + (h.cost ?? 0));
  const leaders = [...totals].sort((a, b) => b[1] - a[1]).slice(0, totals.size > 5 ? 4 : 5).map(([p]) => p);
  const color = (place: string) => { const i = leaders.indexOf(place); return i < 0 || i > 3 ? "var(--edge)" : `var(--use-${i + 1})`; };
  const group = (place: string) => (leaders.includes(place) ? place : REST);
  const slots = slotsOf(data.hours, days, step, group);
  const from = slots[0].from;
  const to = slots.at(-1)!.to;
  const recent = data.hours.filter((h) => Date.parse(h.hour) >= from);
  const shown = [...leaders, REST].filter((k) => slots.some((s) => s.parts.get(k)));
  const top = ceiling(Math.max(...slots.map((s) => s.total)));
  const label = (s: Pick<Slot, "from" | "to">) => { const a = new Date(s.from); return step === 24 ? day(a) : `${day(a)} ${a.getHours()}時〜${new Date(s.to).getHours()}時`; };
  const history = data.history.filter((p) => Date.parse(p.at) >= from);
  const currency = data.extra?.currency ?? "USD";
  const extras = data.extras.filter((e) => e.currency === currency && Date.parse(e.at) >= from);
  const before = data.before && data.before.currency === currency && Date.parse(data.before.at) >= from ? data.before : null;
  const extraIn = slots.map(({ from, to }) => ({ from, to, total: extras.filter((e) => Date.parse(e.at) >= from && Date.parse(e.at) < to).reduce((a, e) => a + e.amount, 0) }));
  const unknown = [...new Set(recent.filter((h) => h.cost === null).map((h) => h.model))];
  const sum = (key: (h: UsageHour) => string) => {
    const rows = new Map<string, { calls: number; tokens: number; output: number; cost: number }>();
    for (const h of recent) {
      const r = rows.get(key(h)) ?? { calls: 0, tokens: 0, output: 0, cost: 0 };
      rows.set(key(h), { calls: r.calls + h.calls, tokens: r.tokens + h.tokens, output: r.output + h.output, cost: r.cost + (h.cost ?? 0) });
    }
    return [...rows].sort((a, b) => b[1].cost - a[1].cost);
  };
  const table = (title: string, rows: ReturnType<typeof sum>, first: (k: string) => ReactNode) => (
    <table>
      <thead><tr><th>{title}</th><th>換算額</th><th>応答</th><th>出力</th><th>全トークン</th></tr></thead>
      <tbody>{rows.map(([k, r]) => <tr key={k}><td>{first(k)}</td><td>{usd(r.cost)}</td><td>{r.calls.toLocaleString()}回</td><td>{many(r.output)}</td><td>{many(r.tokens)}</td></tr>)}</tbody>
    </table>
  );
  return (
    <>
      <div className="limits">
        {data.limits.map((l) => (
          <div key={l.kind} className="limit">
            <h3>{LIMITS[l.kind]}</h3>
            <p><b>{Math.round(l.percent)}%</b> 使用{l.resetsAt && <small>{when(l.resetsAt)} に戻る</small>}</p>
            <div className={`gauge ${l.percent >= 80 ? "high" : ""}`} role="meter" aria-label={LIMITS[l.kind]} aria-valuenow={l.percent} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.min(100, l.percent)}%` }} /></div>
          </div>
        ))}
        {data.extra && <Extra extra={data.extra} full={data.limits.some((l) => l.percent >= 100)} />}
        {!data.limits.length && <p className="hint">{data.failed ? "いまの使用率を取れませんでした。Claude Codeにログインしているか確かめてください。" : "このアカウントには、使用率の枠がありません。"}</p>}
      </div>

      <h3>使用率の移り変わり</h3>
      {history.length ? (
        <>
          <Plot name={`使用率の移り変わり（${name}）`} from={from} to={to} top={100} ticks={4} unit={(v) => `${v}%`}
            draw={(x, y, at) => (
              <>
                {at !== null && <line className="cross" x1={x(at)} x2={x(at)} y1={PLOT.top} y2={y(0)} />}
                {(["weekly_all", "session"] as const).map((kind) => {
                  const points = history.filter((p) => p.kind === kind).map((p) => ({ t: Date.parse(p.at), v: p.percent }));
                  // Fork Talk を止めていた間は、線をつながない
                  const d = points.map((p, i) => `${i && p.t - points[i - 1].t < 25 * 60_000 ? "L" : "M"}${x(p.t)} ${y(p.v)}`).join("");
                  const end = points.at(-1);
                  return <g key={kind} className={`line ${kind}`}><path d={d} />{end && <circle cx={x(end.t)} cy={y(end.v)} r={4} />}</g>;
                })}
              </>
            )}
            tip={(t) => {
              const near = history.reduce((a, b) => (Math.abs(Date.parse(b.at) - t) < Math.abs(Date.parse(a.at) - t) ? b : a));
              return { at: Date.parse(near.at), body: <><strong>{when(near.at)}</strong>{history.filter((p) => p.at === near.at).map((p) => <span key={p.kind}><i className={`key ${p.kind}`} />{LIMITS[p.kind]}<b>{Math.round(p.percent)}%</b></span>)}</> };
            }} />
          <ul className="legend">{(["session", "weekly_all"] as const).map((k) => <li key={k}><i className={`key ${k}`} />{LIMITS[k]}</li>)}</ul>
        </>
      ) : <p className="hint">まだ記録がありません。</p>}
      <p className="hint">使用率は、Fork Talkが動いている間、10分ごとに控えています。始める前の分はありません。</p>

      {data.extra && (data.extra.enabled || (data.extra.used ?? 0) > 0 || extras.length > 0) && (
        <>
          <h3>追加利用 <small>{name}で {money(extras.reduce((a, e) => a + e.amount, 0), currency)}</small></h3>
          {extras.length ? (
            <Plot name={`追加利用（${name}）`} from={from} to={to} top={ceiling(Math.max(...extraIn.map((s) => s.total)))} ticks={4} unit={(v) => new Intl.NumberFormat("ja-JP", { style: "currency", currency, currencyDisplay: "narrowSymbol", maximumSignificantDigits: 2 }).format(v)}
              draw={(x, y, at) => extraIn.map((s) => {
                const slot = x(s.to) - x(s.from);
                const w = Math.min(24, Math.max(2, slot - 2));
                return s.total > 0 && <rect key={s.from} className="extra" x={x(s.from) + (slot - w) / 2} y={Math.min(y(s.total), y(0) - 1)} width={w} height={Math.max(1, y(0) - y(s.total))} rx={2} opacity={at === null || (at >= s.from && at < s.to) ? 1 : 0.55} />;
              })}
              tip={(t) => {
                const s = extraIn.find((s) => t >= s.from && t < s.to);
                return s ? { at: (s.from + s.to) / 2, body: <><strong>{label(s)}</strong><span><i className="key extra" />追加利用<b>{money(s.total, currency)}</b></span></> } : null;
              }} />
          ) : <p className="hint">この期間に増えた記録はありません。</p>}
          <p className="hint">枠を超えて使い、サブスクリプションとは別に請求される分です。claude.aiなど、ほかで使った分も入ります。今月の累計を10分ごとに控え、増えた分を出しています。{before && `このほかに、${when(before.at)}に控え始める前の ${money(before.amount, currency)} があります。いつ使ったか分からないので、グラフには入れていません。`}</p>
        </>
      )}

      <h3>使った量 <small>{name}で {usd(recent.reduce((a, h) => a + (h.cost ?? 0), 0))}</small></h3>
      {shown.length ? (
        <>
          <Plot name={`使った量（${name}）`} from={from} to={to} top={top} ticks={4} unit={(v) => `$${Number(v.toPrecision(2))}`}
            draw={(x, y, at) => slots.map((s) => {
              const slot = x(s.to) - x(s.from);
              const w = Math.min(24, Math.max(2, slot - 2));
              const left = x(s.from) + (slot - w) / 2;
              let base = 0;
              const parts = shown.filter((k) => s.parts.get(k));
              return (
                <g key={s.from} opacity={at === null || (at >= s.from && at < s.to) ? 1 : 0.55}>
                  {parts.map((k, i) => {
                    const low = y(base) - (i ? 2 : 0);
                    base += s.parts.get(k)!;
                    const high = Math.min(y(base), low - 1);
                    const r = i === parts.length - 1 ? Math.min(4, w / 2, low - high) : 0;
                    return <path key={k} fill={color(k)} d={`M${left} ${low}V${high + r}q0 ${-r} ${r} ${-r}h${w - r * 2}q${r} 0 ${r} ${r}V${low}Z`} />;
                  })}
                </g>
              );
            })}
            tip={(t) => {
              const s = slots.find((s) => t >= s.from && t < s.to);
              if (!s) return null;
              return { at: (s.from + s.to) / 2, body: <><strong>{label(s)}</strong>{shown.filter((k) => s.parts.get(k)).map((k) => <span key={k}><i className="key" style={{ background: color(k) }} />{nameOf(k)}<b>{usd(s.parts.get(k)!)}</b></span>)}<span>合計<b>{usd(s.total)}</b></span></> };
            }} />
          <ul className="legend">{shown.map((k) => <li key={k}><i className="key" style={{ background: color(k) }} />{nameOf(k)}</li>)}</ul>
        </>
      ) : <p className="hint">この期間には使っていません。</p>}
      <p className="hint">金額は、使ったトークンをAPIの料金に置き換えた目安です。請求額ではなく、枠の中で使った分も追加利用の分も入っています。このパソコンのClaude CodeとFork Talkの分だけで、claude.aiやスマートフォンの分は入りません。
        {unknown.length > 0 && `単価の分からないモデル（${unknown.join("、")}）は0ドルとして数えています。`}</p>
      {recent.length > 0 && (
        <>
          {table("場所", sum((h) => h.place), (k) => <span title={k}><i className="key" style={{ background: color(k) }} />{nameOf(k)}</span>)}
          {table("モデル", sum((h) => h.model), (k) => k.replace("claude-", ""))}
          <details>
            <summary>{step === 24 ? "日" : "時間"}ごとの表</summary>
            <table>
              <thead><tr><th>時間</th>{shown.map((k) => <th key={k}>{nameOf(k)}</th>)}<th>合計</th></tr></thead>
              <tbody>{slots.filter((s) => s.total).reverse().map((s) => <tr key={s.from}><td>{label(s)}</td>{shown.map((k) => <td key={k}>{s.parts.get(k) ? usd(s.parts.get(k)!) : ""}</td>)}<td>{usd(s.total)}</td></tr>)}</tbody>
            </table>
          </details>
        </>
      )}
    </>
  );
}
