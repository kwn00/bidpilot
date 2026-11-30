// List pages send hundreds of notices to the browser, where they are matched
// against the viewer's profile. Leave out what list views never show.

import type { Bid } from "@/lib/domain/types";

/** A notice trimmed for feeds and previews; still a valid Bid for the engine. */
export function listBid(bid: Bid): Bid {
  return {
    ...bid,
    summary: "",
    scope: [],
    attachments: [],
    competition: bid.competition.incumbent ? { incumbent: bid.competition.incumbent } : {},
  };
}
