import type { Metadata } from "next";
import { getDataSource } from "@/lib/data";
import { ModeBadge } from "@/components/app-context";
import { PrespecsView } from "@/components/PrespecsView";

// 사전규격. The list is matched against the viewer's profile, so PrespecsView runs on the client.

export const metadata: Metadata = { title: "사전규격" };

export default async function PrespecsPage() {
  const ds = await getDataSource();
  const all = await ds.listPrespecs();

  return (
    <div className="page">
      <header className="page__head">
        <p className="eyebrow">
          사전규격 공개 <ModeBadge />
        </p>
        <h1 className="page__title">공고 전에 먼저 보는 사업</h1>
        <p className="page__lede">
          발주기관이 본공고 전에 규격을 공개한 SW 사업입니다. 의견 마감 전에 과업 범위와 자격 조건을 확인하면 제안 준비를 1~2주 앞당길 수 있습니다.
          회사 프로필의 관심 키워드, 수행 실적 기관, 희망 금액대와 맞는 점을 함께 표시합니다.
        </p>
      </header>
      <PrespecsView prespecs={all} now={new Date().toISOString()} />
    </div>
  );
}
