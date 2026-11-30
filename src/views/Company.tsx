import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Building2, Cloud, HardDrive, Loader2, Plus, RotateCcw, Save, Search, Trash2, X } from "lucide-react";
import type { CompanySize, Profile, Record as WorkRecord } from "../engine/types";
import { CREDIT_GRADES, REGIONS, SIZE_LABEL, matchAll } from "../engine/match";
import { formatWon, isoLocal } from "../engine/format";
import { DEMO_BIDS, DEMO_PROFILE, KNOWN_DP_PRODUCTS, KNOWN_LICENSES } from "../data/demo";
import type { StoreMode, Workspace } from "../platform/workspace";
import { verdictCounts } from "../components/charts";
import { DemoBadge } from "../components/primitives";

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

export function Company({
  ws,
  mode,
  onSave,
  onReset,
  notify,
}: {
  ws: Workspace;
  mode: StoreMode;
  onSave: (ws: Workspace) => void;
  onReset: () => void;
  notify: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<Profile>(ws.profile);
  const [lookup, setLookup] = useState<"idle" | "busy" | "done">("idle");
  const baseRef = useRef(ws.profile);
  const licenseAddRef = useRef<HTMLSelectElement>(null);
  const dpAddRef = useRef<HTMLSelectElement>(null);
  const recordAddRef = useRef<HTMLButtonElement>(null);
  // Adopt a profile that changed elsewhere (another tab, a saved copy) only
  // when the form has no unsaved edits.
  useEffect(() => {
    setDraft((d) => (JSON.stringify(d) === JSON.stringify(baseRef.current) ? ws.profile : d));
    baseRef.current = ws.profile;
  }, [ws.profile]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(ws.profile);
  const before = useMemo(() => verdictCounts(matchAll(DEMO_BIDS, ws.profile)), [ws.profile]);
  const after = useMemo(() => verdictCounts(matchAll(DEMO_BIDS, draft)), [draft]);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const runLookup = () => {
    setLookup("busy");
    window.setTimeout(() => {
      setDraft((d) => ({
        ...d,
        licenses: DEMO_PROFILE.licenses,
        directProduction: DEMO_PROFILE.directProduction,
      }));
      setLookup("done");
      notify("등록 업종 1건, 직접생산확인 2건을 불러왔어요(데모).");
    }, 900);
  };

  const updateRecord = (id: string, patch: Partial<WorkRecord>) =>
    set(
      "records",
      draft.records.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    );

  const storeNote: { [K in StoreMode]: { icon: JSX.Element; text: string } } = {
    loading: { icon: <Loader2 aria-hidden="true" size={15} className="spin" />, text: "저장 위치를 확인하는 중" },
    account: { icon: <Cloud aria-hidden="true" size={15} />, text: "Claude 계정에 나만 보이게 저장돼요" },
    browser: { icon: <HardDrive aria-hidden="true" size={15} />, text: "이 브라우저에만 저장돼요" },
    session: { icon: <HardDrive aria-hidden="true" size={15} />, text: "이번 방문 동안만 유지돼요" },
  };

  return (
    <div className="page company">
      <header className="page__head">
        <p className="eyebrow">
          회사 프로필 {!ws.customized && <DemoBadge />}
        </p>
        <h1 className="page__title">판정은 이 정보로 계산됩니다</h1>
        <p className="page__lede">
          업종, 지역, 기업 규모, 직접생산확인, 실적이 공고의 참가자격과 하나씩 대조됩니다. 값을 바꾸면 미리보기 결과가 바로 달라집니다.
        </p>
      </header>

      <div className="company__grid">
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            onSave({ ...ws, profile: draft, customized: true });
            notify("프로필을 저장했어요. 피드도 다시 계산했어요.");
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
                  <button type="button" className="btn btn--ghost btn--sm" onClick={runLookup} disabled={lookup === "busy"}>
                    {lookup === "busy" ? <Loader2 aria-hidden="true" size={15} className="spin" /> : <Search aria-hidden="true" size={15} />}
                    등록정보 불러오기
                  </button>
                </div>
                <p id="biz-no-hint" className="field__hint">
                  실데이터 연결 후에는 나라장터 조달업체 정보로 등록 업종을, 공공구매종합정보망으로 직접생산확인을 가져옵니다. 지금은 데모 값을 채웁니다.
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
                  onChange={(e) => set("region", e.target.value)}
                  aria-describedby="region-hint"
                >
                  {REGIONS.map((r) => (
                    <option key={r} value={r}>
                      {r === "전남광주" ? "전남광주통합특별시" : r}
                    </option>
                  ))}
                </select>
                <p id="region-hint" className="field__hint">
                  지역 제한은 법인등기부상 본점 소재지로 판단합니다.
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
                        set("licenses", draft.licenses.filter((x) => x.code !== l.code));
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
                  const l = KNOWN_LICENSES.find((x) => x.code === e.target.value);
                  if (l && !draft.licenses.some((x) => x.code === l.code)) set("licenses", [...draft.licenses, l]);
                }}
              >
                <option value="">+ 업종 추가</option>
                {KNOWN_LICENSES.filter((l) => !draft.licenses.some((x) => x.code === l.code)).map((l) => (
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
                        set("directProduction", draft.directProduction.filter((x) => x.product !== d.product));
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
                    const until = new Date();
                    until.setFullYear(until.getFullYear() + 1);
                    set("directProduction", [...draft.directProduction, { product: p, validUntil: isoLocal(until) }]);
                  }
                }}
              >
                <option value="">+ 증명 추가</option>
                {KNOWN_DP_PRODUCTS.filter((p) => !draft.directProduction.some((x) => x.product === p)).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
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
                      set("records", draft.records.filter((x) => x.id !== r.id));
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
                  { id: `r${Date.now()}`, title: "", agency: "", amount: 0, year: new Date().getFullYear(), keywords: [] },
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
              {storeNote[mode].icon}
              {storeNote[mode].text}
            </p>
            <div className="savebar__actions">
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => setDraft(ws.profile)} disabled={!dirty}>
                <RotateCcw aria-hidden="true" size={15} /> 되돌리기
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  onReset();
                  setDraft(DEMO_PROFILE);
                  notify("데모 회사 프로필로 되돌렸어요.");
                }}
              >
                <Building2 aria-hidden="true" size={15} /> 데모 회사로
              </button>
              <button type="submit" className="btn btn--accent" disabled={!dirty}>
                <Save aria-hidden="true" size={16} /> 저장
              </button>
            </div>
          </div>
        </form>

        <aside className="preview" aria-label="변경 결과 미리보기">
          <p className="eyebrow">이 조건이면</p>
          <p className="preview__title">
            공고 {after.go + after.check + after.no}건 판정
            {DEMO_BIDS.length - (after.go + after.check + after.no) > 0 && (
              <span className="preview__hidden"> · 숨김 {DEMO_BIDS.length - (after.go + after.check + after.no)}건</span>
            )}
          </p>
          <p className="sr-only" aria-live="polite" aria-atomic="true">
            {`미리보기: 참여가능 ${after.go}건, 확인필요 ${after.check}건, 참여불가 ${after.no}건`}
          </p>
          <dl className="preview__stats">
            {(["go", "check", "no"] as const).map((v) => {
              const d = after[v] - before[v];
              return (
                <div key={v} className={`stat stat--${v}`}>
                  <dt>{v === "go" ? "참여가능" : v === "check" ? "확인필요" : "참여불가"}</dt>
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
      </div>
    </div>
  );
}
