import {
  CallHandler, ExecutionContext, Injectable, NestInterceptor, SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';

/**
 * Marks a public, read-only GET as cacheable for anonymous callers, for `ttlSeconds`.
 * Put it only on endpoints whose anonymous response depends on nothing but the URL.
 */
export const PUBLIC_CACHE_KEY = 'public-cache-ttl';
export const PublicCache = (ttlSeconds: number) => SetMetadata(PUBLIC_CACHE_KEY, ttlSeconds);

export const PUBLIC_CACHE_MAX_ENTRIES = 300;

/**
 * Anonymous-GET micro-cache + HTTP cache headers.
 *
 * Why: every anonymous page view, crawler hit and bot probe otherwise costs a database
 * query, which keeps the scale-to-zero database awake all day.
 *
 * Safety rules:
 *  - Only GET/HEAD on routes marked @PublicCache, and only for requests with NO
 *    Authorization header (auth here is Bearer-only; there are no auth cookies). Any
 *    request that carries credentials — valid or not — bypasses the cache entirely and
 *    gets `private, no-store`, so a logged-in or admin response is never stored or shared.
 *  - Only successful responses are stored; errors (404, 403, 5xx) never are.
 *  - The key is the full URL, so different queries never share an entry.
 *  - Any write (POST/PUT/PATCH/DELETE) clears the cache on that instance at once; other
 *    instances catch up within the TTL. A read that was in flight during a write is not
 *    stored (version check).
 *  - Responses carry `Vary: Authorization`.
 */
@Injectable()
export class PublicCacheInterceptor implements NestInterceptor {
  private readonly store = new Map<string, { body: unknown; expires: number }>();
  private version = 0;

  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();
    const method = String(req.method).toUpperCase();

    if (method !== 'GET' && method !== 'HEAD') {
      this.invalidate();
      return next.handle().pipe(tap({ next: () => this.invalidate(), error: () => this.invalidate() }));
    }

    const ttl = this.reflector.getAllAndOverride<number | undefined>(PUBLIC_CACHE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!ttl) return next.handle();

    // vary() appends, so the CORS layer's `Vary: Origin` is kept.
    if (typeof res.vary === 'function') res.vary('Authorization');
    else res.setHeader('Vary', 'Authorization');
    if (req.headers?.authorization) {
      res.setHeader('Cache-Control', 'private, no-store');
      return next.handle();
    }

    // max-age=0: browsers always revalidate; shared caches may keep it for the TTL.
    res.setHeader('Cache-Control', `public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${ttl * 5}`);

    const key = String(req.originalUrl ?? req.url);
    const hit = this.store.get(key);
    if (hit && hit.expires > Date.now()) return of(hit.body);
    if (hit) this.store.delete(key);

    const version = this.version;
    return next.handle().pipe(
      tap((body) => {
        // Not if a write happened meanwhile; not for status codes other than success.
        if (version !== this.version) return;
        if (res.statusCode && (res.statusCode < 200 || res.statusCode >= 300)) return;
        this.remember(key, body, ttl);
      }),
    );
  }

  private remember(key: string, body: unknown, ttl: number) {
    if (this.store.size >= PUBLIC_CACHE_MAX_ENTRIES) {
      const now = Date.now();
      for (const [k, v] of this.store) if (v.expires <= now) this.store.delete(k);
      while (this.store.size >= PUBLIC_CACHE_MAX_ENTRIES) {
        const oldest = this.store.keys().next().value;
        if (oldest === undefined) break;
        this.store.delete(oldest);
      }
    }
    this.store.set(key, { body, expires: Date.now() + ttl * 1000 });
  }

  private invalidate() {
    this.version++;
    this.store.clear();
  }
}
