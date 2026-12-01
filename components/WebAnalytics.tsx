"use client";

// Vercel Web Analytics (page views, cookieless) and Speed Insights (Core Web
// Vitals from real visits). Neither records anything in development. Query
// strings and fragments are dropped before sending: login links carry one-time
// codes (/auth/callback?code=…) and return paths (?next=…) that have no place
// in either dashboard.

import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";

export function stripQuery<T extends { url: string }>(event: T): T {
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
  return (
    <>
      <Analytics beforeSend={stripQuery} />
      <SpeedInsights beforeSend={stripQuery} />
    </>
  );
}
