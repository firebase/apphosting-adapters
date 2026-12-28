import type * as http from "http";
import { resolveRoutes } from "@next/routing";
import type { NextRoutingManifest, NextRoutingRoute } from "../contracts";

export interface GuardRequestLike {
  url?: string;
  headers?: http.IncomingHttpHeaders | Record<string, string | string[] | undefined>;
}

function emptyBody(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

/**
 * Removes trailing `/` characters in linear time. The input is the request path, so a
 * `/\/+$/` regex (polynomial on long runs of `/`) would let a crafted URL burn CPU.
 */
function stripTrailingSlashes(input: string): string {
  let end = input.length;
  while (end > 0 && input.charCodeAt(end - 1) === 47 /* "/" */) {
    end--;
  }
  return input.slice(0, end);
}

export function toHeaders(
  rawHeaders?: http.IncomingHttpHeaders | Record<string, string | string[] | undefined>,
): Headers {
  const headers = new Headers();
  if (!rawHeaders || typeof rawHeaders !== "object") {
    return headers;
  }
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    try {
      if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(key, String(item));
        }
      } else {
        headers.set(key, String(value));
      }
    } catch {
      // Ignore invalid HTTP header names/values in user request headers
    }
  }
  return headers;
}

function isValidRouteArray(routes: unknown): routes is NextRoutingRoute[] {
  if (!Array.isArray(routes)) {
    return false;
  }
  for (const route of routes) {
    if (!route || typeof route !== "object") {
      return false;
    }
    const r = route as Partial<NextRoutingRoute>;
    if (typeof r.sourceRegex !== "string") {
      return false;
    }
    if (r.has !== undefined && !Array.isArray(r.has)) {
      return false;
    }
    if (r.missing !== undefined && !Array.isArray(r.missing)) {
      return false;
    }
    // Verify regex compiles cleanly; invalid regex returns false so callers fail closed.
    try {
      new RegExp(r.sourceRegex);
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Returns true if a routing rule carries `has` or `missing` conditions that can vary
 * responses by request headers, cookies, query parameters, or host.
 *
 * Next.js marks its own internal headers/redirects (such as the `trailingSlash: true`
 * file-extension redirect carrying `missing: [{ type: "header", key: "x-nextjs-data" }]`)
 * with `priority: true`; user `next.config` rules cannot set `priority`.
 */
export function isConditionalRoute(route: NextRoutingRoute): boolean {
  if (route.priority) {
    return false;
  }
  return (
    (Array.isArray(route.has) && route.has.length > 0) ||
    (Array.isArray(route.missing) && route.missing.length > 0)
  );
}

/**
 * Counts user-level conditional (`has`/`missing`) routes across `beforeMiddleware`
 * (headers and redirects), `beforeFiles`, `afterFiles`, and `fallback` rewrites.
 */
export function countConditionalConfigRoutes(manifest: NextRoutingManifest): number {
  const r = manifest?.routing;
  if (!r || typeof r !== "object") {
    return 0;
  }
  let count = 0;
  for (const phase of [r.beforeMiddleware, r.beforeFiles, r.afterFiles, r.fallback]) {
    if (!Array.isArray(phase)) {
      continue;
    }
    for (const route of phase) {
      if (route && isConditionalRoute(route)) {
        count++;
      }
    }
  }
  return count;
}

export function isValidManifestShape(manifest: unknown): manifest is NextRoutingManifest {
  if (!manifest || typeof manifest !== "object") {
    return false;
  }
  const m = manifest as Partial<NextRoutingManifest>;
  if (m.version !== 1) return false;
  if (typeof m.buildId !== "string" || m.buildId.length === 0) return false;
  if (typeof m.basePath !== "string") return false;
  if (!Array.isArray(m.pathnames)) return false;
  if (!m.routing || typeof m.routing !== "object") return false;

  const r = m.routing;
  if (!isValidRouteArray(r.beforeMiddleware)) return false;
  if (!isValidRouteArray(r.beforeFiles)) return false;
  if (!isValidRouteArray(r.afterFiles)) return false;
  if (!Array.isArray(r.dynamicRoutes)) return false;
  if (!Array.isArray(r.onMatch)) return false;
  if (!isValidRouteArray(r.fallback)) return false;
  if (r.middlewareMatchers !== undefined && !Array.isArray(r.middlewareMatchers)) {
    return false;
  }
  if (Array.isArray(r.middlewareMatchers)) {
    for (const matcher of r.middlewareMatchers) {
      if (!matcher || typeof matcher.sourceRegex !== "string") {
        return false;
      }
      // Verify regex compiles cleanly; invalid regex returns false so callers fail closed.
      try {
        new RegExp(matcher.sourceRegex);
      } catch {
        return false;
      }
    }
  }
  return true;
}

function pathHasPrefix(pathname: string, prefix: string, caseSensitive: boolean): boolean {
  if (!prefix) return true;
  const normPath = caseSensitive ? pathname : pathname.toLowerCase();
  const normPrefix = caseSensitive ? prefix : prefix.toLowerCase();
  return normPath === normPrefix || normPath.startsWith(normPrefix + "/");
}

function stripBasePath(pathname: string, basePath: string, caseSensitive: boolean): string {
  if (!basePath || !pathHasPrefix(pathname, basePath, caseSensitive)) {
    return pathname;
  }
  const rest = pathname.slice(basePath.length);
  return rest.startsWith("/") ? rest : rest ? `/${rest}` : "/";
}

function stripLocalePrefix(
  pathname: string,
  locales: readonly string[] | undefined,
  caseSensitive: boolean,
): string {
  if (!locales || locales.length === 0) {
    return pathname;
  }
  const segments = pathname.split("/");
  const firstSeg = segments[1];
  if (!firstSeg) {
    return pathname;
  }
  const matched = locales.find((loc) =>
    caseSensitive ? loc === firstSeg : loc.toLowerCase() === firstSeg.toLowerCase(),
  );
  if (!matched) {
    return pathname;
  }
  const rest = "/" + segments.slice(2).join("/");
  return rest === "" ? "/" : rest;
}

function normalizeNextDataPath(
  pathname: string,
  buildId: string,
): { normalized: string; wasNextData: boolean } {
  const prefix = `/_next/data/${buildId}/`;
  if (!pathname.startsWith(prefix) || !pathname.endsWith(".json")) {
    return { normalized: pathname, wasNextData: false };
  }
  let inner = pathname.slice(prefix.length - 1, -".json".length);
  if (inner === "/index") {
    inner = "/";
  } else if (inner.endsWith("/index")) {
    inner = inner.slice(0, -"/index".length) || "/";
  }
  return { normalized: inner || "/", wasNextData: true };
}

/**
 * Internal sentinel response header injected on conditional (`has`/`missing`) routes
 * when delegating evaluation to `@next/routing`'s `resolveRoutes`. Because `@next/routing`
 * starts `resolvedHeaders` empty (never copying incoming request headers), presence of this
 * header in the returned `resolvedHeaders` proves `@next/routing` matched a conditional rule.
 */
const CONDITIONAL_ROUTE_SENTINEL_HEADER = "x-cloudrun-conditional-route-guard";

/**
 * Rewrites user-level conditional (`has`/`missing`) routes in a routing phase into
 * condition-free sentinel header rules so `@next/routing`'s `resolveRoutes` matches them
 * fail-closed (regardless of whether `has`/`missing` holds on the current request) while
 * keeping unconditional routes, phase ordering, `i18n`, `basePath`, and rewrite chaining
 * 100% governed by `@next/routing`.
 */
function tagConditionalRoutesInPhase(routes: NextRoutingRoute[]): NextRoutingRoute[] {
  return routes.map((route) => {
    if (!isConditionalRoute(route)) {
      return route;
    }
    return {
      sourceRegex: route.sourceRegex,
      headers: { [CONDITIONAL_ROUTE_SENTINEL_HEADER]: "1" },
    };
  });
}

export type GuardEvaluator = (req: GuardRequestLike | null | undefined) => Promise<boolean>;

/**
 * Validates `manifest` once and precomputes routing tables so request-time guard checks
 * do not re-validate or recompile route regexes on every incoming request.
 *
 * Returns an async evaluator that fails closed (`true`) on any invalid manifest, malformed
 * request target, `undefined` `middlewareMatchers`, matching middleware / conditional
 * (`has`/`missing`) `next.config` rule, or runtime error.
 */
export function createGuardEvaluator(manifest: NextRoutingManifest): GuardEvaluator {
  try {
    if (!isValidManifestShape(manifest)) {
      return () => Promise.resolve(true);
    }

    const r = manifest.routing;
    // Undefined middlewareMatchers means match-all in @next/routing.
    if (r.middlewareMatchers === undefined) {
      return () => Promise.resolve(true);
    }

    const hasConditionalRoutes = countConditionalConfigRoutes(manifest) > 0;
    const hasMiddleware = r.middlewareMatchers.length > 0;
    const caseSensitive = r.caseSensitive ?? false;
    const basePath = manifest.basePath || "";
    const buildId = manifest.buildId;
    const i18n = manifest.i18n;
    const pathnames = manifest.pathnames;

    const baseRoutes = {
      caseSensitive,
      beforeMiddleware: r.beforeMiddleware,
      middlewareMatchers: r.middlewareMatchers,
      beforeFiles: r.beforeFiles,
      afterFiles: r.afterFiles,
      dynamicRoutes: r.dynamicRoutes,
      onMatch: r.onMatch,
      fallback: r.fallback,
      shouldNormalizeNextData: r.shouldNormalizeNextData ?? true,
    };

    const taggedRoutes = hasConditionalRoutes
      ? {
          ...baseRoutes,
          beforeMiddleware: tagConditionalRoutesInPhase(r.beforeMiddleware),
          beforeFiles: tagConditionalRoutesInPhase(r.beforeFiles),
          afterFiles: tagConditionalRoutesInPhase(r.afterFiles),
          fallback: tagConditionalRoutesInPhase(r.fallback),
        }
      : baseRoutes;

    const outsideBasePathRoutes = {
      ...taggedRoutes,
      middlewareMatchers: [],
    };

    return async (req: GuardRequestLike | null | undefined): Promise<boolean> => {
      try {
        if (!req || typeof req.url !== "string" || req.url.length === 0) {
          return true;
        }

        const target = req.url;
        // Enforce origin-form target: must start with single '/', no '\\'
        if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\")) {
          return true;
        }

        const rawHost = req.headers?.host;
        const host = (Array.isArray(rawHost) ? rawHost[0] : rawHost)?.trim() || "localhost";
        const parsedUrl = new URL(target, `http://${host}`);

        // Decode pathname upfront to catch invalid %-sequences (URIError -> catch -> true)
        // and encoded '//' or '\' or null byte bypasses.
        const decodedPathname = decodeURIComponent(parsedUrl.pathname);
        if (
          !decodedPathname.startsWith("/") ||
          decodedPathname.startsWith("//") ||
          decodedPathname.includes("\\") ||
          decodedPathname.includes("\0")
        ) {
          return true;
        }

        if (!hasMiddleware && !hasConditionalRoutes) {
          return false;
        }

        const insideBasePath =
          !basePath ||
          pathHasPrefix(parsedUrl.pathname, basePath, caseSensitive) ||
          pathHasPrefix(decodedPathname, basePath, caseSensitive);

        // If basePath is configured and the request does not start with basePath,
        // Next.js does not invoke middleware; only conditional rules with `basePath: false`
        // can match outside basePath.
        if (!insideBasePath && !hasConditionalRoutes) {
          return false;
        }

        const headers = toHeaders(req.headers);

        const runResolveOnUrl = async (
          candidateUrl: URL,
          candidateBasePath: string,
          candidateI18n: NextRoutingManifest["i18n"],
          routesConfig: typeof baseRoutes,
        ): Promise<boolean> => {
          let ran = false;
          const result = await resolveRoutes({
            // Pass a copy so the original URL stays intact for the retry passes below, even if
            // resolveRoutes rewrites the URL it receives.
            url: new URL(candidateUrl.href),
            buildId,
            basePath: candidateBasePath,
            i18n: candidateI18n ?? undefined,
            headers,
            requestBody: emptyBody(),
            pathnames,
            routes: routesConfig,
            invokeMiddleware: () => {
              ran = true;
              return Promise.resolve({});
            },
          });
          return ran || Boolean(result.resolvedHeaders?.has(CONDITIONAL_ROUTE_SENTINEL_HEADER));
        };

        // Outside basePath: middleware never runs, so evaluate with empty middlewareMatchers,
        // empty basePath, and no i18n so only conditional `basePath: false` rules are matched
        // via @next/routing without prepending basePath/defaultLocale or triggering middleware.
        if (!insideBasePath) {
          if (await runResolveOnUrl(parsedUrl, "", null, outsideBasePathRoutes)) {
            return true;
          }
          if (decodedPathname !== parsedUrl.pathname) {
            const decodedUrl = new URL(parsedUrl.toString());
            decodedUrl.pathname = decodedPathname;
            if (await runResolveOnUrl(decodedUrl, "", null, outsideBasePathRoutes)) {
              return true;
            }
          }
          return false;
        }

        // 1. Primary check via @next/routing resolveRoutes as-is.
        if (await runResolveOnUrl(parsedUrl, basePath, i18n, taggedRoutes)) {
          return true;
        }

        // 2. If percent-decoding changed the pathname (e.g. %2D, %5F), retry on decodedPathname.
        if (decodedPathname !== parsedUrl.pathname) {
          const decodedUrl = new URL(parsedUrl.toString());
          decodedUrl.pathname = decodedPathname;
          if (await runResolveOnUrl(decodedUrl, basePath, i18n, taggedRoutes)) {
            return true;
          }
        }

        // 3. Normalization pass for:
        //    - /_next/data/<buildId>/<path>.json (since @next/routing runs shouldInvokeMiddlewareForRequest
        //      before normalizeNextDataUrl, skips defaultLocale detection on /_next/data URLs, and skips
        //      normalization when shouldNormalizeNextData is false)
        //    - basePath + i18n locale prefix stripping (when middlewareMatchers do not have basePath/locale
        //      pre-baked)
        //    - trailing slash normalization (when beforeMiddleware does not already contain the slash redirect)
        const afterBase = stripBasePath(decodedPathname, basePath, caseSensitive);
        const { normalized: afterData, wasNextData } = normalizeNextDataPath(afterBase, buildId);
        const afterLocale = stripLocalePrefix(afterData, i18n?.locales, caseSensitive);
        const trimmedTrailing =
          afterLocale.length > 1 && afterLocale.endsWith("/")
            ? stripTrailingSlashes(afterLocale) || "/"
            : afterLocale;

        // 3a. BasePath-preserving candidates (e.g. normalized /_next/data URLs): evaluate with
        // taggedRoutes so @next/routing applies i18n defaultLocale / domains and checks both
        // middleware and conditional next.config rules without falsely stripping basePath into
        // `basePath: false` rules.
        if (wasNextData) {
          const dataCandidates = new Set<string>();
          const rebased = basePath
            ? afterData === "/"
              ? basePath
              : `${basePath}${afterData}`
            : afterData;
          dataCandidates.add(rebased);
          // Also check with trailing slash so `trailingSlash: true` apps (where Next's internal
          // 308 redirect matches non-trailing paths like `/pricing` or `/docs` and exits early
          // before `beforeFiles`/`afterFiles`/`fallback`) still evaluate downstream rules.
          if (!rebased.endsWith("/")) {
            dataCandidates.add(`${rebased}/`);
          }
          for (const candidatePath of dataCandidates) {
            const candidateUrl = new URL(parsedUrl.toString());
            candidateUrl.pathname = candidatePath;
            if (await runResolveOnUrl(candidateUrl, basePath, i18n, taggedRoutes)) {
              return true;
            }
          }
        }

        // 3b. Stripped basePath/locale/trailing-slash candidates for middleware matchers only
        // (use untagged baseRoutes so stripping basePath from e.g. `/docs/legacy` never matches
        // a `basePath: false` conditional rule on `/legacy`).
        if (hasMiddleware) {
          const middlewareCandidates = new Set<string>();
          if (afterLocale !== decodedPathname) {
            middlewareCandidates.add(afterLocale);
          }
          if (trimmedTrailing !== decodedPathname) {
            middlewareCandidates.add(trimmedTrailing);
          }
          if (wasNextData && basePath) {
            const withBase = afterLocale === "/" ? basePath : `${basePath}${afterLocale}`;
            middlewareCandidates.add(withBase);
            if (i18n?.defaultLocale) {
              const withBaseAndDefaultLocale =
                afterLocale === "/"
                  ? `${basePath}/${i18n.defaultLocale}`
                  : `${basePath}/${i18n.defaultLocale}${afterLocale}`;
              middlewareCandidates.add(withBaseAndDefaultLocale);
            }
          }

          for (const candidatePath of middlewareCandidates) {
            const candidateUrl = new URL(parsedUrl.toString());
            candidateUrl.pathname = candidatePath;
            if (await runResolveOnUrl(candidateUrl, "", null, baseRoutes)) {
              return true;
            }
            if (
              basePath &&
              pathHasPrefix(candidatePath, basePath, caseSensitive) &&
              (await runResolveOnUrl(candidateUrl, basePath, i18n, baseRoutes))
            ) {
              return true;
            }
          }
        }

        return false;
      } catch {
        return true;
      }
    };
  } catch {
    return () => Promise.resolve(true);
  }
}

/**
 * Determines whether Next.js could invoke `proxy.ts` / `middleware.ts` or apply a conditional
 * (`has`/`missing`) `next.config` header, redirect, or rewrite for the given request.
 *
 * Delegates route matching, `i18n`, `basePath`, and rewrite chaining to `@next/routing`'s
 * `resolveRoutes` (Next.js's own routing engine).
 *
 * Fails closed (`true`) on:
 * - broken or invalid manifest
 * - missing or non-origin-form `req.url` (`http://...`, `//...`, `\...`)
 * - invalid percent-encoding or encoded `//` / `\`
 * - `undefined` `middlewareMatchers` (match-all in `@next/routing`)
 * - any request matching a conditional `has`/`missing` header, redirect, or rewrite
 *   (regardless of whether the condition holds at request time)
 * - any exception thrown during route resolution
 */
export async function isGuarded(
  req: GuardRequestLike | null | undefined,
  manifest: NextRoutingManifest,
): Promise<boolean> {
  return createGuardEvaluator(manifest)(req);
}
