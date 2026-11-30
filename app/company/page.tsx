import type { Metadata } from "next";
import { getDataSource } from "@/lib/data";
import { KNOWN_DP_PRODUCTS, KNOWN_LICENSES } from "@/lib/demo";
import { CompanyForm } from "@/components/CompanyForm";
import { listBid } from "@/components/slim";

// 회사 프로필: the editable form and a live preview of how the open notices
// would be judged with the edited values.

export const metadata: Metadata = { title: "회사 프로필" };

export default async function CompanyPage() {
  const ds = await getDataSource();
  const bids = await ds.listBids();
  return (
    <CompanyForm
      bids={bids.map(listBid)}
      now={new Date().toISOString()}
      knownLicenses={KNOWN_LICENSES}
      knownDpProducts={KNOWN_DP_PRODUCTS}
    />
  );
}
