# BUG-022: sitemap.xml, robots.txt, feed.xml and canonical links used the backend address

**Status:** `fixed` (branch `fix/fvr-privacy-discovery`, not yet deployed)
**Reported:** 2026-12-20
**Severity:** `high` (SEO / discovery)
**Area:** frontend, SEO, feed

---

## Description

Live checks showed `/feed.xml` (102 `run.app` URLs, title and description "AECMS", capped at 50 of 77 articles), `/sitemap.xml` (only `/`, `/articles`, `/shop`, all on the `*.run.app` backend) and `/robots.txt` (`Sitemap:` pointing at the backend, which has no sitemap and returns 404).

## Root causes

1. **Wrong base URL.** All three used `NEXT_PUBLIC_API_URL` as "the site address". In the deploy workflow that variable is the **backend** Cloud Run URL (`--build-arg NEXT_PUBLIC_API_URL="$BACKEND_URL"`), so every link pointed at the backend. The same constant also fed the canonical-domain fallback in `seoMeta.ts` and the breadcrumb JSON-LD on article, product and page routes.
2. **Statically baked.** `sitemap.ts` and `robots.ts` were prerendered at build time, when no runtime site address exists.
3. **Listing calls silently failed.** The sitemap asked for `limit=1000` (the API maximum is 100, so validation returned 400 and the catch returned an empty list: the sitemap contained only its three static URLs). The feed asked for `limit=50`, used non-existent `sort`/`order` parameters, and read title/description from `/settings/general` (an authenticated endpoint) instead of the public settings.

## Fix

- `frontend/lib/siteUrl.ts` — `getSiteUrl()` resolves the public origin from `SITE_URL`, then `NEXT_PUBLIC_SITE_URL`, then `NEXT_PUBLIC_BASE_DOMAIN` (already set by the deploy workflow), then the request's own `X-Forwarded-Host`/`Host`, then localhost. It never reads `NEXT_PUBLIC_API_URL`.
- `frontend/lib/publicContent.ts` — `fetchAllPages()` pages through listings 100 at a time; `pagePaths()` builds nested page addresses.
- `sitemap.ts`, `robots.ts`, `feed.xml/route.ts` are `force-dynamic`, use the above, include every published article, product and page (nested pages by full path; `_home_` and unreachable pages excluded), and the feed takes its title and description from the SEO settings (then general title/tagline).
- `seoMeta.ts` and the three route pages use the public origin for canonical URLs and breadcrumbs.
- Tests: `frontend/__tests__/lib/siteUrl.test.ts`, `publicContent.test.ts`, `__tests__/app/discovery.test.ts`.

## Deployment note

No new variable is required: the deploy workflow already sets `NEXT_PUBLIC_BASE_DOMAIN` (the bare domain) on the frontend service, and the origin is derived from it. Setting `SITE_URL=https://<your domain>` on the frontend service makes it explicit. `seo.canonical_domain` (Settings → SEO), when filled in, still controls canonical tags and structured data.
