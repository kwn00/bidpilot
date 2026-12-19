import type { Metadata } from "next";
import { getDataSource, listBidsOrNull } from "@/lib/data";
import { packBids } from "@/lib/data/wire";
import { KNOWN_DP_PRODUCTS, KNOWN_LICENSES } from "@/lib/domain/catalog";
import { CompanyForm } from "@/components/CompanyForm";

// 회사 프로필: the editable form and a live preview of how the open notices
// would be judged with the edited values. When the notices cannot be read,
// the form still works and the preview says why it is empty.

export const metadata: Metadata = { title: "회사 프로필" };

export default async function CompanyPage() {
  const ds = await getDataSource();
  const list = await listBidsOrNull(ds, "company");
  return (
    <CompanyForm
      bids={packBids(list?.bids ?? [])}
      bidsFailed={list === null}
      now={new Date().toISOString()}
      knownLicenses={KNOWN_LICENSES}
      knownDpProducts={KNOWN_DP_PRODUCTS}
    />
  );
}
