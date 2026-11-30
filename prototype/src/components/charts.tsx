import { useLayoutEffect, useRef, useState } from "react";
import type { MatchResult } from "../engine/types";
import { histogram, simulatedAssessRates } from "../engine/pricing";
import { median } from "../engine/format";

// Hand-drawn SVG charts. The viewBox width follows the container, so one
// viewBox unit is one CSS pixel and tick labels keep their real size on
// phones. Text colors come from theme tokens; every chart has an aria-label.

function useWidth(initial = 560) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(Math.max(260, Math.round(el.getBoundingClientRect().width)));
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Dot plot of past winners' and runners-up technical scores. */
export function TechScoreChart({
  scores,
  maxTech,
  pricePoints,
}: {
  scores: { winner: number; runnerUp: number }[];
  maxTech: number;
  pricePoints: number;
}) {
  const [ref, W] = useWidth();
  const all = scores.flatMap((s) => [s.winner, s.runnerUp]);
  const lo = Math.floor(Math.min(...all) - 1);
  const hi = Math.ceil(Math.max(...all) + 1);
  const rowH = 32;
  const padL = W < 420 ? 52 : 64;
  const padR = 18;
  const top = 18;
  const H = top + scores.length * rowH + 30;
  const x = (v: number) => padL + ((v - lo) / Math.max(hi - lo, 1)) * (W - padL - padR);
  const ticks: number[] = [];
  for (let t = lo; t <= hi; t++) ticks.push(t);
  const step = (W - padL - padR) / ticks.length < 34 ? 2 : 1;
  const close = scores.filter((s) => s.winner - s.runnerUp < 1).length;
  return (
    <figure className="chart">
      <div className="chart__frame" ref={ref}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width={W}
          height={H}
          className="chart__svg"
          role="img"
          aria-label={`과거 유사 사업 ${scores.length}건의 기술점수. 1위와 2위 차이가 1점 미만인 사업이 ${close}건입니다.`}
        >
          {ticks
            .filter((_, i) => i % step === 0)
            .map((t) => (
              <g key={t}>
                <line x1={x(t)} x2={x(t)} y1={top - 6} y2={H - 26} className="chart__grid" />
                <text x={x(t)} y={H - 9} textAnchor="middle" className="chart__tick">
                  {t}
                </text>
              </g>
            ))}
          {scores.map((s, i) => {
            const y = top + i * rowH + rowH / 2;
            const tight = s.winner - s.runnerUp < 1;
            return (
              <g key={i}>
                <text x={padL - 12} y={y + 4} textAnchor="end" className="chart__label">
                  {`사업 ${i + 1}`}
                </text>
                <line x1={x(s.runnerUp)} x2={x(s.winner)} y1={y} y2={y} className={`chart__gap${tight ? " is-tight" : ""}`} />
                <circle cx={x(s.runnerUp)} cy={y} r={5.5} className="chart__dot chart__dot--runner" />
                <circle cx={x(s.winner)} cy={y} r={6.5} className="chart__dot chart__dot--winner" />
              </g>
            );
          })}
        </svg>
      </div>
      <figcaption className="chart__cap">
        <span className="legend">
          <i className="legend__dot legend__dot--winner" /> 1위 기술점수
        </span>
        <span className="legend">
          <i className="legend__dot legend__dot--runner" /> 2위
        </span>
        <span className="legend">
          <i className="legend__gap" /> 차이 1점 미만
        </span>
        <span className="chart__note">
          기술 {maxTech}점 만점 · 가격 {pricePoints}점. {scores.length}건 중 {close}건은 1·2위 기술점수 차이가 1점 미만이라 가격점수로 순위가 바뀔 수
          있었습니다.
        </span>
      </figcaption>
    </figure>
  );
}

