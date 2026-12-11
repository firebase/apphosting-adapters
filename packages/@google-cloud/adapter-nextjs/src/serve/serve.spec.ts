import type * as httpTypes from "http";
import type { NextRoutingManifest, NextRoutingRouteHas } from "../contracts";

// Use CJS require() at top-level so Node 22's built-in stripTypeScriptModuleTypes
// + loadCJSModule works seamlessly with both plain `npm test` (ts-mocha) and
// `NODE_OPTIONS=--no-experimental-strip-types`.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const assert = require("assert") as typeof import("assert");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const childProcess = require("child_process") as typeof import("child_process");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fs = require("fs") as typeof import("fs");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const http = require("http") as typeof import("http");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const net = require("net") as typeof import("net");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const os = require("os") as typeof import("os");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const path = require("path") as typeof import("path");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cjsRequire = (require("module") as typeof import("module")).createRequire(__filename);
const serveIndex = cjsRequire("./index") as typeof import("./index");

const { spawn, spawnSync } = childProcess;
const {
  CDN_CACHE_CONTROL_HEADERS,
  checkVulnerableNextVersion,
  countConditionalConfigRoutes,
  createGuardedRequestListener,
  createGuardEvaluator,
  isConditionalRoute,
  isGuarded,
  isValidManifestShape,
  NO_STORE_CACHE_CONTROL,
  parseKeepAliveTimeout,
  parsePort,
  rewriteCacheControl,
  rewriteHeadersArray,
  rewriteHeadersObject,
  validateRoutingManifest,
} = serveIndex;

function createBaseManifest(overrides: Partial<NextRoutingManifest> = {}): NextRoutingManifest {
  const base: NextRoutingManifest = {
    version: 1,
    nextVersion: "16.4.3",
    adapterVersion: "0.1.0",
    buildId: "test-build-id",
    outputMode: "standalone",
    projectDir: ".",
    distDir: ".next",
    serverDir: ".next/standalone",
    basePath: "",
    i18n: null,
    routing: {
      caseSensitive: false,
      beforeMiddleware: [
        {
          sourceRegex: "^(?:/((?!\\.well-known(?:/.*)?)(?:[^/]+/)*[^/]+\\.rsc))/?$",
          destination: "/$1",
          has: [{ type: "header", key: "rsc", value: "1" }],
        },
        {
          sourceRegex: "^/((?!\\.well-known(?:/.*)?)(?:[^/]+/)*[^/\\.]+)\\.rsc/?$",
          destination: "/$1",
          has: [{ type: "header", key: "rsc", value: "1" }],
        },
        {
          sourceRegex: "^/((?:[^/]+/)*[^/\\.]+)\\.prefetch\\.rsc/?$",
          destination: "/$1",
          has: [{ type: "header", key: "rsc", value: "1" }],
        },
      ],
      middlewareMatchers: [
        {
          source: "/dashboard/:path*",
          sourceRegex:
            "^(?:/(_next/data/[^/]{1,}))?/dashboard(?:/((?:[^/#?]+?)(?:/(?:[^/#?]+?))*))?(\\.json|\\.rsc|\\.segments/.+\\.segment\\.rsc)?[/#?]?$",
        },
        {
          source: "/x",
          sourceRegex: "^/x$",
        },
      ],
      beforeFiles: [
        {
          sourceRegex: "^/old-before$",
          destination: "/dashboard",
        },
      ],
      afterFiles: [
        {
          sourceRegex: "^/old$",
          destination: "/dashboard",
        },
      ],
      dynamicRoutes: [],
      onMatch: [],
      fallback: [],
      shouldNormalizeNextData: true,
    },
    pathnames: ["/", "/about", "/blog/[slug]", "/dashboard", "/x"],
    middleware: {
      runtime: "nodejs",
      matchers: [
        {
          source: "/dashboard/:path*",
          sourceRegex:
            "^(?:/(_next/data/[^/]{1,}))?/dashboard(?:/((?:[^/#?]+?)(?:/(?:[^/#?]+?))*))?(\\.json|\\.rsc|\\.segments/.+\\.segment\\.rsc)?[/#?]?$",
        },
        {
          source: "/x",
          sourceRegex: "^/x$",
        },
      ],
    },
    routes: [],
    prerenders: [],
    edgeOutputs: [],
  };

  return {
    ...base,
    ...overrides,
    routing: {
      ...base.routing,
      ...(overrides.routing ?? {}),
    },
  };
}

