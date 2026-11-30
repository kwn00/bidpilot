import { useId, useMemo, useState } from "react";
import type { Bid } from "../engine/types";
import { negotiationPriceScore, qualificationBand, qualificationValidity } from "../engine/pricing";
import { formatWon, formatWonExact, median } from "../engine/format";
import { AssessHistogram } from "./charts";

function RangeField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format: (v: number) => string;
  hint?: string;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="range-field">
      <div className="range-field__row">
        <label htmlFor={id} className="range-field__label">
          {label}
        </label>
        <output htmlFor={id} className="range-field__value num">
          {format(value)}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-describedby={hint ? hintId : undefined}
        aria-valuetext={format(value)}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ ["--fill" as string]: `${((value - min) / (max - min)) * 100}%` }}
      />
      {hint && (
        <p id={hintId} className="range-field__hint">
          {hint}
        </p>
      )}
    </div>
  );
}

export function NegotiationSimulator({ bid }: { bid: Bid }) {
  const ratio = bid.ratio ?? { tech: 90, price: 10 };
  const [mine, setMine] = useState(92);
  const [rival, setRival] = useState(88);
  const myScore = negotiationPriceScore(ratio.price, mine, rival);
  const rivalScore = negotiationPriceScore(ratio.price, rival, mine);
  const diff = myScore - rivalScore;
  const gaps = (bid.competition.techScores ?? []).map((s) => s.winner - s.runnerUp);
  const medGap = gaps.length ? median(gaps) : null;

  return (
    <div className="tool">
      <div className="tool__inputs">
        <RangeField
          label="우리 투찰률"
          value={mine}
          min={80}
          max={100}
          step={0.1}
          onChange={setMine}
          format={(v) => `${v.toFixed(1)}%`}
          hint={`투찰금액 ${formatWon((bid.estPrice * mine) / 100)} (추정가격 대비)`}
        />
        <RangeField
          label="경쟁사 예상 투찰률"
          value={rival}
          min={80}
          max={100}
          step={0.1}
          onChange={setRival}
          format={(v) => `${v.toFixed(1)}%`}
        />
      </div>
      <div className="tool__result" aria-live="polite">
        <dl className="kv kv--tight">
          <div>
            <dt>우리 가격점수</dt>
            <dd className="num">{myScore.toFixed(3)}점</dd>
          </div>
          <div>
            <dt>경쟁사 가격점수</dt>
            <dd className="num">{rivalScore.toFixed(3)}점</dd>
          </div>
        </dl>
        <p className={`tool__verdict ${diff >= 0 ? "is-ahead" : "is-behind"}`}>
          {diff >= 0
            ? `가격점수에서 ${diff.toFixed(2)}점 앞섭니다.`
            : `가격점수에서 ${(-diff).toFixed(2)}점 뒤집니다. 기술점수로 ${(-diff).toFixed(2)}점 이상 앞서야 1위를 지킬 수 있습니다.`}
        </p>
        {medGap !== null && (
          <p className="tool__note">
            이 기관 유사 사업에서 1·2위 기술점수 차이의 중앙값은 <strong className="num">{medGap.toFixed(2)}점</strong>입니다.
          </p>
        )}
        <p className="tool__fine">
          배점 {ratio.price}점 기준, 모든 입찰이 추정가격의 80% 이상일 때의 산식(배점 × 최저입찰가 ÷ 해당입찰가)입니다. 80% 미만 구간은 다른
          산식이 적용되어 계산하지 않습니다. 공고의 제안서 평가 기준을 함께 확인하세요.
        </p>
      </div>
    </div>
  );
}

export function QualificationCalculator({ bid }: { bid: Bid }) {
  const base = bid.basePrice ?? bid.estPrice * 1.1;
  const rate = bid.lowerRate ?? 89.995;
  const history = bid.competition.assessRates ?? [];
  const band = qualificationBand(base, rate, bid.localGov);
  const med = history.length ? median(history) : 100;
  const suggested = Math.ceil((base * (med / 100) * (rate / 100)) / 1000) * 1000;
  const [amount, setAmount] = useState(suggested);
  const lo = Math.floor(band.floorMin * 0.995 / 1000) * 1000;
  const hi = Math.ceil(band.floorMax * 1.005 / 1000) * 1000;
  const validity = useMemo(
    () => qualificationValidity(amount, base, rate, bid.localGov, history),
    [amount, base, rate, bid.localGov, history],
  );
  const markerRate = (amount / (base * (rate / 100))) * 100;

  return (
    <div className="tool">
      <dl className="kv">
        <div>
          <dt>기초금액</dt>
          <dd className="num">{formatWonExact(base)}</dd>
        </div>
        <div>
          <dt>낙찰하한율</dt>
          <dd className="num">{rate.toFixed(3)}%</dd>
        </div>
        <div>
          <dt>예정가격 범위(±{band.spread * 100}%)</dt>
          <dd className="num">
            {formatWon(band.plannedMin)} ~ {formatWon(band.plannedMax)}
          </dd>
        </div>
        <div>
          <dt>낙찰하한가 범위</dt>
          <dd className="num">
            {formatWon(band.floorMin)} ~ {formatWon(band.floorMax)}
          </dd>
        </div>
      </dl>

      {history.length > 0 && <AssessHistogram rates={history} spread={band.spread} marker={markerRate} />}

      <div className="tool__inputs">
        <RangeField
          label="투찰금액"
          value={amount}
          min={lo}
          max={hi}
          step={1000}
          onChange={setAmount}
          format={(v) => formatWonExact(v)}
          hint={`기초금액 대비 ${((amount / base) * 100).toFixed(3)}% · 이 금액은 사정률 ${markerRate.toFixed(3)}% 이하일 때 하한가 이상입니다.`}
        />
      </div>
      <div className="tool__result" aria-live="polite">
        <dl className="kv kv--tight">
          <div>
            <dt>하한가 이상일 확률(추첨 모형)</dt>
            <dd className="num">{(validity.model * 100).toFixed(1)}%</dd>
          </div>
          {validity.history !== null && (
            <div>
              <dt>이 기관 과거 {history.length}건 기준</dt>
              <dd className="num">{(validity.history * 100).toFixed(1)}%</dd>
            </div>
          )}
        </dl>
        <p className="tool__fine">
          예정가격은 복수예비가격 15개 중 4개를 추첨해 평균하므로 미리 알 수 없습니다. 이 확률은 금액이 너무 낮아 무효가 될 가능성만 보여 주며, 낙찰
          여부는 다른 업체의 투찰과 적격심사 점수(이행실적, 경영상태 등)에 따라 달라집니다.
        </p>
      </div>
    </div>
  );
}
