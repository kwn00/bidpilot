import { useEffect, useState } from "react";

// Hash routes. The artifact viewer passes only a plain `#name` through, so
// every view is one ASCII name: #today, #prespec, #watch, #company, #bid-b01.

export type Route =
  | { name: "today" }
  | { name: "prespec" }
  | { name: "watch" }
  | { name: "company" }
  | { name: "bid"; id: string };

export function parseHash(hash: string): Route {
  const h = hash.replace(/^#/, "");
  if (h.startsWith("bid-")) return { name: "bid", id: h.slice(4) };
  if (h === "prespec" || h === "watch" || h === "company") return { name: h };
  return { name: "today" };
}

export function hrefFor(route: Route): string {
  return route.name === "bid" ? `#bid-${route.id}` : `#${route.name}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}