function httpGet(
  port: number,
  reqPath: string,
  headers: Record<string, string> = {},
): Promise<{
  statusCode: number;
  statusMessage: string;
  headers: httpTypes.IncomingHttpHeaders;
  rawHeaders: string[];
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method: "GET",
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            statusMessage: res.statusMessage ?? "",
            headers: res.headers,
            rawHeaders: res.rawHeaders,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

describe("serve.js — (a) isGuarded URL corpus", () => {
  const manifest = createBaseManifest();

  it("guards direct matches and subpaths", async () => {
    assert.strictEqual(await isGuarded({ url: "/dashboard" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/dashboard/settings/profile" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/x" }, manifest), true);
  });

  it("leaves unguarded routes unguarded", async () => {
    assert.strictEqual(await isGuarded({ url: "/" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/about" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/blog/post-1" }, manifest), false);
  });

  it("handles case-insensitive matching by default and respects caseSensitive: true", async () => {
    assert.strictEqual(await isGuarded({ url: "/Dashboard" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/DASHBOARD/Settings" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/X" }, manifest), true);

    const caseSensitiveManifest = createBaseManifest({
      routing: {
        ...manifest.routing,
        caseSensitive: true,
      },
    });
    assert.strictEqual(await isGuarded({ url: "/dashboard" }, caseSensitiveManifest), true);
    assert.strictEqual(await isGuarded({ url: "/Dashboard" }, caseSensitiveManifest), false);
  });

  it("handles percent-encoded paths and fails closed on invalid or dangerous encodings", async () => {
    // %62 = 'b', %64 = 'd', %73 = 's'
    assert.strictEqual(await isGuarded({ url: "/dash%62oard" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/%64ashboard/secret" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/dashboard/%73ettings" }, manifest), true);
    // Unguarded percent-encoded path (%6f = 'o')
    assert.strictEqual(await isGuarded({ url: "/ab%6fut" }, manifest), false);

    // Encoded double-slash, backslash, null byte, and malformed % sequences -> guarded (fail closed)
    assert.strictEqual(await isGuarded({ url: "/%2fdashboard" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/%5cdashboard" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/about%00" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/%E0%A4%A" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/%ZZ" }, manifest), true);
  });

  it("guards /_next/data/<buildId>/...json data URLs for both Next-compiled and simple matchers", async () => {
    // Next-compiled matcher on /dashboard and simple matcher ^/x$ on /x
    assert.strictEqual(
      await isGuarded({ url: "/_next/data/test-build-id/dashboard.json" }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/_next/data/test-build-id/dashboard/settings.json" }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/_next/data/test-build-id/x.json" }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/_next/data/test-build-id/about.json" }, manifest),
      false,
    );
  });

  it("guards RSC requests with ?_rsc query and RSC: 1 header", async () => {
    assert.strictEqual(
      await isGuarded({ url: "/dashboard?_rsc=1x2y", headers: { rsc: "1" } }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/dashboard.rsc?_rsc=1x2y", headers: { rsc: "1" } }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/dashboard.prefetch.rsc", headers: { rsc: "1" } }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/about?_rsc=1x2y", headers: { rsc: "1" } }, manifest),
      false,
    );
  });

  it("handles basePath + i18n locales for both Next-compiled and unprefixed matchers", async () => {
    // 1. Unprefixed matcher (as in Tab 2 Appendix B table)
    const i18nUnprefixedManifest = createBaseManifest({
      basePath: "/docs",
      i18n: {
        locales: ["en", "fr"],
        defaultLocale: "en",
      },
      routing: {
        ...manifest.routing,
        middlewareMatchers: [
          {
            source: "/dashboard/:path*",
            sourceRegex: "^/dashboard(?:/.*)?$",
          },
        ],
      },
    });

    assert.strictEqual(
      await isGuarded({ url: "/docs/fr/dashboard" }, i18nUnprefixedManifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/docs/en/dashboard/sub" }, i18nUnprefixedManifest),
      true,
    );
    assert.strictEqual(await isGuarded({ url: "/docs/dashboard" }, i18nUnprefixedManifest), true);
    assert.strictEqual(
      await isGuarded({ url: "/docs/FR/Dashboard" }, i18nUnprefixedManifest),
      true,
    );
    assert.strictEqual(
      await isGuarded(
        { url: "/docs/_next/data/test-build-id/dashboard.json" },
        i18nUnprefixedManifest,
      ),
      true,
    );
    assert.strictEqual(
      await isGuarded(
        { url: "/docs/_next/data/test-build-id/fr/dashboard.json" },
        i18nUnprefixedManifest,
      ),
      true,
    );
    assert.strictEqual(await isGuarded({ url: "/docs/fr/blog" }, i18nUnprefixedManifest), false);
    // Request outside basePath is not matched by middleware
    assert.strictEqual(await isGuarded({ url: "/dashboard" }, i18nUnprefixedManifest), false);

    // 2. Next-compiled matcher (with basePath and locale group baked into sourceRegex)
    const i18nNextCompiledManifest = createBaseManifest({
      basePath: "/docs",
      i18n: {
        locales: ["en", "fr"],
        defaultLocale: "en",
      },
      routing: {
        ...manifest.routing,
        middlewareMatchers: [
          {
            source: "/dashboard/:path*",
            sourceRegex:
              "^/docs(?:/(_next/data/[^/]{1,}))?(?:/((?!_next/)[^/.]{1,}))/dashboard(?:/((?:[^/]{1,}(?:/[^/]{1,})*)?))?(?:\\.json)?/?$",
          },
        ],
      },
    });

    assert.strictEqual(
      await isGuarded({ url: "/docs/fr/dashboard" }, i18nNextCompiledManifest),
      true,
    );
    assert.strictEqual(await isGuarded({ url: "/docs/dashboard" }, i18nNextCompiledManifest), true);
    assert.strictEqual(
      await isGuarded(
        { url: "/docs/_next/data/test-build-id/dashboard.json" },
        i18nNextCompiledManifest,
      ),
      true,
    );
    assert.strictEqual(await isGuarded({ url: "/docs/fr/blog" }, i18nNextCompiledManifest), false);
  });

  it("handles trailing slashes on guarded and unguarded routes", async () => {
    assert.strictEqual(await isGuarded({ url: "/dashboard/" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/x/" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/about/" }, manifest), false);
  });

  it("does not guard unguarded URLs rewritten to guarded destinations in next.config", async () => {
    assert.strictEqual(await isGuarded({ url: "/old" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/old-before" }, manifest), false);
  });

  it("fails closed on non-origin-form targets (//x, \\x, absolute-form, empty)", async () => {
    assert.strictEqual(await isGuarded({ url: "//x" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "//dashboard" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "\\x" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/\\x" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/about\\x" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "http://localhost:3000/about" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "https://example.com/dashboard" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "" }, manifest), true);
    assert.strictEqual(await isGuarded({}, manifest), true);
    assert.strictEqual(await isGuarded(null, manifest), true);
  });

  it("treats undefined middlewareMatchers as match-all and [] as match-none", async () => {
    const undefinedMatchersManifest = createBaseManifest({
      routing: {
        ...manifest.routing,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        middlewareMatchers: undefined as any,
      },
    });
    assert.strictEqual(await isGuarded({ url: "/about" }, undefinedMatchersManifest), true);
    assert.strictEqual(await isGuarded({ url: "/anything" }, undefinedMatchersManifest), true);

    const emptyMatchersManifest = createBaseManifest({
      routing: {
        ...manifest.routing,
        middlewareMatchers: [],
      },
    });
    assert.strictEqual(await isGuarded({ url: "/dashboard" }, emptyMatchersManifest), false);
    assert.strictEqual(await isGuarded({ url: "/about" }, emptyMatchersManifest), false);
  });

  it("fails closed on broken or malformed manifests", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.strictEqual(await isGuarded({ url: "/about" }, null as any), true);
    assert.strictEqual(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await isGuarded({ url: "/about" }, undefined as any),
      true,
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.strictEqual(await isGuarded({ url: "/about" }, {} as any), true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.strictEqual(countConditionalConfigRoutes(null as any), 0);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    assert.strictEqual(countConditionalConfigRoutes({} as any), 0);
    assert.strictEqual(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      countConditionalConfigRoutes({ routing: {} } as any),
      0,
    );

    const badRegexManifest = createBaseManifest({
      routing: {
        ...manifest.routing,
        middlewareMatchers: [{ sourceRegex: "[unclosed-group" }],
      },
    });
    assert.strictEqual(isValidManifestShape(badRegexManifest), false);
    assert.strictEqual(await isGuarded({ url: "/about" }, badRegexManifest), true);

    for (const phase of ["beforeMiddleware", "beforeFiles", "afterFiles", "fallback"] as const) {
      const badPhaseRegexManifest = createBaseManifest({
        routing: {
          ...manifest.routing,
          middlewareMatchers: [],
          [phase]: [{ sourceRegex: "[unclosed-group", has: [{ type: "cookie", key: "tier" }] }],
        },
      });
      assert.strictEqual(isValidManifestShape(badPhaseRegexManifest), false);
      assert.strictEqual(await isGuarded({ url: "/about" }, badPhaseRegexManifest), true);

      const badHasShapeManifest = createBaseManifest({
        routing: {
          ...manifest.routing,
          middlewareMatchers: [],
          [phase]: [
            {
              sourceRegex: "^/pricing$",
              has: "cookie" as unknown as NextRoutingRouteHas[],
            },
          ],
        },
      });
      assert.strictEqual(isValidManifestShape(badHasShapeManifest), false);
      assert.strictEqual(await isGuarded({ url: "/about" }, badHasShapeManifest), true);
    }
  });
});

describe("serve.js — (a2) Conditional next.config rewrites, headers, and redirects (has/missing)", () => {
  function createNoMiddlewareManifest(
    routingOverrides: Partial<NextRoutingManifest["routing"]> = {},
    topOverrides: Partial<NextRoutingManifest> = {},
  ): NextRoutingManifest {
    return createBaseManifest({
      ...topOverrides,
      middleware: null,
      routing: {
        caseSensitive: false,
        beforeMiddleware: [],
        middlewareMatchers: [],
        beforeFiles: [],
        afterFiles: [],
        dynamicRoutes: [],
        onMatch: [],
        fallback: [],
        shouldNormalizeNextData: false,
        ...routingOverrides,
      },
    });
  }

  it("guards conditional beforeFiles, afterFiles, and fallback rewrites with has/missing whether or not conditions hold", async () => {
    const manifest = createNoMiddlewareManifest({
      beforeFiles: [
        {
          source: "/pricing",
          sourceRegex: "^\\/pricing(?:\\/)?$",
          destination: "/pricing-enterprise",
          has: [{ type: "header", key: "x-tier", value: "enterprise" }],
        },
        {
          source: "/offer",
          sourceRegex: "^\\/offer(?:\\/)?$",
          destination: "/banner-default",
          missing: [{ type: "cookie", key: "tier", value: "vip" }],
        },
      ],
      // Top-level next.config rewrites() array is also emitted into afterFiles by Next.js.
      afterFiles: [
        {
          source: "/docs/:slug*",
          sourceRegex: "^\\/docs(?:\\/((?:[^\\/]+?)(?:\\/(?:[^\\/]+?))*))?(?:\\/)?$",
          destination: "/docs-v2/$1",
          has: [{ type: "query", key: "v", value: "2" }],
        },
        {
          source: "/beta-missing",
          sourceRegex: "^\\/beta-missing(?:\\/)?$",
          destination: "/stable",
          missing: [{ type: "header", key: "x-beta" }],
        },
      ],
      fallback: [
        {
          source: "/legacy/:path*",
          sourceRegex: "^\\/legacy(?:\\/((?:[^\\/]+?)(?:\\/(?:[^\\/]+?))*))?(?:\\/)?$",
          destination: "https://old.example.com/$1",
          has: [{ type: "host", value: "beta.example.com" }],
        },
        {
          source: "/fallback-missing",
          sourceRegex: "^\\/fallback-missing(?:\\/)?$",
          destination: "/fallback-target",
          missing: [{ type: "cookie", key: "optout" }],
        },
      ],
    });

    assert.strictEqual(countConditionalConfigRoutes(manifest), 6);

    // beforeFiles + has (header): guarded BOTH when header matches and when absent
    assert.strictEqual(
      await isGuarded({ url: "/pricing", headers: { "x-tier": "enterprise" } }, manifest),
      true,
    );
    assert.strictEqual(await isGuarded({ url: "/pricing" }, manifest), true);

    // beforeFiles + missing (cookie): guarded BOTH when cookie is missing and when present
    assert.strictEqual(await isGuarded({ url: "/offer" }, manifest), true);
    assert.strictEqual(
      await isGuarded({ url: "/offer", headers: { cookie: "tier=vip" } }, manifest),
      true,
    );

    // afterFiles + has (query): guarded BOTH with and without ?v=2
    assert.strictEqual(await isGuarded({ url: "/docs/getting-started?v=2" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/docs/getting-started" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/docs" }, manifest), true);

    // afterFiles + missing (header): guarded BOTH with and without x-beta
    assert.strictEqual(await isGuarded({ url: "/beta-missing" }, manifest), true);
    assert.strictEqual(
      await isGuarded({ url: "/beta-missing", headers: { "x-beta": "1" } }, manifest),
      true,
    );

    // fallback + has (host): guarded BOTH on matching host and on non-matching host
    assert.strictEqual(
      await isGuarded({ url: "/legacy/page", headers: { host: "beta.example.com" } }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/legacy/page", headers: { host: "www.example.com" } }, manifest),
      true,
    );

    // fallback + missing (cookie): guarded BOTH when cookie is absent and when present
    assert.strictEqual(await isGuarded({ url: "/fallback-missing" }, manifest), true);
    assert.strictEqual(
      await isGuarded({ url: "/fallback-missing", headers: { cookie: "optout=1" } }, manifest),
      true,
    );

    // Non-matching URLs (including direct requests to destination pages) stay unguarded
    assert.strictEqual(await isGuarded({ url: "/" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/about" }, manifest), false);
    assert.strictEqual(
      await isGuarded(
        { url: "/about", headers: { "x-cloudrun-conditional-route-guard": "1" } },
        manifest,
      ),
      false,
    );
    assert.strictEqual(await isGuarded({ url: "/pricing-enterprise" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/banner-default" }, manifest), false);
  });

  it("guards conditional headers and redirects in beforeMiddleware with has/missing whether or not conditions hold", async () => {
    const manifest = createNoMiddlewareManifest({
      beforeMiddleware: [
        // Conditional header with has
        {
          source: "/header-has",
          sourceRegex: "^\\/header-has(?:\\/)?$",
          headers: { "x-variant": "vip" },
          has: [{ type: "cookie", key: "tier", value: "vip" }],
        },
        // Conditional header with missing
        {
          source: "/header-missing",
          sourceRegex: "^\\/header-missing(?:\\/)?$",
          headers: { "x-anon": "1" },
          missing: [{ type: "header", key: "authorization" }],
        },
        // Conditional redirect with has
        {
          source: "/promo",
          sourceRegex: "^\\/promo(?:\\/)?$",
          headers: { Location: "/promo-vip" },
          status: 307,
          has: [{ type: "cookie", key: "vip", value: "1" }],
        },
        // Conditional redirect with missing
        {
          source: "/onboarding",
          sourceRegex: "^\\/onboarding(?:\\/)?$",
          headers: { Location: "/welcome" },
          status: 307,
          missing: [{ type: "cookie", key: "onboarded" }],
        },
      ],
    });

    assert.strictEqual(countConditionalConfigRoutes(manifest), 4);

    // Conditional headers: guarded regardless of condition
    assert.strictEqual(
      await isGuarded({ url: "/header-has", headers: { cookie: "tier=vip" } }, manifest),
      true,
    );
    assert.strictEqual(await isGuarded({ url: "/header-has" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/header-missing" }, manifest), true);
    assert.strictEqual(
      await isGuarded(
        { url: "/header-missing", headers: { authorization: "Bearer tok" } },
        manifest,
      ),
      true,
    );

    // Conditional redirects: guarded regardless of condition
    assert.strictEqual(
      await isGuarded({ url: "/promo", headers: { cookie: "vip=1" } }, manifest),
      true,
    );
    assert.strictEqual(await isGuarded({ url: "/promo" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/onboarding" }, manifest), true);
    assert.strictEqual(
      await isGuarded({ url: "/onboarding", headers: { cookie: "onboarded=1" } }, manifest),
      true,
    );

    // Non-matching URL stays unguarded
    assert.strictEqual(await isGuarded({ url: "/about" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/promo-vip" }, manifest), false);
  });

  it("does not guard unconditional rewrites/headers/redirects, empty has/missing, priority internal rules, or onMatch rules", async () => {
    const manifest = createNoMiddlewareManifest({
      beforeMiddleware: [
        // Unconditional header
        {
          source: "/static-header",
          sourceRegex: "^\\/static-header(?:\\/)?$",
          headers: { "x-static": "1" },
        },
        // Unconditional redirect
        {
          source: "/old-redirect",
          sourceRegex: "^\\/old-redirect(?:\\/)?$",
          headers: { Location: "/new-redirect" },
          status: 308,
        },
        // Empty has/missing arrays
        {
          source: "/empty-conds",
          sourceRegex: "^\\/empty-conds(?:\\/)?$",
          headers: { "x-empty": "1" },
          has: [],
          missing: [],
        },
        // Next.js internal trailingSlash: true file-extension redirect (marked priority: true)
        {
          source: "/:file((?!\\.well-known(?:/.*)?)(?:[^/]+/)*[^/]+\\.\\w+)/",
          sourceRegex: "^(?:\\/((?!\\.well-known(?:\\/.*)?)(?:[^/]+\\/)*[^/]+\\.\\w+))\\/$",
          headers: { Location: "/$1" },
          status: 308,
          missing: [{ type: "header", key: "x-nextjs-data" }],
          priority: true,
        },
      ],
      beforeFiles: [
        {
          source: "/uncond-before",
          sourceRegex: "^\\/uncond-before(?:\\/)?$",
          destination: "/about",
        },
      ],
      afterFiles: [
        {
          source: "/uncond-after",
          sourceRegex: "^\\/uncond-after(?:\\/)?$",
          destination: "/about",
          has: [],
        },
      ],
      fallback: [
        {
          source: "/uncond-fallback",
          sourceRegex: "^\\/uncond-fallback(?:\\/)?$",
          destination: "/about",
          missing: [],
        },
      ],
      // Next.js internal deploymentId onMatch header carries has: rsc=1 on /:path* and must not guard every route
      onMatch: [
        {
          source: "/:path*",
          sourceRegex: "^(?:\\/((?:[^\\/]+?)(?:\\/(?:[^\\/]+?))*))?(?:\\/)?$",
          headers: { "x-nextjs-nav-deployment-id": "dpl_123" },
          has: [{ type: "header", key: "rsc", value: "1" }],
        },
      ],
    });

    assert.strictEqual(countConditionalConfigRoutes(manifest), 0);
    assert.strictEqual(isConditionalRoute(manifest.routing.beforeMiddleware[3]), false);

    assert.strictEqual(await isGuarded({ url: "/" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/about" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/static-header" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/old-redirect" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/empty-conds" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/sitemap.xml/" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/uncond-before" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/uncond-after" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/uncond-fallback" }, manifest), false);
  });

  it("handles basePath, basePath: false, i18n (explicit, implicit defaultLocale, domains, trailingSlash), case sensitivity, percent-encoding, and /_next/data", async () => {
    const manifest = createNoMiddlewareManifest(
      {
        beforeMiddleware: [
          // Normal conditional header with basePath + i18n baked in (as Next.js compiles it)
          {
            source: "/docs/:nextInternalLocale(en|fr)/pricing",
            sourceRegex: "^\\/docs(?:\\/(en|fr))\\/pricing(?:\\/)?$",
            headers: { "x-pricing-variant": "enterprise" },
            has: [{ type: "header", key: "x-tier", value: "enterprise" }],
          },
          // Conditional redirect with basePath: false & locale: false (matches outside basePath!)
          {
            source: "/legacy",
            sourceRegex: "^\\/legacy(?:\\/)?$",
            headers: { Location: "/docs/new" },
            status: 307,
            has: [{ type: "cookie", key: "beta" }],
          },
          // Domain-specific defaultLocale redirect for fr.example.com
          {
            source: "/docs/fr/fr-only",
            sourceRegex: "^\\/docs\\/fr\\/fr-only(?:\\/)?$",
            headers: { Location: "/docs/fr/special" },
            status: 307,
            has: [{ type: "cookie", key: "vip" }],
          },
          // trailingSlash: true root conditional rule (requires slash after locale)
          {
            source: "/docs/:nextInternalLocale(en|fr)/",
            sourceRegex: "^\\/docs(?:\\/(en|fr))\\/(?:\\/)?$",
            headers: { "x-home-variant": "1" },
            has: [{ type: "cookie", key: "home_ab" }],
          },
        ],
        beforeFiles: [
          {
            source: "/docs/:nextInternalLocale(en|fr)/offer",
            sourceRegex: "^\\/docs(?:\\/(en|fr))\\/offer(?:\\/)?$",
            destination: "/docs/$1/vip",
            has: [{ type: "cookie", key: "tier", value: "vip" }],
          },
        ],
      },
      {
        basePath: "/docs",
        i18n: {
          locales: ["en", "fr"],
          defaultLocale: "en",
          domains: [{ domain: "fr.example.com", defaultLocale: "fr" }],
        },
      },
    );

    // Explicit locale under basePath
    assert.strictEqual(await isGuarded({ url: "/docs/fr/pricing" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/docs/en/offer" }, manifest), true);
    // Implicit defaultLocale ("en") under basePath
    assert.strictEqual(await isGuarded({ url: "/docs/pricing" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/docs/offer/" }, manifest), true);
    // Case-insensitive + percent-encoded
    assert.strictEqual(await isGuarded({ url: "/docs/PRICING" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/docs/pric%69ng" }, manifest), true);
    // Pages Router /_next/data under basePath (with and without explicit locale)
    assert.strictEqual(
      await isGuarded({ url: "/docs/_next/data/test-build-id/pricing.json" }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/docs/_next/data/test-build-id/fr/offer.json" }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/docs/_next/data/test-build-id/about.json" }, manifest),
      false,
    );
    // basePath: false conditional redirect outside basePath IS guarded; /docs/legacy is not
    assert.strictEqual(await isGuarded({ url: "/legacy" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/docs/legacy" }, manifest), false);
    // Domain defaultLocale matching
    assert.strictEqual(
      await isGuarded({ url: "/docs/fr-only", headers: { host: "fr.example.com" } }, manifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/docs/fr-only", headers: { host: "en.example.com" } }, manifest),
      false,
    );
    // Root with trailingSlash: true + i18n (both /docs and /docs/ and /docs/_next/data/.../en.json)
    assert.strictEqual(await isGuarded({ url: "/docs" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/docs/" }, manifest), true);
    assert.strictEqual(
      await isGuarded({ url: "/docs/_next/data/test-build-id/en.json" }, manifest),
      true,
    );
    // Non-matching paths stay unguarded
    assert.strictEqual(await isGuarded({ url: "/docs/about" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/docs/fr/about" }, manifest), false);
    assert.strictEqual(await isGuarded({ url: "/pricing" }, manifest), false);

    // Respects caseSensitive: true
    const caseSensitiveManifest = createNoMiddlewareManifest({
      caseSensitive: true,
      beforeFiles: [
        {
          source: "/pricing",
          sourceRegex: "^\\/pricing(?:\\/)?$",
          destination: "/pricing-vip",
          has: [{ type: "cookie", key: "vip" }],
        },
      ],
    });
    assert.strictEqual(await isGuarded({ url: "/pricing" }, caseSensitiveManifest), true);
    assert.strictEqual(await isGuarded({ url: "/Pricing" }, caseSensitiveManifest), false);
  });

  it("guards a path rewritten unconditionally onto a downstream conditional rewrite", async () => {
    const manifest = createNoMiddlewareManifest({
      beforeFiles: [
        {
          source: "/shop/:item",
          sourceRegex: "^\\/shop\\/([^\\/]+?)(?:\\/)?$",
          destination: "/catalog/$1",
        },
        {
          source: "/external-doc",
          sourceRegex: "^\\/external-doc(?:\\/)?$",
          destination: "https://docs.example.com/external-doc",
        },
      ],
      afterFiles: [
        {
          source: "/catalog/:item",
          sourceRegex: "^\\/catalog\\/([^\\/]+?)(?:\\/)?$",
          destination: "/catalog-vip/$1",
          has: [{ type: "cookie", key: "tier", value: "vip" }],
        },
      ],
      fallback: [
        {
          source: "/:path*",
          sourceRegex: "^\\/external-doc$",
          destination: "/fallback-conditional",
          has: [{ type: "cookie", key: "fb" }],
        },
      ],
    });

    // /shop/shoes unconditionally rewrites to /catalog/shoes which hits conditional afterFiles
    assert.strictEqual(await isGuarded({ url: "/shop/shoes" }, manifest), true);
    assert.strictEqual(await isGuarded({ url: "/catalog/shoes" }, manifest), true);
    // Unconditional external rewrite in beforeFiles terminates before conditional fallback
    assert.strictEqual(await isGuarded({ url: "/external-doc" }, manifest), false);
    // Unrelated path stays unguarded
    assert.strictEqual(await isGuarded({ url: "/about" }, manifest), false);
  });

  it("guards /_next/data URLs when trailingSlash: true internal 308 redirect precedes conditional beforeFiles/afterFiles rules", async () => {
    const trailingSlashManifest = createNoMiddlewareManifest({
      beforeMiddleware: [
        // Next.js internal trailingSlash: true 308 redirect on non-trailing paths
        {
          source: "/:path((?!.+\\.[^/]+$).*[^/])",
          sourceRegex: "^(?:/((?!.+\\.[^/]+$).*[^/]))$",
          headers: { Location: "/$1/" },
          status: 308,
          priority: true,
        },
      ],
      beforeFiles: [
        {
          source: "/pricing/",
          sourceRegex: "^\\/pricing\\/$",
          destination: "/pricing-enterprise/",
          has: [{ type: "header", key: "x-tier", value: "enterprise" }],
        },
      ],
      afterFiles: [
        {
          source: "/offer/",
          sourceRegex: "^\\/offer\\/$",
          destination: "/offer-vip/",
          missing: [{ type: "cookie", key: "optout" }],
        },
      ],
    });

    assert.strictEqual(
      await isGuarded({ url: "/_next/data/test-build-id/pricing.json" }, trailingSlashManifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/_next/data/test-build-id/offer.json" }, trailingSlashManifest),
      true,
    );
    assert.strictEqual(
      await isGuarded({ url: "/_next/data/test-build-id/about.json" }, trailingSlashManifest),
      false,
    );

    const basePathTrailingSlashManifest = createNoMiddlewareManifest(
      {
        beforeMiddleware: [
          {
            source: "/docs/:path((?!.+\\.[^/]+$).*[^/])",
            sourceRegex: "^\\/docs(?:/((?!.+\\.[^/]+$).*[^/]))?$",
            headers: { Location: "/docs/$1/" },
            status: 308,
            priority: true,
          },
        ],
        beforeFiles: [
          {
            source: "/docs/",
            sourceRegex: "^\\/docs\\/$",
            destination: "/docs/vip/",
            has: [{ type: "cookie", key: "vip" }],
          },
        ],
      },
      { basePath: "/docs" },
    );

    assert.strictEqual(
      await isGuarded(
        { url: "/docs/_next/data/test-build-id/index.json" },
        basePathTrailingSlashManifest,
      ),
      true,
    );
    assert.strictEqual(
      await isGuarded(
        { url: "/docs/_next/data/test-build-id/about.json" },
        basePathTrailingSlashManifest,
      ),
      false,
    );
  });

  it("validates manifest and route regexes once in createGuardEvaluator rather than per request", async () => {
    let sourceRegexReads = 0;
    const staticRedirect = {
      source: "/old",
      destination: "/new",
      status: 308,
      get sourceRegex(): string {
        sourceRegexReads++;
        return "^\\/old$";
      },
    };
    const staticManifest = createNoMiddlewareManifest({
      beforeMiddleware: [staticRedirect],
    });

    const evaluate = createGuardEvaluator(staticManifest);
    const readsAfterSetup = sourceRegexReads;
    assert.ok(readsAfterSetup > 0, "Expected setup to validate sourceRegex at least once");

    assert.strictEqual(await evaluate({ url: "/" }), false);
    assert.strictEqual(await evaluate({ url: "/about" }), false);
    assert.strictEqual(await evaluate({ url: "/old" }), false);
    assert.strictEqual(
      sourceRegexReads,
      readsAfterSetup,
      "Expected static-only evaluator not to re-validate route regexes on incoming requests",
    );

    // Malformed request targets still fail closed on the cached evaluator.
    assert.strictEqual(await evaluate({ url: "//evil" }), true);
    assert.strictEqual(await evaluate({ url: "/%ZZ" }), true);

    // Invalid manifest fails closed without throwing during setup or evaluation.
    const brokenEvaluate = createGuardEvaluator({} as unknown as NextRoutingManifest);
    assert.strictEqual(await brokenEvaluate({ url: "/about" }), true);
  });

  it("clamps Cache-Control over real HTTP for config-conditional-routes paths in both matching and non-matching variants while keeping unguarded static routes cacheable", async () => {
    const manifest = createNoMiddlewareManifest({
      beforeMiddleware: [
        {
          source: "/pricing",
          sourceRegex: "^\\/pricing(?:\\/)?$",
          headers: { "x-pricing-variant": "enterprise" },
          has: [{ type: "header", key: "x-tier", value: "enterprise" }],
        },
        {
          source: "/offer",
          sourceRegex: "^\\/offer(?:\\/)?$",
          headers: { "x-offer-variant": "vip" },
          has: [{ type: "cookie", key: "tier", value: "vip" }],
        },
      ],
      beforeFiles: [
        {
          source: "/pricing",
          sourceRegex: "^\\/pricing(?:\\/)?$",
          destination: "/pricing-enterprise",
          has: [{ type: "header", key: "x-tier", value: "enterprise" }],
        },
        {
          source: "/offer",
          sourceRegex: "^\\/offer(?:\\/)?$",
          destination: "/banner-vip",
          has: [{ type: "cookie", key: "tier", value: "vip" }],
        },
        {
          source: "/offer",
          sourceRegex: "^\\/offer(?:\\/)?$",
          destination: "/banner-default",
          missing: [{ type: "cookie", key: "tier", value: "vip" }],
        },
      ],
    });

    const nextListener: httpTypes.RequestListener = (req, res) => {
      res.setHeader("Cache-Control", "s-maxage=31536000");
      if (req.url === "/") {
        res.end("Config Conditional Routes Home");
        return;
      }
      if (req.url === "/pricing") {
        if (req.headers["x-tier"] === "enterprise") {
          res.setHeader("x-pricing-variant", "enterprise");
          res.end("Enterprise Pricing Tier");
        } else {
          res.end("Standard Pricing Tier");
        }
        return;
      }
      if (req.url === "/offer") {
        if (String(req.headers.cookie ?? "").includes("tier=vip")) {
          res.setHeader("x-offer-variant", "vip");
          res.end("VIP Member Banner");
        } else {
          res.end("Default Public Banner");
        }
        return;
      }
      res.writeHead(404);
      res.end("not-found");
    };

    const server = http.createServer(createGuardedRequestListener(manifest, nextListener));
    const port = await getFreePort();
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

    try {
      // Unconditional home page stays cacheable with max-age=0 appended
      const homeRes = await httpGet(port, "/");
      assert.strictEqual(homeRes.statusCode, 200);
      assert.strictEqual(homeRes.headers["cache-control"], "s-maxage=31536000, max-age=0");

      // /pricing without x-tier header (default variant) MUST still be guarded
      const pricingDefault = await httpGet(port, "/pricing");
      assert.strictEqual(pricingDefault.statusCode, 200);
      assert.strictEqual(pricingDefault.headers["cache-control"], NO_STORE_CACHE_CONTROL);
      assert.strictEqual(pricingDefault.body, "Standard Pricing Tier");

      // /pricing with x-tier: enterprise header MUST be guarded
      const pricingEnt = await httpGet(port, "/pricing", { "x-tier": "enterprise" });
      assert.strictEqual(pricingEnt.statusCode, 200);
      assert.strictEqual(pricingEnt.headers["cache-control"], NO_STORE_CACHE_CONTROL);
      assert.strictEqual(pricingEnt.headers["x-pricing-variant"], "enterprise");
      assert.strictEqual(pricingEnt.body, "Enterprise Pricing Tier");

      // /offer without cookie MUST be guarded
      const offerDefault = await httpGet(port, "/offer");
      assert.strictEqual(offerDefault.statusCode, 200);
      assert.strictEqual(offerDefault.headers["cache-control"], NO_STORE_CACHE_CONTROL);

      // /offer with tier=vip cookie MUST be guarded
      const offerVip = await httpGet(port, "/offer", { cookie: "tier=vip" });
      assert.strictEqual(offerVip.statusCode, 200);
      assert.strictEqual(offerVip.headers["cache-control"], NO_STORE_CACHE_CONTROL);
      assert.strictEqual(offerVip.headers["x-offer-variant"], "vip");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("serve.js — (b) Header-rewrite table & CDN header stripping", () => {
  it("rewrites Cache-Control according to the header rules table", () => {
    // Guarded, no positive max-age (or max-age=0, or no-store) -> private, no-cache, no-store, max-age=0, must-revalidate
    assert.strictEqual(rewriteCacheControl(undefined, true), NO_STORE_CACHE_CONTROL);
    assert.strictEqual(rewriteCacheControl("", true), NO_STORE_CACHE_CONTROL);
    assert.strictEqual(rewriteCacheControl("s-maxage=31536000", true), NO_STORE_CACHE_CONTROL);
    assert.strictEqual(
      rewriteCacheControl("s-maxage=31536000, stale-while-revalidate", true),
      NO_STORE_CACHE_CONTROL,
    );
    assert.strictEqual(
      rewriteCacheControl("public, max-age=3600, no-store", true),
      NO_STORE_CACHE_CONTROL,
    );
    assert.strictEqual(
      rewriteCacheControl("public, max-age=0, s-maxage=3600", true),
      NO_STORE_CACHE_CONTROL,
    );

    // Guarded, with positive max-age -> drop public and s-maxage; add private; keep the rest
    assert.strictEqual(
      rewriteCacheControl("public, max-age=60, s-maxage=3600", true),
      "private, max-age=60",
    );
    assert.strictEqual(
      rewriteCacheControl("public, max-age=3600, s-maxage=86400", true),
      "private, max-age=3600",
    );
    assert.strictEqual(
      rewriteCacheControl("max-age=60, s-maxage=300, stale-while-revalidate=30", true),
      "private, max-age=60, stale-while-revalidate=30",
    );
    assert.strictEqual(
      rewriteCacheControl("private, max-age=120, must-revalidate", true),
      "private, max-age=120, must-revalidate",
    );

    // Unguarded, s-maxage without max-age -> append ", max-age=0"
    assert.strictEqual(
      rewriteCacheControl("s-maxage=31536000", false),
      "s-maxage=31536000, max-age=0",
    );
    assert.strictEqual(
      rewriteCacheControl("s-maxage=60, stale-while-revalidate=300", false),
      "s-maxage=60, stale-while-revalidate=300, max-age=0",
    );

    // Unguarded, everything else -> untouched
    assert.strictEqual(
      rewriteCacheControl("s-maxage=60, max-age=10", false),
      "s-maxage=60, max-age=10",
    );
    assert.strictEqual(
      rewriteCacheControl("public, max-age=31536000, immutable", false),
      "public, max-age=31536000, immutable",
    );
    assert.strictEqual(rewriteCacheControl(undefined, false), undefined);
  });

  it("rewrites object headers and strips all 4 CDN cache headers when guarded", () => {
    const obj: Record<string, unknown> = {
      "Cache-Control": "public, max-age=3600, s-maxage=86400",
      "CDN-Cache-Control": "public, max-age=86400",
      "Cloudflare-CDN-Cache-Control": "public, max-age=86400",
      "Vercel-CDN-Cache-Control": "public, max-age=86400",
      "Surrogate-Control": "max-age=86400",
      "X-Keep": "1",
    };
    rewriteHeadersObject(obj, true);
    assert.strictEqual(obj["Cache-Control"], "private, max-age=3600");
    assert.strictEqual(obj["CDN-Cache-Control"], undefined);
    assert.strictEqual(obj["Cloudflare-CDN-Cache-Control"], undefined);
    assert.strictEqual(obj["Vercel-CDN-Cache-Control"], undefined);
    assert.strictEqual(obj["Surrogate-Control"], undefined);
    assert.strictEqual(obj["X-Keep"], "1");
  });

  it("rewrites flat-array headers and strips CDN headers when guarded", () => {
    const arr: unknown[] = [
      "Location",
      "/login",
      "Cache-Control",
      "public, s-maxage=60",
      "CDN-Cache-Control",
      "max-age=3600",
      "Cloudflare-CDN-Cache-Control",
      "max-age=3600",
      "Vercel-CDN-Cache-Control",
      "max-age=3600",
      "Surrogate-Control",
      "max-age=3600",
      "X-Redirect-Reason",
      "auth",
    ];
    rewriteHeadersArray(arr, true);
    assert.deepStrictEqual(arr, [
      "Location",
      "/login",
      "Cache-Control",
      NO_STORE_CACHE_CONTROL,
      "X-Redirect-Reason",
      "auth",
    ]);
  });

  it("hooks res.writeHead across object form, flat-array form, and setHeader + implicit flush over real HTTP without mutating caller inputs", async () => {
    const manifest = createBaseManifest();
    let callerObjRef: Record<string, string> | undefined;
    let callerFlatArrRef: string[] | undefined;
    let callerTupleInnerPairRef: [string, string] | undefined;
    let callerTupleArrRef: [string, string][] | undefined;

    const nextListener: httpTypes.RequestListener = (req, res) => {
      if (req.url === "/dashboard/object") {
        const callerHeaders: Record<string, string> = {
          "Cache-Control": "public, max-age=300, s-maxage=600",
          "CDN-Cache-Control": "public, max-age=86400",
          "Cloudflare-CDN-Cache-Control": "public, max-age=86400",
          "Vercel-CDN-Cache-Control": "public, max-age=86400",
          "Surrogate-Control": "max-age=86400",
          "X-Mode": "object",
        };
        callerObjRef = callerHeaders;
        res.writeHead(200, "Custom Object OK", callerHeaders);
        res.end("guarded-object");
        return;
      }
      if (req.url === "/dashboard/array") {
        // Next.js api-utils redirect style: flat array passed to writeHead
        const callerFlatArr = [
          "Location",
          "/login",
          "Cache-Control",
          "s-maxage=31536000",
          "CDN-Cache-Control",
          "public, max-age=3600",
          "Surrogate-Control",
          "max-age=3600",
        ];
        callerFlatArrRef = callerFlatArr;
        res.writeHead(307, callerFlatArr);
        res.end();
        return;
      }
      if (req.url === "/dashboard/tuple-status-msg") {
        const ccPair: [string, string] = ["Cache-Control", "public, max-age=60, s-maxage=3600"];
        const callerTupleArr: [string, string][] = [
          ccPair,
          ["CDN-Cache-Control", "public, max-age=3600"],
          ["X-Tuple", "1"],
        ];
        callerTupleInnerPairRef = ccPair;
        callerTupleArrRef = callerTupleArr;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        res.writeHead(201, "Tuple Created", callerTupleArr as any);
        res.end("guarded-tuple");
        return;
      }
      if (req.url === "/dashboard/implicit") {
        res.setHeader("Cache-Control", "s-maxage=31536000, stale-while-revalidate");
        for (const cdnHeader of CDN_CACHE_CONTROL_HEADERS) {
          res.setHeader(cdnHeader, "public, max-age=86400");
        }
        // Implicit header flush via res.end() without calling res.writeHead() explicitly
        res.end("guarded-implicit");
        return;
      }
      if (req.url === "/about") {
        res.setHeader("Cache-Control", "s-maxage=31536000");
        res.setHeader("CDN-Cache-Control", "public, max-age=86400");
        res.end("unguarded-about");
        return;
      }
      res.writeHead(404);
      res.end("not-found");
    };

    const server = http.createServer(createGuardedRequestListener(manifest, nextListener));
    const port = await getFreePort();
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));

    try {
      // 1. Object form (+ statusMessage) on guarded route; caller object is untouched
      const resObj = await httpGet(port, "/dashboard/object");
      assert.strictEqual(resObj.statusCode, 200);
      assert.strictEqual(resObj.statusMessage, "Custom Object OK");
      assert.strictEqual(resObj.headers["cache-control"], "private, max-age=300");
      for (const h of CDN_CACHE_CONTROL_HEADERS) {
        assert.strictEqual(resObj.headers[h], undefined, `Expected ${h} to be stripped`);
      }
      assert.strictEqual(resObj.headers["x-mode"], "object");
      assert.deepStrictEqual(callerObjRef, {
        "Cache-Control": "public, max-age=300, s-maxage=600",
        "CDN-Cache-Control": "public, max-age=86400",
        "Cloudflare-CDN-Cache-Control": "public, max-age=86400",
        "Vercel-CDN-Cache-Control": "public, max-age=86400",
        "Surrogate-Control": "max-age=86400",
        "X-Mode": "object",
      });

      // 2. Flat-array form on guarded route; caller array is untouched
      const resArr = await httpGet(port, "/dashboard/array");
      assert.strictEqual(resArr.statusCode, 307);
      assert.strictEqual(resArr.headers["location"], "/login");
      assert.strictEqual(resArr.headers["cache-control"], NO_STORE_CACHE_CONTROL);
      for (const h of CDN_CACHE_CONTROL_HEADERS) {
        assert.strictEqual(resArr.headers[h], undefined, `Expected ${h} to be stripped`);
      }
      assert.deepStrictEqual(callerFlatArrRef, [
        "Location",
        "/login",
        "Cache-Control",
        "s-maxage=31536000",
        "CDN-Cache-Control",
        "public, max-age=3600",
        "Surrogate-Control",
        "max-age=3600",
      ]);

      // 3. Tuple-array form + statusMessage on guarded route; outer & inner arrays are untouched
      const resTuple = await httpGet(port, "/dashboard/tuple-status-msg");
      assert.strictEqual(resTuple.statusCode, 201);
      assert.strictEqual(resTuple.statusMessage, "Tuple Created");
      assert.strictEqual(resTuple.headers["cache-control"], "private, max-age=60");
      assert.strictEqual(resTuple.headers["cdn-cache-control"], undefined);
      assert.strictEqual(resTuple.headers["x-tuple"], "1");
      assert.deepStrictEqual(callerTupleInnerPairRef, [
        "Cache-Control",
        "public, max-age=60, s-maxage=3600",
      ]);
      assert.deepStrictEqual(callerTupleArrRef, [
        ["Cache-Control", "public, max-age=60, s-maxage=3600"],
        ["CDN-Cache-Control", "public, max-age=3600"],
        ["X-Tuple", "1"],
      ]);

      // 4. Implicit header flush after setHeader on guarded route
      const resImp = await httpGet(port, "/dashboard/implicit");
      assert.strictEqual(resImp.statusCode, 200);
      assert.strictEqual(resImp.headers["cache-control"], NO_STORE_CACHE_CONTROL);
      for (const h of CDN_CACHE_CONTROL_HEADERS) {
        assert.strictEqual(resImp.headers[h], undefined, `Expected ${h} to be stripped`);
      }

      // 5. Unguarded route with s-maxage without max-age -> appends max-age=0 and keeps CDN headers
      const resUnguarded = await httpGet(port, "/about");
      assert.strictEqual(resUnguarded.statusCode, 200);
      assert.strictEqual(resUnguarded.headers["cache-control"], "s-maxage=31536000, max-age=0");
      assert.strictEqual(resUnguarded.headers["cdn-cache-control"], "public, max-age=86400");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("serve.js — (c) Boot validation & real next@16.4.3 standalone + --project boot test", function (this: Mocha.Context) {
  this.timeout(30000);

  const pkgRoot = path.resolve(__dirname, "../..");
  const distServeJs = path.join(pkgRoot, "dist/serve.js");

  it("validates manifest schema, port, keepAliveTimeout, and vulnerable Next versions", () => {
    const manifest = createBaseManifest();
    assert.strictEqual(validateRoutingManifest(manifest, "/app"), manifest);
    assert.throws(() => validateRoutingManifest({ ...manifest, serverDir: "../escape" }, "/app"));
    assert.throws(() =>
      validateRoutingManifest({ ...manifest, outputMode: "export" as "standalone" }, "/app"),
    );
    assert.throws(
      () =>
        validateRoutingManifest(
          createBaseManifest({
            routing: {
              ...manifest.routing,
              middlewareMatchers: [{ sourceRegex: "[unclosed-group" }],
            },
          }),
          "/app",
        ),
      /Invalid next-routing\.json schema/,
    );

    assert.strictEqual(parsePort("8080"), 8080);
    assert.strictEqual(parsePort(""), 3000);
    assert.strictEqual(parsePort(undefined), 3000);
    assert.strictEqual(parsePort("abc"), 3000);
    assert.strictEqual(parsePort("0"), 3000);
    assert.strictEqual(parsePort("-1"), 3000);
    assert.strictEqual(parsePort("65536"), 3000);
    assert.strictEqual(parsePort("70000"), 3000);
    assert.strictEqual(parsePort("3000.5"), 3000);

    assert.strictEqual(parseKeepAliveTimeout(undefined), undefined);
    assert.strictEqual(parseKeepAliveTimeout("-5"), undefined);
    assert.strictEqual(parseKeepAliveTimeout("abc"), undefined);
    assert.strictEqual(parseKeepAliveTimeout("65000"), 65000);

    assert.ok(checkVulnerableNextVersion("16.3.5")?.includes("GHSA-vcvr-r3jv-pc5j"));
    assert.ok(checkVulnerableNextVersion("16.3.7")?.includes("CVE-2026-94483"));
    assert.strictEqual(checkVulnerableNextVersion("16.3.8"), null);
    assert.strictEqual(checkVulnerableNextVersion("16.4.3"), null);
  });

  it("exits with code 1 when manifest, required-server-files.json, static/, or createServer attachment is invalid", () => {
    assert.ok(
      fs.existsSync(distServeJs),
      `Expected bundled ${distServeJs} to exist (run npm run build first)`,
    );

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "serve-guard-neg-"));
    try {
      const cloudrunDir = path.join(tmpRoot, ".cloudrun");
      fs.mkdirSync(cloudrunDir, { recursive: true });
      fs.copyFileSync(distServeJs, path.join(cloudrunDir, "serve.js"));

      // 1. Missing next-routing.json -> exit 1
      const r1 = spawnSync(process.execPath, [path.join(cloudrunDir, "serve.js")], {
        encoding: "utf8",
      });
      assert.strictEqual(r1.status, 1);
      assert.ok(r1.stderr.includes("next-routing.json"));

      // Write valid next-routing.json
      const manifest = createBaseManifest();
      fs.writeFileSync(path.join(cloudrunDir, "next-routing.json"), JSON.stringify(manifest));
      const serverDir = path.join(tmpRoot, ".next/standalone");
      fs.mkdirSync(path.join(serverDir, ".next"), { recursive: true });
      fs.writeFileSync(
        path.join(serverDir, "package.json"),
        JSON.stringify({ name: "app", version: "1.0.0" }),
      );

      // 2. Missing required-server-files.json -> exit 1
      const r2 = spawnSync(process.execPath, [path.join(cloudrunDir, "serve.js")], {
        encoding: "utf8",
      });
      assert.strictEqual(r2.status, 1);
      assert.ok(r2.stderr.includes("required-server-files.json"));

      // Write required-server-files.json, but omit .next/static
      fs.writeFileSync(
        path.join(serverDir, ".next/required-server-files.json"),
        JSON.stringify({ config: { distDir: ".next" } }),
      );

      // 3. Missing .next/static -> exit 1
      const r3 = spawnSync(process.execPath, [path.join(cloudrunDir, "serve.js")], {
        encoding: "utf8",
      });
      assert.strictEqual(r3.status, 1);
      assert.ok(r3.stderr.includes("static"));

      // 4. Create .next/static and stub start-server that does NOT call http.createServer -> attached=0 -> exit 1
      fs.mkdirSync(path.join(serverDir, ".next/static"), { recursive: true });
      const fakeNextDir = path.join(serverDir, "node_modules/next/dist/server/lib");
      fs.mkdirSync(fakeNextDir, { recursive: true });
      fs.writeFileSync(
        path.join(fakeNextDir, "start-server.js"),
        "exports.startServer = async function() {};",
      );

      const r4 = spawnSync(process.execPath, [path.join(cloudrunDir, "serve.js")], {
        encoding: "utf8",
      });
      assert.strictEqual(r4.status, 1);
      assert.ok(r4.stderr.includes("attached=0"));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  const fixtureDir =
    process.env.FAB_E2E_FIXTURE_DIR ||
    path.join(process.env.SMOKE_FIXTURE_DIR || os.tmpdir(), "serve-guard-fixture");
  const shouldRunBootTest =
    process.env.SKIP_BOOT_TESTS !== "1" &&
    (process.env.RUN_BOOT_TESTS === "1" ||
      fs.existsSync(path.join(fixtureDir, ".next/standalone")));

  (shouldRunBootTest ? it : it.skip)(
    "boots dist/serve.js in BOTH standalone and --project modes against a real next@16.4.3 build and enforces guard + header rules",
    async () => {
      const cloudrunDir = path.join(fixtureDir, ".cloudrun");
      fs.mkdirSync(cloudrunDir, { recursive: true });
      fs.writeFileSync(
        path.join(cloudrunDir, "package.json"),
        JSON.stringify({ type: "commonjs" }, null, 2),
      );
      fs.copyFileSync(distServeJs, path.join(cloudrunDir, "serve.js"));

      // Verify there is NO node_modules directory inside .cloudrun/
      assert.strictEqual(
        fs.existsSync(path.join(cloudrunDir, "node_modules")),
        false,
        "Expected .cloudrun/serve.js to run with no adjacent node_modules",
      );

      for (const mode of ["standalone", "project"] as const) {
        const port = await getFreePort();
        const args = [path.join(cloudrunDir, "serve.js")];
        if (mode === "project") {
          args.push("--project");
        }

        let stdout = "";
        let stderr = "";
        const child = spawn(process.execPath, args, {
          cwd: fixtureDir,
          env: {
            ...process.env,
            PORT: String(port),
            KEEP_ALIVE_TIMEOUT: "5000",
          },
          stdio: ["ignore", "pipe", "pipe"],
        });

        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });

        try {
          // Wait for server to accept connections and emit startup log line
          const deadline = Date.now() + 15000;
          let ready = false;
          while (Date.now() < deadline) {
            if (child.exitCode !== null) {
              throw new Error(
                `serve.js (${mode}) exited prematurely with code ${child.exitCode}.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
              );
            }
            try {
              const probe = await httpGet(port, "/about");
              if (probe.statusCode === 200) {
                ready = true;
                break;
              }
            } catch {
              // Still starting up
            }
            await new Promise((r) => setTimeout(r, 100));
          }
          assert.ok(
            ready,
            `serve.js (${mode}) did not become ready in time.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          );

          // Verify the single startup log line
          assert.ok(
            stdout.includes(`[serve.js] mode=${mode} next=16.4.3 guard=on matchers=2`),
            `Expected startup log line in stdout for mode=${mode}, got:\n${stdout}`,
          );

          // 1. Curl guarded route (/dashboard)
          // Note: in the fixture, /dashboard is a static page where proxy.ts sets
          // x-proxy-ran: 1, CDN-Cache-Control: public, max-age=86400, Surrogate-Control: max-age=86400,
          // and Next.js sets Cache-Control: s-maxage=31536000.
          const guardedRes = await httpGet(port, "/dashboard");
          assert.strictEqual(guardedRes.statusCode, 200);
          assert.strictEqual(guardedRes.headers["x-proxy-ran"], "1");
          assert.strictEqual(
            guardedRes.headers["cache-control"],
            NO_STORE_CACHE_CONTROL,
            `Expected guarded /dashboard in mode=${mode} to have private no-store Cache-Control`,
          );
          assert.strictEqual(
            guardedRes.headers["cdn-cache-control"],
            undefined,
            `Expected CDN-Cache-Control to be stripped on guarded route in mode=${mode}`,
          );
          assert.strictEqual(
            guardedRes.headers["surrogate-control"],
            undefined,
            `Expected Surrogate-Control to be stripped on guarded route in mode=${mode}`,
          );
          assert.ok(guardedRes.body.includes("Dashboard Secret Area"));

          // 2. Curl unguarded route (/about)
          // Next.js emits Cache-Control: s-maxage=31536000 -> serve.js appends ", max-age=0"
          const unguardedRes = await httpGet(port, "/about");
          assert.strictEqual(unguardedRes.statusCode, 200);
          assert.strictEqual(unguardedRes.headers["x-about-header"], "1");
          const unguardedCC = String(unguardedRes.headers["cache-control"] ?? "");
          assert.ok(
            unguardedCC.includes("s-maxage=") && unguardedCC.endsWith(", max-age=0"),
            `Expected unguarded /about in mode=${mode} to append ", max-age=0", got "${unguardedCC}"`,
          );
          assert.ok(unguardedRes.body.includes("About Page"));
        } finally {
          child.kill("SIGTERM");
          await new Promise<void>((resolve) => {
            if (child.exitCode !== null) return resolve();
            child.once("exit", () => resolve());
            setTimeout(() => {
              child.kill("SIGKILL");
              resolve();
            }, 2000);
          });
        }
      }
    },
  );
});