/** Histogram of the agency's past 사정률 against the modelled distribution. */
export function AssessHistogram({ rates, spread, marker }: { rates: number[]; spread: number; marker?: number }) {
  const [ref, W] = useWidth();
  const min = 100 - spread * 100;
  const max = 100 + spread * 100;
  const bins = W < 420 ? 12 : 16;
  const counts = histogram(rates, min, max, bins);
  const sim = Array.from(simulatedAssessRates(spread)).map((v) => v * 100);
  const simCounts = histogram(sim, min, max, bins).map((c) => (c / sim.length) * rates.length);
  const peak = Math.max(...counts, ...simCounts, 1);
  const H = 210;
  const padL = 30;
  const padR = 14;
  const padT = 30;
  const padB = 30;
  const bw = (W - padL - padR) / bins;
  const y = (v: number) => H - padB - (v / peak) * (H - padT - padB);
  const x = (v: number) => padL + ((v - min) / (max - min)) * (W - padL - padR);
  const med = median(rates);
  const simPath = simCounts
    .map((c, i) => `${i === 0 ? "M" : "L"}${(padL + i * bw + bw / 2).toFixed(1)},${y(c).toFixed(1)}`)
    .join(" ");
  const tickVals = W < 380 ? [min, 100, max] : [min, min + spread * 50, 100, 100 + spread * 50, max];
  const yTicks = [0, Math.round(peak / 2), Math.round(peak)].filter((v, i, a) => a.indexOf(v) === i);
  const medX = x(med);
  return (
    <figure className="chart">
      <div className="chart__frame" ref={ref}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width={W}
          height={H}
          className="chart__svg"
          role="img"
          aria-label={`이 기관 과거 ${rates.length}건의 사정률 분포. 중앙값 ${med.toFixed(2)}%. 기초금액 ±${spread * 100}% 범위.`}
        >
          {yTicks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="chart__grid" />
              <text x={padL - 8} y={y(t) + 4} textAnchor="end" className="chart__tick">
                {t}
              </text>
            </g>
          ))}
          {counts.map((c, i) =>
            c ? (
              <rect
                key={i}
                x={padL + i * bw + 1.5}
                y={y(c)}
                width={Math.max(bw - 3, 2)}
                height={H - padB - y(c)}
                rx={2}
                className="chart__bar"
              />
            ) : null,
          )}
          <path d={simPath} className="chart__model" />
          <line x1={medX} x2={medX} y1={padT - 4} y2={H - padB} className="chart__median" />
          <text
            x={medX + (medX > W * 0.62 ? -6 : 6)}
            y={padT - 12}
            textAnchor={medX > W * 0.62 ? "end" : "start"}
            className="chart__tick chart__tick--strong"
          >
            {`중앙값 ${med.toFixed(2)}%`}
          </text>
          {marker !== undefined && marker >= min && marker <= max && (
            <line x1={x(marker)} x2={x(marker)} y1={padT - 4} y2={H - padB} className="chart__marker" />
          )}
          {tickVals.map((t, i) => (
            <text
              key={t}
              x={x(t)}
              y={H - 9}
              textAnchor={i === 0 ? "start" : i === tickVals.length - 1 ? "end" : "middle"}
              className="chart__tick"
            >
              {`${t.toFixed(1)}%`}
            </text>
          ))}
        </svg>
      </div>
      <figcaption className="chart__cap">
        <span className="legend">
          <i className="legend__bar" /> 이 기관 과거 {rates.length}건
        </span>
        <span className="legend">
          <i className="legend__line" /> 추첨 모형(15개 중 4개 평균)
        </span>
        {marker !== undefined && (
          <span className="legend">
            <i className="legend__marker" /> 우리 투찰금액이 하한가 이상인 사정률 상한
          </span>
        )}
      </figcaption>
    </figure>
  );
}

/** Bidder counts on comparable past notices. */
export function BiddersBars({ counts }: { counts: number[] }) {
  const peak = Math.max(...counts, 1);
  const avg = counts.reduce((a, b) => a + b, 0) / Math.max(counts.length, 1);
  return (
    <div
      className="bidders"
      role="img"
      aria-label={`과거 유사 공고 참가업체 수: ${counts.join(", ")}개사. 평균 ${avg.toFixed(1)}개사.`}
    >
      {counts.map((c, i) => (
        <span key={i} className="bidders__col">
          <span className="bidders__bar" style={{ height: `${Math.max(4, (c / peak) * 100)}%` }} />
          <span className="bidders__num">{c}</span>
        </span>
      ))}
    </div>
  );
}

export function verdictCounts(matches: MatchResult[]) {
  return {
    go: matches.filter((m) => m.verdict === "go").length,
    check: matches.filter((m) => m.verdict === "check").length,
    no: matches.filter((m) => m.verdict === "no").length,
  };
}
