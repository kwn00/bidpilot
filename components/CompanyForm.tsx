"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Building2, Cloud, HardDrive, Loader2, Plus, RotateCcw, Save, Search, Trash2, X } from "lucide-react";
import { unpackBids, type PackedBid } from "@/lib/data/wire";
import type { CompanySize, LicenseHolding, Profile, WorkRecord } from "@/lib/domain/types";
import {
  CREDIT_GRADES,
  DECLARATIONS,
  DECLARATION_LABEL,
  REGIONS,
  SIZE_LABEL,
  VERDICT_LABEL,
  matchAll,
  regionLabel,
} from "@/lib/domain/match";
import { formatWon, isoLocal, kstParts } from "@/lib/domain/format";
import { DISTRICTS, cleanDistrict, hasDistricts } from "@/lib/domain/districts";
import { ModeBadge, useAppInfo, useToast } from "./app-context";
import { AccountLine, SignInHint } from "./account";
import { useWorkspace, type StoreMode } from "./workspace";
import { verdictCounts } from "./labels";

function TagInput({
  id,
  label,
  hint,
  values,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  values: string[];
  onChange: (v: string[]) => void;
}) {
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const add = () => {
    const v = text.trim();
    if (v && !values.includes(v)) onChange([...values, v]);
    setText("");
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // A Hangul syllable still being composed must not be committed as a tag.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      add();
    } else if (e.key === "Backspace" && !text && values.length) {
      onChange(values.slice(0, -1));
    }
  };
  return (
    <div className="field">
      <label htmlFor={id} className="field__label">
        {label}
      </label>
      <div className="tags-input">
        {values.map((v) => (
          <span key={v} className="tag-pill">
            {v}
            <button
              type="button"
              aria-label={`${v} 삭제`}
              onClick={() => {
                onChange(values.filter((x) => x !== v));
                inputRef.current?.focus();
              }}
            >
              <X aria-hidden="true" size={13} />
            </button>
          </span>
        ))}
        <input
          id={id}
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => (composing.current = false)}
          onBlur={() => {
            if (!composing.current) add();
          }}
          placeholder="입력 후 Enter"
          aria-describedby={`${id}-hint`}
        />
      </div>
      <p id={`${id}-hint`} className="field__hint">
        {hint}
      </p>
    </div>
  );
}

const SIZES: CompanySize[] = ["micro", "small", "medium", "large"];

/**
 * The profile the form starts from. The demo company is judged as if it
 * confirmed every 공통 참가자격 (lib/demo), but only a company can confirm
 * them for itself: while the form edits the demo profile (nothing saved yet)
 * the boxes start unticked, so a save keeps only what the user ticked.
 */
export function formStart(profile: Profile, customized: boolean): Profile {
  return customized ? profile : { ...profile, declarations: [] };
}

const STORE_NOTE: { [K in StoreMode]: { icon: ReactNode; text: string } } = {
  loading: { icon: <Loader2 aria-hidden="true" size={15} className="spin" />, text: "저장 위치를 확인하는 중" },
  account: { icon: <Cloud aria-hidden="true" size={15} />, text: "로그인한 계정에 저장돼요" },
  browser: { icon: <HardDrive aria-hidden="true" size={15} />, text: "이 브라우저에만 저장돼요" },
  session: { icon: <HardDrive aria-hidden="true" size={15} />, text: "이번 방문 동안만 유지돼요" },
};

