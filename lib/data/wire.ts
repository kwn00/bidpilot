import type { Bid, Requirement, RequirementRule } from "../domain/types";

// The notice list as it crosses from a server page to a client view (오늘 공고,
// 회사 프로필). Up to LIST_LIMIT notices with every requirement go into the
// page's RSC payload, where each object key is written out in full and escaped
// again inside the HTML. A requirement is sent as a short array instead of an
// object, and fields that are always empty in a list are left out; the client
// rebuilds the same Bid objects with unpackBids(). Lossless for any Bid:
// unpackBids(packBids(bids)) equals bids.

/** [id, title, rule, 0 = api | 1 = attachment, label, quote]; trailing empty strings are left out. */
export type PackedRequirement =
  | [id: string, title: string, rule: RequirementRule, kind: 0 | 1]
  | [id: string, title: string, rule: RequirementRule, kind: 0 | 1, label: string]
  | [id: string, title: string, rule: RequirementRule, kind: 0 | 1, label: string, quote: string];

/** A Bid whose requirements are packed and whose empty attachments, summary and scope are left out. */
export type PackedBid = Omit<Bid, "requirements" | "attachments" | "summary" | "scope"> & {
  reqs: PackedRequirement[];
  attachments?: Bid["attachments"];
  summary?: string;
  scope?: Bid["scope"];
};

function packRequirement(r: Requirement): PackedRequirement {
  const kind = r.source.kind === "api" ? 0 : 1;
  if (r.source.quote) return [r.id, r.title, r.rule, kind, r.source.label, r.source.quote];
  if (r.source.label) return [r.id, r.title, r.rule, kind, r.source.label];
  return [r.id, r.title, r.rule, kind];
}

function unpackRequirement([id, title, rule, kind, label = "", quote = ""]: PackedRequirement): Requirement {
  return { id, title, rule, source: { kind: kind === 0 ? "api" : "attachment", label, quote } };
}

export function packBids(bids: readonly Bid[]): PackedBid[] {
  return bids.map(({ requirements, attachments, summary, scope, ...rest }) => {
    const out: PackedBid = { ...rest, reqs: requirements.map(packRequirement) };
    if (attachments.length > 0) out.attachments = attachments;
    if (summary) out.summary = summary;
    if (scope.length > 0) out.scope = scope;
    return out;
  });
}

export function unpackBids(packed: readonly PackedBid[]): Bid[] {
  return packed.map(({ reqs, attachments = [], summary = "", scope = [], ...rest }) => ({
    ...rest,
    attachments,
    summary,
    scope,
    requirements: reqs.map(unpackRequirement),
  }));
}
