// List pages send up to LIST_LIMIT (2,500) notices to the browser, where they are matched
// against the viewer's profile. DataSource.listBids() already returns rows
// trimmed this way; the rule lives next to the list contract in lib/data.

export { listBid } from "@/lib/data/open-bids";