export function CompanyForm({
  bids,
  bidsFailed = false,
  now,
  knownLicenses,
  knownDpProducts,
}: {
  /** The open notices, packed for the trip from the server (lib/data/wire.ts). */
  bids: PackedBid[];
  /** The notices could not be read: the preview says so instead of judging none. */
  bidsFailed?: boolean;
  /** The server's clock (ISO), so the server HTML and hydration judge the same day. */
  now: string;
  knownLicenses: readonly LicenseHolding[];
  knownDpProducts: readonly string[];
}) {
  const notify = useToast();
  const { mode } = useAppInfo();
  const ws = useWorkspace();
  // What the form starts from and 되돌리기 returns to.
  const base = useMemo(() => formStart(ws.profile, ws.customized), [ws.profile, ws.customized]);
  const [draft, setDraft] = useState<Profile>(base);
  const [lookup, setLookup] = useState<"idle" | "busy" | "done">("idle");
  const [saving, setSaving] = useState(false);
  const baseRef = useRef(base);
  const licenseAddRef = useRef<HTMLSelectElement>(null);
  const dpAddRef = useRef<HTMLSelectElement>(null);
  const recordAddRef = useRef<HTMLButtonElement>(null);
  const lookupTimer = useRef<number | undefined>(undefined);

  // Adopt a profile that changed elsewhere (this browser's saved copy loading
  // after hydration, another tab, a rollback) only when the form has no
  // unsaved edits.
  useEffect(() => {
    // Compare against the profile the draft started from. Read it now: the
    // updater below runs later, after baseRef already points at the new one.
    const previous = JSON.stringify(baseRef.current);
    baseRef.current = base;
    setDraft((d) => (JSON.stringify(d) === previous ? base : d));
  }, [base]);
  useEffect(() => () => window.clearTimeout(lookupTimer.current), []);

  // Judge with the server's clock, not this machine's: expiry and record-year
  // checks turn at KST midnight, and the server HTML must match hydration.
  const nowMs = Date.parse(now);
  const at = useMemo(() => new Date(nowMs), [nowMs]);
  const all = useMemo(() => unpackBids(bids), [bids]);
  const open = useMemo(() => all.filter((b) => Date.parse(b.closeAt) >= nowMs), [all, nowMs]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(base);
  // 저장 전: what the feed shows now (the demo company with every declaration confirmed).
  const before = useMemo(() => verdictCounts(matchAll(open, ws.profile, at)), [open, ws.profile, at]);
  const after = useMemo(() => verdictCounts(matchAll(open, draft, at)), [open, draft, at]);
  const judged = after.go + after.check + after.no;
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setDraft((d) => ({ ...d, [k]: v }));

  // Demo only: fills the demo company's registrations, as the real lookup will.
  const runLookup = () => {
    setLookup("busy");
    lookupTimer.current = window.setTimeout(() => {
      setDraft((d) => ({ ...d, licenses: ws.demoProfile.licenses, directProduction: ws.demoProfile.directProduction }));
      setLookup("done");
      notify(
        `등록 업종 ${ws.demoProfile.licenses.length}건, 직접생산확인 ${ws.demoProfile.directProduction.length}건을 불러왔어요(데모).`,
      );
    }, 900);
  };

  const updateRecord = (id: string, patch: Partial<WorkRecord>) =>
    set(
      "records",
      draft.records.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    );

  const onSubmit = async () => {
    setSaving(true);
    const r = await ws.saveProfile(draft);
    setSaving(false);
    notify(r.ok ? "프로필을 저장했어요. 피드도 다시 계산했어요." : r.error);
  };

  const onDemo = () => {
    const demo = formStart(ws.demoProfile, false);
    if (ws.signedIn) {
      // Never overwrite an account's profile without an explicit 저장.
      setDraft(demo);
      notify("데모 회사 값으로 채웠어요. 저장해야 반영돼요.");
      return;
    }
    ws.resetToDemo();
    setDraft(demo);
    notify("데모 회사 프로필로 되돌렸어요.");
  };

  const store = STORE_NOTE[ws.store];

  return (
    <div className="page company">
      <header className="page__head">
        <p className="eyebrow">
          회사 프로필 {!ws.customized && <span className="demo-badge">{mode === "demo" ? "가상 데이터" : "데모 회사"}</span>}{" "}
          {mode === "live" && <ModeBadge />}
        </p>
        <h1 className="page__title">판정은 이 정보로 계산됩니다</h1>
        <p className="page__lede">
          업종, 지역, 기업 규모, 직접생산확인, 실적, 공통 참가자격 확인이 공고의 참가자격과 하나씩 대조됩니다. 값을 바꾸면 미리보기 결과가
          바로 달라집니다.
        </p>
        <SignInHint />
        <AccountLine />
      </header>

      <div className="company__grid">
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void onSubmit();
          }}
        >
          <fieldset className="fieldset">
            <legend className="fieldset__legend">기본 정보</legend>
            <div className="field-row">
              <div className="field">
                <label htmlFor="company-name" className="field__label">
                  회사명
                </label>
                <input
                  id="company-name"
                  className="input"
                  autoComplete="organization"
                  value={draft.companyName}
                  onChange={(e) => set("companyName", e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="biz-no" className="field__label">
                  사업자등록번호
                </label>
                <div className="input-group">
                  <input
                    id="biz-no"
                    className="input mono"
                    inputMode="numeric"
                    value={draft.bizNo}
                    onChange={(e) => set("bizNo", e.target.value)}
                    aria-describedby="biz-no-hint"
                  />
                  {mode === "demo" && (
                    <button type="button" className="btn btn--ghost btn--sm" onClick={runLookup} disabled={lookup === "busy"}>
                      {lookup === "busy" ? <Loader2 aria-hidden="true" size={15} className="spin" /> : <Search aria-hidden="true" size={15} />}
                      등록정보 불러오기
                    </button>
                  )}
                </div>
                <p id="biz-no-hint" className="field__hint">
                  {mode === "demo"
                    ? "실데이터 연결 후에는 나라장터 조달업체 정보로 등록 업종을, 공공구매종합정보망으로 직접생산확인을 가져옵니다. 지금은 데모 값을 채웁니다."
                    : "등록 업종과 직접생산확인은 아래에서 직접 입력하세요. 조달업체 정보 자동 불러오기는 준비 중입니다."}
                </p>
              </div>
            </div>

            <div className="field-row">
              <fieldset className="field">
                <legend className="field__label">기업 규모</legend>
                <div className="radio-row">
                  {SIZES.map((s) => (
                    <label key={s} className={`radio-pill${draft.size === s ? " is-on" : ""}`}>
                      <input type="radio" name="size" id={`size-${s}`} value={s} checked={draft.size === s} onChange={() => set("size", s)} />
                      {SIZE_LABEL[s]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="field">
                <label htmlFor="region" className="field__label">
                  본사 소재지
                </label>
                <select
                  id="region"
                  className="input"
                  value={draft.region}
                  onChange={(e) => {
                    const region = e.target.value;
                    // The 시·군·구 belongs to the old 시·도; keep it only if it still fits.
                    setDraft((d) => ({ ...d, region, district: cleanDistrict(region, d.district) }));
                  }}
                  aria-describedby="region-hint"
                >
                  {!REGIONS.includes(draft.region) && <option value="">선택하세요</option>}
                  {REGIONS.map((r) => (
                    <option key={r} value={r}>
                      {regionLabel(r)}
                    </option>
                  ))}
                </select>
                <p id="region-hint" className="field__hint">
                  지역 제한은 법인등기부상 본점 소재지로 판단합니다.
                </p>
              </div>
              <div className="field">
                <label htmlFor="district" className="field__label">
                  본사 시·군·구
                </label>
                <select
                  id="district"
                  className="input"
                  value={cleanDistrict(draft.region, draft.district)}
                  onChange={(e) => set("district", e.target.value)}
                  disabled={!hasDistricts(draft.region)}
                  aria-describedby="district-hint"
                >
                  <option value="">{hasDistricts(draft.region) ? "선택 안 함" : draft.region ? "해당 없음" : "시·도를 먼저 선택"}</option>
                  {(DISTRICTS[draft.region] ?? []).map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
                <p id="district-hint" className="field__hint">
                  시·군·구 단위로 지역을 제한한 공고를 바로 판정합니다. 비워 두면 확인필요로 둡니다.
                </p>
              </div>
              <div className="field">
                <label htmlFor="credit" className="field__label">
                  신용평가등급
                </label>
                <select id="credit" className="input" value={draft.creditGrade} onChange={(e) => set("creditGrade", e.target.value)}>
                  <option value="">없음</option>
                  {CREDIT_GRADES.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </fieldset>

          <fieldset className="fieldset">
            <legend className="fieldset__legend">등록 업종과 직접생산확인</legend>
            <div className="field">
              <span className="field__label" id="license-label">
                등록 업종(면허)
              </span>
              <ul className="holding-list" aria-labelledby="license-label">
                {draft.licenses.map((l) => (
                  <li key={l.code} className="holding">
                    <span className="holding__code mono">{l.code}</span>
                    <span className="holding__name">{l.name}</span>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      aria-label={`${l.name} 삭제`}
                      onClick={() => {
                        set(
                          "licenses",
                          draft.licenses.filter((x) => x.code !== l.code),
                        );
                        licenseAddRef.current?.focus();
                      }}
                    >
                      <Trash2 aria-hidden="true" size={15} />
                    </button>
                  </li>
                ))}
              </ul>
              <label htmlFor="license-add" className="sr-only">
                업종 추가
              </label>
              <select
                ref={licenseAddRef}
                id="license-add"
                className="input input--sm"
                value=""
                onChange={(e) => {
                  const l = knownLicenses.find((x) => x.code === e.target.value);
                  if (l && !draft.licenses.some((x) => x.code === l.code)) set("licenses", [...draft.licenses, l]);
                }}
              >
                <option value="">+ 업종 추가</option>
                {knownLicenses
                  .filter((l) => !draft.licenses.some((x) => x.code === l.code))
                  .map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.name} [{l.code}]
                    </option>
                  ))}
              </select>
            </div>

            <div className="field">
              <span className="field__label" id="dp-label">
                직접생산확인 증명
              </span>
              <ul className="holding-list" aria-labelledby="dp-label">
                {draft.directProduction.map((d, i) => (
                  <li key={d.product} className="holding">
                    <span className="holding__name">{d.product}</span>
                    <label className="holding__date">
                      <span className="sr-only">{d.product} 유효기간</span>
                      <input
                        id={`dp-until-${i}`}
                        type="date"
                        className="input input--sm"
                        value={d.validUntil}
                        onChange={(e) =>
                          set(
                            "directProduction",
                            draft.directProduction.map((x) => (x.product === d.product ? { ...x, validUntil: e.target.value } : x)),
                          )
                        }
                      />
                    </label>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm"
                      aria-label={`${d.product} 삭제`}
                      onClick={() => {
                        set(
                          "directProduction",
                          draft.directProduction.filter((x) => x.product !== d.product),
                        );
                        dpAddRef.current?.focus();
                      }}
                    >
                      <Trash2 aria-hidden="true" size={15} />
                    </button>
                  </li>
                ))}
              </ul>
              <label htmlFor="dp-add" className="sr-only">
                직접생산확인 추가
              </label>
              <select
                ref={dpAddRef}
                id="dp-add"
                className="input input--sm"
                value=""
                onChange={(e) => {
                  const p = e.target.value;
                  if (p && !draft.directProduction.some((x) => x.product === p)) {
                    const { year, month, day } = kstParts(new Date());
                    const until = isoLocal(new Date(Date.UTC(year + 1, month - 1, day, 3)));
                    set("directProduction", [...draft.directProduction, { product: p, validUntil: until }]);
                  }
                }}
              >
                <option value="">+ 증명 추가</option>
                {knownDpProducts
                  .filter((p) => !draft.directProduction.some((x) => x.product === p))
                  .map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
              </select>
            </div>
          </fieldset>

          <fieldset className="fieldset" aria-describedby={ws.customized ? "declare-hint" : "declare-hint declare-demo"}>
            <legend className="fieldset__legend">공통 참가자격 확인</legend>
            <div className="declare-hints">
              <p id="declare-hint" className="field__hint">
                거의 모든 공고에 들어가는 조항입니다. 우리 회사에 해당하는 것을 한 번 체크하면 모든 공고의 판정에 적용되고, 체크하지 않은 조항은
                공고마다 확인필요로 남습니다. 발주기관과의 관계에 따라 달라지는 수의계약 제한은 체크와 상관없이 공고마다 확인합니다.
              </p>
              {!ws.customized && (
                <p id="declare-demo" className="field__hint declare__demo">
                  데모 회사는 세 항목을 모두 확인한 것으로 보고 판정합니다. 여기서는 비워 두었으니 우리 회사에 해당하는 항목만 체크하세요.
                </p>
              )}
            </div>
            <ul className="declare-list">
              {DECLARATIONS.map((d) => (
                <li key={d}>
                  <label className="declare">
                    <input
                      type="checkbox"
                      id={`declare-${d}`}
                      checked={draft.declarations.includes(d)}
                      onChange={(e) =>
                        set(
                          "declarations",
                          DECLARATIONS.filter((x) => (x === d ? e.target.checked : draft.declarations.includes(x))),
                        )
                      }
                    />
                    <span>{DECLARATION_LABEL[d]}</span>
                  </label>
                  {d === "conglomerate" && draft.size === "large" && (
                    <p className="field__hint declare__note">
                      기업 규모가 {SIZE_LABEL.large}이면 이 항목과 상관없이 대기업 참여 제한은 공고마다 확인필요로 남습니다.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </fieldset>

          <fieldset className="fieldset">
            <legend className="fieldset__legend">수행 실적</legend>
            <ul className="records">
              {draft.records.map((r, i) => (
                <li key={r.id} className="record">
                  <div className="field record__title">
                    <label htmlFor={`rec-title-${i}`} className="field__label">
                      사업명
                    </label>
                    <input id={`rec-title-${i}`} className="input" value={r.title} onChange={(e) => updateRecord(r.id, { title: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor={`rec-agency-${i}`} className="field__label">
                      발주기관
                    </label>
                    <input id={`rec-agency-${i}`} className="input" value={r.agency} onChange={(e) => updateRecord(r.id, { agency: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor={`rec-amount-${i}`} className="field__label">
                      계약금액(만원)
                    </label>
                    <input
                      id={`rec-amount-${i}`}
                      className="input num"
                      inputMode="numeric"
                      value={Math.round(r.amount / 10_000)}
                      onChange={(e) => updateRecord(r.id, { amount: (Number(e.target.value.replace(/\D/g, "")) || 0) * 10_000 })}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`rec-year-${i}`} className="field__label">
                      완료 연도
                    </label>
                    <input
                      id={`rec-year-${i}`}
                      className="input num"
                      inputMode="numeric"
                      value={r.year}
                      onChange={(e) => updateRecord(r.id, { year: Number(e.target.value.replace(/\D/g, "").slice(0, 4)) || r.year })}
                    />
                  </div>
                  <div className="field record__kw">
                    <label htmlFor={`rec-kw-${i}`} className="field__label">
                      분야 키워드(쉼표로 구분)
                    </label>
                    <input
                      id={`rec-kw-${i}`}
                      className="input"
                      value={r.keywords.join(", ")}
                      onChange={(e) =>
                        updateRecord(r.id, {
                          keywords: e.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  </div>
                  <button
                    type="button"
                    className="icon-btn record__del"
                    aria-label={`${r.title || "실적"} 삭제`}
                    onClick={() => {
                      set(
                        "records",
                        draft.records.filter((x) => x.id !== r.id),
                      );
                      recordAddRef.current?.focus();
                    }}
                  >
                    <Trash2 aria-hidden="true" size={16} />
                  </button>
                </li>
              ))}
            </ul>
            <button
              ref={recordAddRef}
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() =>
                set("records", [
                  ...draft.records,
                  { id: `r${Date.now()}`, title: "", agency: "", amount: 0, year: kstParts(new Date()).year, keywords: [] },
                ])
              }
            >
              <Plus aria-hidden="true" size={15} /> 실적 추가
            </button>
          </fieldset>

          <fieldset className="fieldset">
            <legend className="fieldset__legend">관심 분야와 금액</legend>
            <TagInput
              id="interests"
              label="관심 키워드"
              hint="공고의 분야 키워드와 겹칠수록 적합도가 올라갑니다."
              values={draft.interests}
              onChange={(v) => set("interests", v)}
            />
            <TagInput
              id="excludes"
              label="제외 키워드"
              hint="공고명에 이 단어가 있으면 피드에서 숨깁니다."
              values={draft.excludes}
              onChange={(v) => set("excludes", v)}
            />
            <div className="field-row">
              <div className="field">
                <label htmlFor="amount-min" className="field__label">
                  최소 추정가격(만원)
                </label>
                <input
                  id="amount-min"
                  className="input num"
                  inputMode="numeric"
                  value={Math.round(draft.amountMin / 10_000)}
                  onChange={(e) => set("amountMin", (Number(e.target.value.replace(/\D/g, "")) || 0) * 10_000)}
                  aria-describedby="amount-hint"
                />
              </div>
              <div className="field">
                <label htmlFor="amount-max" className="field__label">
                  최대 추정가격(만원)
                </label>
                <input
                  id="amount-max"
                  className="input num"
                  inputMode="numeric"
                  value={Math.round(draft.amountMax / 10_000)}
                  onChange={(e) => set("amountMax", (Number(e.target.value.replace(/\D/g, "")) || 0) * 10_000)}
                  aria-describedby="amount-hint"
                />
              </div>
            </div>
            <p id="amount-hint" className="field__hint">
              현재 {formatWon(draft.amountMin)} ~ {formatWon(draft.amountMax)}. 범위 밖 공고도 피드에 나오지만 적합도가 낮아집니다.
            </p>
          </fieldset>

          <div className="savebar">
            <p className="savebar__store">
              {store.icon}
              {store.text}
            </p>
            <div className="savebar__actions">
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDraft(base)} disabled={!dirty}>
                <RotateCcw aria-hidden="true" size={15} /> 되돌리기
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={onDemo}>
                <Building2 aria-hidden="true" size={15} /> 데모 회사로
              </button>
              <button type="submit" className="btn btn--accent" disabled={!dirty || saving}>
                {saving ? <Loader2 aria-hidden="true" size={16} className="spin" /> : <Save aria-hidden="true" size={16} />} 저장
              </button>
            </div>
          </div>
        </form>

        {bidsFailed ? (
          <aside className="preview" aria-label="변경 결과 미리보기">
            <p className="eyebrow">이 조건이면</p>
            <p className="preview__title">미리보기를 계산하지 못했어요</p>
            <p className="preview__fine">
              공고 데이터에 잠시 연결하지 못했어요. 프로필은 그대로 저장할 수 있고, 잠시 뒤 이 화면을 새로 고치면 다시 계산합니다.
            </p>
          </aside>
        ) : (
          <aside className="preview" aria-label="변경 결과 미리보기">
            <p className="eyebrow">이 조건이면</p>
            <p className="preview__title">
              공고 {judged}건 판정
              {open.length - judged > 0 && <span className="preview__hidden"> · 숨김 {open.length - judged}건</span>}
            </p>
            <p className="sr-only" aria-live="polite" aria-atomic="true">
              {`미리보기: 참여가능 ${after.go}건, 확인필요 ${after.check}건, 참여불가 ${after.no}건`}
            </p>
            <dl className="preview__stats">
              {(["go", "check", "no"] as const).map((v) => {
                const d = after[v] - before[v];
                return (
                  <div key={v} className={`stat stat--${v}`}>
                    <dt>{VERDICT_LABEL[v]}</dt>
                    <dd>
                      <span className="num">{after[v]}</span>
                      {d !== 0 && <span className={`delta ${d > 0 ? "is-up" : "is-down"}`}>{d > 0 ? `+${d}` : d}</span>}
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p className="preview__fine">저장 전 미리보기입니다. 제외 키워드로 숨긴 공고는 세지 않습니다.</p>
          </aside>
        )}
      </div>
    </div>
  );
}
