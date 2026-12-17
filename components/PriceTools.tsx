"use client";

import { useId, useMemo, useState } from "react";
import type { Bid } from "@/lib/domain/types";
import { DEFAULT_OUR_RATE, negotiationPriceScore, qualificationBand, qualificationValidity, suggestedQualificationAmount } from "@/lib/domain/pricing";
import { formatWon, formatWonExact, median } from "@/lib/domain/format";
import { AssessHistogram } from "./charts";
import { useSettled } from "./controls";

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
        style={{ ["--fill" as string]: `${((value - min) / Math.max(max - min, 1)) * 100}%` }}
      />
      {hint && (
        <p id={hintId} className="range-field__hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** Assumed split when the notice data has no 배점 (techAbltEvlRt / bidPrceEvlRt). */
export const DEFAULT_RATIO = { tech: 90, price: 10 } as const;

/** `onRate`: told every change of 우리 투찰률, so the 품의서 can carry it. */
export function NegotiationSimulator({ bid, onRate }: { bid: Bid; onRate?: (rate: number) => void }) {
  const ratio = bid.ratio ?? DEFAULT_RATIO;
  const [mine, setMineState] = useState(DEFAULT_OUR_RATE);
  const setMine = (v: number) => {
    setMineState(v);
    onRate?.(v);
  };
  const [rival, setRival] = useState(88);
  const myScore = negotiationPriceScore(ratio.price, mine, rival);
  const rivalScore = negotiationPriceScore(ratio.price, rival, mine);
  const diff = myScore - rivalScore;
  const gaps = (bid.competition.techScores ?? []).map((s) => s.winner - s.runnerUp);
  const medGap = gaps.length ? median(gaps) : null;
  const est = bid.estPrice;
  const amountHint = (rate: number, vat: string) =>
    est === null ? "추정가격이 공개되지 않아 투찰금액은 계산하지 않았어요." : `투찰금액 ${formatWon((est * rate) / 100)}(${vat})`;
  const verdictText =
    diff >= 0
      ? `가격점수가 ${diff.toFixed(2)}점 높습니다.`
      : `가격점수가 ${(-diff).toFixed(2)}점 낮습니다. 기술점수에서 ${(-diff).toFixed(2)}점보다 더 앞서야 종합점수 1위가 됩니다.`;
  const settled = useSettled(`우리 가격점수 ${myScore.toFixed(2)}점. ${verdictText}`);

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
          hint={amountHint(mine, "부가세 제외, 추정가격 기준")}
        />
        <RangeField
          label="경쟁사 예상 투찰률"
          value={rival}
          min={80}
          max={100}
          step={0.1}
          onChange={setRival}
          format={(v) => `${v.toFixed(1)}%`}
          hint={amountHint(rival, "부가세 제외")}
        />
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {settled}
      </p>
      <div className="tool__result">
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
        <p className={`tool__verdict ${diff >= 0 ? "is-ahead" : "is-behind"}`}>{verdictText}</p>
        {medGap !== null && (
          <p className="tool__note">
            이 기관 유사 사업에서 1·2위 기술점수 차이의 중앙값은 <strong className="num">{medGap.toFixed(2)}점</strong>입니다.
          </p>
        )}
        {!bid.ratio && (
          <p className="tool__note">공고 데이터에 기술·가격 배점이 없어 기술 90 : 가격 10으로 가정했습니다.</p>
        )}
        <p className="tool__fine">
          {bid.ratio ? "공고의 가격 배점" : "가격 배점(가정)"} {ratio.price}점, 모든 입찰가격이 추정가격의 80% 이상일 때의 산식(배점 × 최저입찰가격 ÷ 해당입찰가격)입니다. 80% 미만
          구간은 다른 산식이 적용되어 계산하지 않습니다. 기술능력평가 점수가 배점의 85%({(ratio.tech * 0.85).toFixed(1)}점) 이상이어야
          협상적격자가 됩니다. 공고의 제안서 평가 기준을 함께 확인하세요.
        </p>
      </div>
    </div>
  );
}

const EMPTY: number[] = [];

/**
 * `base` comes from assumedBasePrice(bid): the published 기초금액, or
 * 추정가격 × 1.1 flagged `assumed`. Callers hide the tool when it is null.
 * `onAmount`: told every change of the 투찰금액, so the 품의서 can carry it.
 */
export function QualificationCalculator({
  bid,
  base: { value: base, assumed },
  rate,
  onAmount,
}: {
  bid: Bid;
  base: { value: number; assumed: boolean };
  /** 낙찰하한율 (%), the published one or DEFAULT_LOWER_RATE. */
  rate: number;
  onAmount?: (amount: number) => void;
}) {
  const history = bid.competition.assessRates ?? EMPTY;
  const band = qualificationBand(base, rate, bid.localGov);
  const suggested = suggestedQualificationAmount(base, rate, history);
  const [amount, setAmountState] = useState(suggested);
  const setAmount = (v: number) => {
    setAmountState(v);
    onAmount?.(v);
  };
  const lo = Math.floor((band.floorMin * 0.995) / 1000) * 1000;
  const hi = Math.ceil((band.floorMax * 1.005) / 1000) * 1000;
  const validity = useMemo(
    () => qualificationValidity(amount, base, rate, bid.localGov, history),
    [amount, base, rate, bid.localGov, history],
  );
  const markerRate = (amount / (base * (rate / 100))) * 100;
  const settled = useSettled(`하한가 이상일 확률 ${(validity.model * 100).toFixed(1)}%`);

  return (
    <div className="tool">
      <dl className="kv">
        <div>
          <dt>기초금액{assumed && "(가정)"}</dt>
          <dd className="num">{formatWonExact(base)}</dd>
        </div>
        <div>
          <dt>낙찰하한율{bid.lowerRate === undefined && "(가정)"}</dt>
          <dd className="num">{rate.toFixed(3)}%</dd>
        </div>
        <div>
          <dt>적용 기준</dt>
          <dd className="kv__text">
            {bid.localGov ? "행정안전부 지방자치단체 입찰시 낙찰자 결정기준" : "조달청 적격심사 세부기준"}
          </dd>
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
      {(assumed || bid.lowerRate === undefined) && (
        <p className="tool__note">
          {assumed && "나라장터에서 기초금액을 아직 받아 오지 못해 추정가격 × 1.1(부가세 포함)로 가정했습니다. "}
          {bid.lowerRate === undefined && `공고 데이터에 낙찰하한율이 없어 ${rate.toFixed(3)}%로 가정했습니다. `}
          투찰 전에 나라장터 공고에서 기초금액과 낙찰하한율을 확인하세요.
        </p>
      )}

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
          hint={`기초금액 대비 ${((amount / base) * 100).toFixed(3)}%. 사정률이 ${markerRate.toFixed(3)}% 이하로 정해지면 이 금액은 하한가 이상입니다.`}
        />
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {settled}
      </p>
      <div className="tool__result">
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
          예정가격은 복수예비가격 15개 중 4개를 추첨해 평균하므로 미리 알 수 없습니다. 이 확률은 금액이 낙찰하한가보다 낮아 적격심사 대상에서 빠질
          가능성만 보여 주며, 낙찰 여부는 다른 업체의 투찰과 적격심사 점수(이행실적, 경영상태 등)에 따라 달라집니다.
        </p>
      </div>
    </div>
  );
}
