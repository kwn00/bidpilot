"use client";

// Vercel Web Analytics (page views only; cookieless). Records nothing in
// development. Query strings are dropped before sending: login links carry
// one-time codes (/auth/callback?code=…) and return paths (?next=…) that have
// no place in analytics.

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";

export function stripQuery(event: BeforeSendEvent): BeforeSendEvent {
  try {
    const url = new URL(event.url);
    url.search = "";
    url.hash = "";
    return { ...event, url: url.toString() };
  } catch {
    return event;
  }
}

export function WebAnalytics() {
  return <Analytics beforeSend={stripQuery} />;
}
