# Public caching (Neon wake-up reduction, phase 2)

Goal: anonymous traffic (visitors, crawlers, bots) must not query the database on every hit,
because every query wakes the scale-to-zero Neon compute.

## Layers (outermost first)

| Layer | What | Where | Staleness |
|---|---|---|---|
| Full-route ISR | `/articles`, `/shop` (cookie-free shells; lists load client-side) | Next.js, per instance | ≤ 5 min (`revalidate = 300`) |
| HTTP `Cache-Control` | `/sitemap.xml`, `/robots.txt` (`next.config.mjs` → `lib/publicCacheHeaders.mjs`), `/feed.xml` (route), ISR pages (Next adds `s-maxage=300`) | for a CDN/proxy in front; Cloud Run itself does not cache | 1 h (+ SWR 24 h) |
| Next data cache | server `fetch(..., { next: { revalidate } })`: settings 300 s, home page 60 s, `/pages/by-path` 60 s, article/product by slug 60 s | Next.js, per instance | ≤ the revalidate value |
| Backend anonymous cache | `@PublicCache(ttl)` + `PublicCacheInterceptor` on public GETs (articles, products, pages, tags: 60 s; `/settings-public/*`: 120 s; `/domain-routing`: 300 s) | NestJS, per instance | ≤ TTL; **cleared immediately on any write to that instance** |

## Safety rules

- Never cached: anything with an `Authorization` header (valid or not → `private, no-store`),
  cart, checkout, orders, account, auth, comments, admin, MCP, and every non-GET.
- Auth is Bearer-header only (no auth cookies), so "no Authorization header" ⇒ anonymous.
- ISR pages contain no per-user or per-host data: user state is client-side; the canonical URL
  comes from configuration (`SITE_URL`/`NEXT_PUBLIC_*`/the site's SEO setting), never from the
  request `Host`. If nothing is configured, `getSiteUrl()` reads request headers, which makes
  the page dynamic (uncached) — it degrades safely rather than caching a host.
- Pages with unbounded URL space (`/[...slug]`, `/articles/[slug]`, `/shop/[slug]`, home)
  stay `force-dynamic`: ISR would store one page per URL a bot invents, and Cloud Run's
  filesystem is RAM-backed. They still benefit from the data cache and the backend cache.

## Operational notes

- A deploy whose frontend build cannot reach the backend simply builds `/articles` and `/shop`
  as dynamic pages (no ISR) — never with wrong data. With the backend reachable they are
  prerendered at build and refreshed every 5 minutes.
- Edits show up on public pages within the staleness window above; the backend instance that
  handled the edit shows them immediately.
