import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { getDataSource } from "@/lib/data";
import { BidDetail } from "@/components/BidDetail";

// 공고 상세. The verdict is computed in the browser from the viewer's profile;
// this page sends the full notice.

/** Ids are URL-safe, but tolerate an encoded or malformed segment instead of throwing. */
function decodeId(raw: string): string {
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** One lookup per request, shared by generateMetadata and the page. */
const loadBid = cache(async (id: string) => {
  const ds = await getDataSource();
  return ds.getBid(id);
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const bid = await loadBid(decodeId(id));
  return { title: bid ? bid.title : "공고를 찾을 수 없어요" };
}

export default async function BidPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const bid = await loadBid(decodeId(id));
  if (!bid) notFound();

  let prespecNo: string | undefined;
  if (bid.prespecId) {
    const ds = await getDataSource();
    prespecNo = (await ds.listPrespecs()).find((p) => p.id === bid.prespecId)?.no;
  }

  return <BidDetail key={bid.id} bid={bid} prespecNo={prespecNo} />;
}
