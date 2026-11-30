import { useId } from "react";
import type { MatchResult, Verdict } from "../engine/types";
import { VERDICT_LABEL } from "../engine/match";
import { histogram, simulatedAssessRates } from "../engine/pricing";
import { median } from "../engine/format";

// Hand-drawn SVG charts. Every mark is placed with one scale per axis, text
// colors come from theme tokens via CSS classes, and every chart carries an
// aria-label that states what it shows.

export function VerdictBar({ counts }: { counts: { [K in Verdict]: number } }) {
  const total = counts.go + counts.check + counts.no || 1;
  const order: Verdict[] = ["go", "check", "no"];
  return (
    <div
      className="vbar"
      role="img"
      aria-label={`판정 분포: 참여가능 ${counts.go}건, 확인필요 ${counts.check}건, 참여불가 ${counts.no}건`}
    >
      {order.map((v) =>
        counts[v] ? (
          <span key={v} className={`vbar__seg vbar__seg--${v}`} style={{ flexGrow: counts[v] / total }} />
        ) : null,
      )}
    </div>
  );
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
  const all = scores.flatMap((s) => [s.winner, s.runnerUp]);
  const lo = Math.floor(Math.min(...all) - 1);
  const hi = Math.ceil(Math.max(...all) + 1);
  const W = 560;
  const rowH = 30;
  const padL = 64;
  const padR = 24;
  const top = 26;
  const H = top + scores.length * rowH + 30;
  const x = (v: number) => padL + ((v - lo) / (hi - lo)) * (W - padL - padR);
  const ticks: number[] = [];
  for (let t = Math.ceil(lo); t <= hi; t++) ticks.push(t);
  const step = ticks.length > 9 ? 2 : 1;
  const close = scores.filter((s) => s.winner - s.runnerUp < 1).length;
  return (
    <figure className="chart">
      <div className="chart__scroll">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="chart__svg"
          role="img"
          aria-label={`과거 유사 사업 ${scores.length}건의 기술점수. 1위와 2위 차이가 1점 미만인 사업이 ${close}건입니다.`}
        >
          {ticks
            .filter((_, i) => i % step === 0)
            .map((t) => (
              <g key={t}>
                <line x1={x(t)} x2={x(t)} y1={top - 8} y2={H - 26} className="chart__grid" />
                <text x={x(t)} y={H - 10} textAnchor="middle" className="chart__tick">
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
        <span className="chart__note">
          기술 {maxTech}점 만점 · 가격 {pricePoints}점. {scores.length}건 중 {close}건은 1·2위 차이가 1점 미만이라 가격점수로 순위가 바뀔 수 있었습니다.
        </span>
      </figcaption>
    </figure>
  );
}

/** Histogram of the agency's past 사정률 against the modelled distribution. */
export function AssessHistogram({
  rates,
  spread,
  marker,
}: {
  rates: number[];
  spread: number;
  marker?: number;
}) {
  const min = 100 - spread * 100;
  const max = 100 + spread * 100;
  const bins = 16;
  const counts = histogram(rates, min, max, bins);
  const sim = Array.from(simulatedAssessRates(spread)).map((v) => v * 100);
  const simCounts = histogram(sim, min, max, bins).map((c) => (c / sim.length) * rates.length);
  const peak = Math.max(...counts, ...simCounts, 1);
  const W = 560;
  const H = 200;
  const padL = 34;
  const padR = 16;
  const padT = 14;
  const padB = 34;
  const bw = (W - padL - padR) / bins;
  const y = (v: number) => H - padB - (v / peak) * (H - padT - padB);
  const x = (v: number) => padL + ((v - min) / (max - min)) * (W - padL - padR);
  const med = median(rates);
  const gradId = useId().replace(/:/g, "");
  const simPath = simCounts
    .map((c, i) => `${i === 0 ? "M" : "L"}${(padL + i * bw + bw / 2).toFixed(1)},${y(c).toFixed(1)}`)
    .join(" ");
  const tickVals = [min, min + spread * 50, 100, 100 + spread * 50, max];
  const yTicks = [0, Math.round(peak / 2), Math.round(peak)].filter((v, i, a) => a.indexOf(v) === i);
  return (
    <figure className="chart">
      <div className="chart__scroll">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="chart__svg"
          role="img"
          aria-label={`이 기관 과거 ${rates.length}건의 사정률 분포. 중앙값 ${med.toFixed(2)}%. 기초금액 ±${spread * 100}% 범위.`}
        >
          <defs>
            <linearGradient id={`g-${gradId}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" className="chart__bar-top" />
              <stop offset="1" className="chart__bar-bottom" />
            </linearGradient>
          </defs>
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
                x={padL + i * bw + 2}
                y={y(c)}
                width={bw - 4}
                height={H - padB - y(c)}
                rx={3}
                fill={`url(#g-${gradId})`}
              />
            ) : null,
          )}
          <path d={simPath} className="chart__model" />
          <line x1={x(med)} x2={x(med)} y1={padT} y2={H - padB} className="chart__median" />
          <text x={x(med) + 6} y={padT + 10} className="chart__tick chart__tick--strong">
            {`중앙값 ${med.toFixed(2)}%`}
          </text>
          {marker !== undefined && marker >= min && marker <= max && (
            <g>
              <line x1={x(marker)} x2={x(marker)} y1={padT} y2={H - padB} className="chart__marker" />
            </g>
          )}
          {tickVals.map((t) => (
            <text key={t} x={x(t)} y={H - 12} textAnchor="middle" className="chart__tick">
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
            <i className="legend__marker" /> 내 투찰액이 버티는 사정률 상한
          </span>
        )}
      </figcaption>
    </figure>
  );
}

/** Bidder counts on comparable past notices. */
export function BiddersBars({ counts }: { counts: number[] }) {
  const peak = Math.max(...counts, 1);
  return (
    <div
      className="bidders"
      role="img"
      aria-label={`과거 유사 공고 참가업체 수: ${counts.join(", ")}개사. 평균 ${(counts.reduce((a, b) => a + b, 0) / counts.length).toFixed(1)}개사.`}
    >
      {counts.map((c, i) => (
        <span key={i} className="bidders__col">
          <span className="bidders__bar" style={{ height: `${Math.max(8, (c / peak) * 100)}%` }} />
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

export { VERDICT_LABEL };
