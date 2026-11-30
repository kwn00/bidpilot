import type { Metadata } from "next";
import { getDataSource } from "@/lib/data";
import { formatWon } from "@/lib/domain/format";
import { SIZE_LABEL, regionLabel } from "@/lib/domain/match";

// 회사 프로필 — minimal read-only version (foundation). The UI agent ports
// the editable form and live preview from prototype/src/views/Company.tsx.

export const metadata: Metadata = { title: "회사 프로필" };

export default async function CompanyPage() {
  const ds = await getDataSource();
  const { profile, customized } = await ds.getProfile();

  return (
    <div className="page company">
      <header className="page__head">
        <p className="eyebrow">
          회사 프로필 {!customized && <span className="demo-badge">가상 데이터</span>}
        </p>
        <h1 className="page__title">판정은 이 정보로 계산됩니다</h1>
        <p className="page__lede">
          업종, 지역, 기업 규모, 직접생산확인, 실적이 공고의 참가자격과 하나씩 대조됩니다.
        </p>
      </header>
      <dl className="kv">
        <div>
          <dt>회사명</dt>
          <dd>{profile.companyName}</dd>
        </div>
        <div>
          <dt>기업 규모</dt>
          <dd>{SIZE_LABEL[profile.size]}</dd>
        </div>
        <div>
          <dt>본사 소재지</dt>
          <dd>{profile.region ? regionLabel(profile.region) : "-"}</dd>
        </div>
        <div>
          <dt>등록 업종</dt>
          <dd>{profile.licenses.map((l) => `${l.name} [${l.code}]`).join(", ") || "-"}</dd>
        </div>
        <div>
          <dt>직접생산확인</dt>
          <dd>{profile.directProduction.map((d) => `${d.product}(~${d.validUntil.replaceAll("-", ".")})`).join(", ") || "-"}</dd>
        </div>
        <div>
          <dt>신용평가등급</dt>
          <dd>{profile.creditGrade || "-"}</dd>
        </div>
        <div>
          <dt>희망 금액대</dt>
          <dd className="num">
            {formatWon(profile.amountMin)} ~ {formatWon(profile.amountMax)}
          </dd>
        </div>
      </dl>
      <h2 className="section__title">수행 실적 {profile.records.length}건</h2>
      <ul className="scope">
        {profile.records.map((r) => (
          <li key={r.id}>
            {r.title} ({r.agency}, {r.year}년, {formatWon(r.amount)})
          </li>
        ))}
      </ul>
    </div>
  );
}
