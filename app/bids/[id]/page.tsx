import type { Metadata } from "next";
import { cache } from "react";
import { notFound, unstable_rethrow } from "next/navigation";
import { getDataSource } from "@/lib/data";
import type { Bid } from "@/lib/domain/types";
import { BidDetail } from "@/components/BidDetail";
import { LoadFailed } from "@/components/LoadFailed";

// 공고 상세. The verdict is computed in the browser from the viewer's profile;
// this page sends the full notice. A notice that does not exist is a 404; a
// read that failed (Supabase briefly unreachable) gets its own retry screen
// instead, so a transient error never claims the notice is gone.

/** Ids are URL-safe, but tolerate an encoded or malformed segment instead of throwing. */
function decodeId(raw: string): string {
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

type Loaded = { status: "found"; bid: Bid } | { status: "missing" } | { status: "failed" };

/** One lookup per request, shared by generateMetadata and the page. */
const loadBid = cache(async (id: string): Promise<Loaded> => {
  const ds = await getDataSource();
  try {
    const bid = await ds.getBid(id);
    return bid ? { status: "found", bid } : { status: "missing" };
  } catch (err) {
    unstable_rethrow(err);
    console.error("[bids] notice unavailable:", err instanceof Error ? err.message.slice(0, 200) : String(err));
    return { status: "failed" };
  }
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const loaded = await loadBid(decodeId(id));
  if (loaded.status === "found") return { title: loaded.bid.title };
  if (loaded.status === "failed") return { title: "공고를 불러오지 못했어요", robots: { index: false } };
  return { title: "공고를 찾을 수 없어요" };
}

export default async function BidPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  const id = decodeId(raw);
  const loaded = await loadBid(id);
  if (loaded.status === "missing") notFound();
  if (loaded.status === "failed") {
    return (
      <LoadFailed
        eyebrow="공고 상세"
        title="공고를 불러오지 못했어요"
        lede="공고 데이터에 잠시 연결하지 못했어요. 공고가 없어진 것은 아니니 잠시 뒤 다시 시도해 주세요."
        retryHref={`/bids/${encodeURIComponent(id)}`}
        back={{ href: "/", label: "오늘 공고로 돌아가기" }}
      />
    );
  }
  const { bid } = loaded;

  let prespecNo: string | undefined;
  if (bid.prespecId) {
    const ds = await getDataSource();
    prespecNo = (await ds.listPrespecs()).find((p) => p.id === bid.prespecId)?.no;
  }

  return <BidDetail key={bid.id} bid={bid} prespecNo={prespecNo} now={new Date().toISOString()} />;
}
