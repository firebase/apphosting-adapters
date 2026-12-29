import assert from "assert";
import fs from "fs";
import path from "path";
import os from "os";
import { pathToFileURL } from "url";
import type { MiddlewareMatcher } from "next/dist/build/analysis/get-page-static-info.js";
import { RoutesManifest, MiddlewareManifest } from "./interfaces.js";
const importOverrides = import("@apphosting/adapter-nextjs/dist/overrides.js");

describe("route overrides", () => {
  let tmpDir: string;
  let routesManifestPath: string;
  let middlewareManifestPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-manifests-"));
    routesManifestPath = path.join(tmpDir, ".next", "routes-manifest.json");
    middlewareManifestPath = path.join(tmpDir, ".next", "server", "middleware-manifest.json");

    fs.mkdirSync(path.dirname(routesManifestPath), { recursive: true });
    fs.mkdirSync(path.dirname(middlewareManifestPath), { recursive: true });
  });

  it("should add default fah headers to routes manifest", async () => {
    const { addRouteOverrides } = await importOverrides;
    const initialManifest: RoutesManifest = {
      version: 3,
      basePath: "",
      pages404: true,
      staticRoutes: [],
      dynamicRoutes: [],
      dataRoutes: [],
      headers: [
        {
          source: "/existing",
          headers: [{ key: "X-Custom", value: "test" }],
          regex: "^/existing$",
        },
      ],
      rewrites: [],
      redirects: [],
    };

    fs.writeFileSync(routesManifestPath, JSON.stringify(initialManifest));
    fs.writeFileSync(
      middlewareManifestPath,
      JSON.stringify({ version: 1, sortedMiddleware: [], middleware: {}, functions: {} }),
    );

    await addRouteOverrides(
      tmpDir,
      ".next",
      {
        adapterPackageName: "@apphosting/adapter-nextjs",
        adapterVersion: "1.0.0",
      },
      process.cwd(),
    );

    const updatedManifest = JSON.parse(
      fs.readFileSync(routesManifestPath, "utf-8"),
    ) as RoutesManifest;

    const expectedManifest: RoutesManifest = {
      version: 3,
      basePath: "",
      pages404: true,
      staticRoutes: [],
      dynamicRoutes: [],
      dataRoutes: [],
      redirects: [],
      rewrites: [],
      headers: [
        {
          source: "/existing",
          headers: [{ key: "X-Custom", value: "test" }],
          regex: "^/existing$",
        },
        {
          source: "/:path*",
          regex: "^(?:/((?:[^/]+?)(?:/(?:[^/]+?))*))?(?:/)?$",
          headers: [
            {
              key: "x-fah-adapter",
              value: "nextjs-1.0.0",
            },
          ],
        },
      ],
    };

    assert.deepStrictEqual(updatedManifest, expectedManifest);
  });

  it("should add middleware header only to routes for which middleware is enabled", async () => {
    const { addRouteOverrides } = await importOverrides;
    const initialManifest: RoutesManifest = {
      version: 3,
      basePath: "",
      pages404: true,
      staticRoutes: [],
      dynamicRoutes: [],
      dataRoutes: [],
      headers: [],
      rewrites: [],
      redirects: [],
    };

    const middlewareManifest: MiddlewareManifest = {
      version: 3,
      sortedMiddleware: ["/"],
      middleware: {
        "/": {
          files: ["middleware.ts"],
          name: "middleware",
          page: "/",
          matchers: [
            {
              regexp: "/hello",
              originalSource: "/hello",
            },
          ],
        },
      },
      functions: {},
    };

    fs.writeFileSync(routesManifestPath, JSON.stringify(initialManifest));
    fs.writeFileSync(middlewareManifestPath, JSON.stringify(middlewareManifest));

    await addRouteOverrides(
      tmpDir,
      ".next",
      {
        adapterPackageName: "@apphosting/adapter-nextjs",
        adapterVersion: "1.0.0",
      },
      process.cwd(),
    );

    const updatedManifest = JSON.parse(
      fs.readFileSync(routesManifestPath, "utf-8"),
    ) as RoutesManifest;

    assert.strictEqual(updatedManifest.headers.length, 2);

    const expectedManifest: RoutesManifest = {
      version: 3,
      basePath: "",
      pages404: true,
      staticRoutes: [],
      dynamicRoutes: [],
      dataRoutes: [],
      rewrites: [],
      redirects: [],
      headers: [
        {
          source: "/:path*",
          regex: "^(?:/((?:[^/]+?)(?:/(?:[^/]+?))*))?(?:/)?$",
          headers: [
            {
              key: "x-fah-adapter",
              value: "nextjs-1.0.0",
            },
          ],
        },
        {
          source: "/hello",
          regex: "/hello",
          headers: [{ key: "x-fah-middleware", value: "true" }],
        },
      ],
    };

    assert.deepStrictEqual(updatedManifest, expectedManifest);
  });

  it("should add middleware header to routes matched by Node.js middleware (proxy)", async () => {
    const { addRouteOverrides } = await importOverrides;
    const initialManifest: RoutesManifest = {
      version: 3,
      basePath: "",
      pages404: true,
      staticRoutes: [],
      dynamicRoutes: [],
      dataRoutes: [],
      headers: [],
      rewrites: [],
      redirects: [],
    };

    const middlewareManifest: MiddlewareManifest = {
      version: 3,
      sortedMiddleware: [],
      middleware: {},
      functions: {},
    };

    const functionsConfigManifest = {
      version: 1,
      functions: {
        "/_middleware": {
          runtime: "nodejs",
          matchers: [
            {
              regexp: "^/hello$",
              originalSource: "/hello",
            },
          ],
        },
      },
    };

    fs.writeFileSync(routesManifestPath, JSON.stringify(initialManifest));
    fs.writeFileSync(middlewareManifestPath, JSON.stringify(middlewareManifest));
    fs.writeFileSync(
      path.join(path.dirname(middlewareManifestPath), "functions-config-manifest.json"),
      JSON.stringify(functionsConfigManifest),
    );

    await addRouteOverrides(
      tmpDir,
      ".next",
      {
        adapterPackageName: "@apphosting/adapter-nextjs",
        adapterVersion: "1.0.0",
      },
      process.cwd(),
    );

    const updatedManifest: RoutesManifest = JSON.parse(
      fs.readFileSync(routesManifestPath, "utf-8"),
    );

    assert.deepStrictEqual(updatedManifest.headers, [
      {
        source: "/:path*",
        regex: "^(?:/((?:[^/]+?)(?:/(?:[^/]+?))*))?(?:/)?$",
        headers: [
          {
            key: "x-fah-adapter",
            value: "nextjs-1.0.0",
          },
        ],
      },
      {
        source: "/hello",
        regex: "^/hello$",
        headers: [{ key: "x-fah-middleware", value: "true" }],
      },
    ]);
  });

  const i18n = { locales: ["en-US", "fr"], defaultLocale: "en-US" };
  const prefixedSourceCases: Array<{
    name: string;
    basePath: string;
    i18n?: RoutesManifest["i18n"];
    expected: string[];
  }> = [
    {
      name: "basePath",
      basePath: "/base",
      expected: ["/base", "/base/hello", "/base/api/:path*", "/base/fr/hello"],
    },
    {
      name: "i18n",
      basePath: "",
      i18n,
      expected: [
        "/:nextInternalLocale(en\\-US|fr)",
        "/:nextInternalLocale(en\\-US|fr)/hello",
        "/:nextInternalLocale(en\\-US|fr)/api/:path*",
        "/fr/hello",
      ],
    },
    {
      name: "basePath and i18n",
      basePath: "/base",
      i18n,
      expected: [
        "/base/:nextInternalLocale(en\\-US|fr)",
        "/base/:nextInternalLocale(en\\-US|fr)/hello",
        "/base/:nextInternalLocale(en\\-US|fr)/api/:path*",
        "/base/fr/hello",
      ],
    },
  ];

  prefixedSourceCases.forEach(({ name, basePath, i18n, expected }) => {
    it(`should prefix middleware header sources with ${name}`, async () => {
      const { addRouteOverrides } = await importOverrides;
      const initialManifest: RoutesManifest = {
        version: 3,
        basePath,
        i18n,
        pages404: true,
        staticRoutes: [],
        dynamicRoutes: [],
        dataRoutes: [],
        headers: [],
        rewrites: [],
        redirects: [],
      };

      const matchers: MiddlewareMatcher[] = [
        { regexp: "^/root$", originalSource: "/" },
        { regexp: "^/hello$", originalSource: "/hello" },
        { regexp: "^/api$", originalSource: "/api/:path*" },
        { regexp: "^/fr/hello$", originalSource: "/fr/hello", locale: false },
      ];
      const middlewareManifest: MiddlewareManifest = {
        version: 3,
        sortedMiddleware: ["/"],
        middleware: {
          "/": { files: ["middleware.ts"], name: "middleware", page: "/", matchers },
        },
        functions: {},
      };

      fs.writeFileSync(routesManifestPath, JSON.stringify(initialManifest));
      fs.writeFileSync(middlewareManifestPath, JSON.stringify(middlewareManifest));

      await addRouteOverrides(
        tmpDir,
        ".next",
        {
          adapterPackageName: "@apphosting/adapter-nextjs",
          adapterVersion: "1.0.0",
        },
        process.cwd(),
      );

      const updatedManifest: RoutesManifest = JSON.parse(
        fs.readFileSync(routesManifestPath, "utf-8"),
      );
      const middlewareHeaders = updatedManifest.headers.slice(1);

      assert.deepStrictEqual(
        middlewareHeaders.map(({ source }) => source),
        expected,
      );
      assert.deepStrictEqual(
        middlewareHeaders.map(({ regex }) => regex),
        matchers.map(({ regexp }) => regexp),
      );
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});

describe("next config overrides", () => {
  let tmpDir: string;
  const nextConfigOverrideBody = `
  // This file was automatically generated by Firebase App Hosting adapter
  const fahOptimizedConfig = (config) => ({
    ...config,
    images: {
      ...(config.images || {}),
      ...(config.images?.unoptimized === undefined && config.images?.loader === undefined
          ? { unoptimized: true }
          : {}),
    },
  });

  const fahOptimize = (value) =>
    typeof value?.then === 'function' ? value.then(fahOptimizedConfig) : fahOptimizedConfig(value);

  const config = typeof originalConfig === 'function'
    ? (...args) => fahOptimize(originalConfig(...args))
    : fahOptimize(originalConfig);
  `;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-overrides"));
  });

  it("should set images.unoptimized to true - js normal config", async () => {
    const { overrideNextConfig } = await importOverrides;
    const originalConfig = `
    // @ts-check

    /** @type {import('next').NextConfig} */
    const nextConfig = {
      /* config options here */
    }

    module.exports = nextConfig
    `;

    fs.writeFileSync(path.join(tmpDir, "next.config.js"), originalConfig);
    await overrideNextConfig(tmpDir, "next.config.js");

    const updatedConfig = fs.readFileSync(path.join(tmpDir, "next.config.js"), "utf-8");

    assert.equal(
      normalizeWhitespace(updatedConfig),
      normalizeWhitespace(`
      // @ts-nocheck
      const originalConfig = require('./next.config.original.js');

      ${nextConfigOverrideBody}

      module.exports = config;
      `),
    );
  });

  it("should set images.unoptimized to true - ECMAScript Modules", async () => {
    const { overrideNextConfig } = await importOverrides;
    const originalConfig = `
    // @ts-check

    /**
     * @type {import('next').NextConfig}
     */
    const nextConfig = {
      /* config options here */
    }

    export default nextConfig
    `;

    fs.writeFileSync(path.join(tmpDir, "next.config.mjs"), originalConfig);
    await overrideNextConfig(tmpDir, "next.config.mjs");

    const updatedConfig = fs.readFileSync(path.join(tmpDir, "next.config.mjs"), "utf-8");
    assert.equal(
      normalizeWhitespace(updatedConfig),
      normalizeWhitespace(`
      // @ts-nocheck
      import originalConfig from './next.config.original.mjs';

      ${nextConfigOverrideBody}

      export default config;
      `),
    );
  });

  it("should set images.unoptimized to true - ECMAScript Function", async () => {
    const { overrideNextConfig } = await importOverrides;
    const originalConfig = `
    // @ts-check

    export default (phase, { defaultConfig }) => {
      /**
       * @type {import('next').NextConfig}
       */
      const nextConfig = {
        /* config options here */
      }
      return nextConfig
    }
    `;

    fs.writeFileSync(path.join(tmpDir, "next.config.mjs"), originalConfig);
    await overrideNextConfig(tmpDir, "next.config.mjs");

    const updatedConfig = fs.readFileSync(path.join(tmpDir, "next.config.mjs"), "utf-8");
    assert.equal(
      normalizeWhitespace(updatedConfig),
      normalizeWhitespace(`
      // @ts-nocheck
      import originalConfig from './next.config.original.mjs';

      ${nextConfigOverrideBody}

      export default config;
      `),
    );
  });

  it("should set images.unoptimized to true - TypeScript", async () => {
    const { overrideNextConfig } = await importOverrides;
    const originalConfig = `
    import type { NextConfig } from 'next'

    const nextConfig: NextConfig = {
      /* config options here */
    }

    export default nextConfig
    `;

    fs.writeFileSync(path.join(tmpDir, "next.config.ts"), originalConfig);
    await overrideNextConfig(tmpDir, "next.config.ts");

    const updatedConfig = fs.readFileSync(path.join(tmpDir, "next.config.ts"), "utf-8");
    assert.equal(
      normalizeWhitespace(updatedConfig),
      normalizeWhitespace(`
      // @ts-nocheck
      import originalConfig from './next.config.original';

      ${nextConfigOverrideBody}

      export default config as typeof originalConfig;
      `),
    );
  });

  it("should set images.unoptimized to true - TypeScript ESM", async () => {
    const { overrideNextConfig } = await importOverrides;
    const originalConfig = `
    import type { NextConfig } from 'next'

    const nextConfig: NextConfig = {
      /* config options here */
    }

    export default nextConfig
    `;

    fs.writeFileSync(path.join(tmpDir, "next.config.mts"), originalConfig);
    await overrideNextConfig(tmpDir, "next.config.mts");

    const updatedConfig = fs.readFileSync(path.join(tmpDir, "next.config.mts"), "utf-8");

    assert.equal(
      normalizeWhitespace(updatedConfig),
      normalizeWhitespace(`
      // @ts-nocheck
      import originalConfig from './next.config.original.mts';

      ${nextConfigOverrideBody}

      export default config as typeof originalConfig;
      `),
    );
  });

  const shapes = [
    {
      shape: "object",
      original: `export default { distDir: "out" };`,
      isFunction: false,
      isPromise: false,
    },
    {
      shape: "promise",
      original: `export default Promise.resolve({ distDir: "out" });`,
      isFunction: false,
      isPromise: true,
    },
    {
      shape: "sync function",
      original: `export default (phase) => ({ distDir: phase });`,
      isFunction: true,
      isPromise: false,
    },
    {
      shape: "async function",
      original: `export default async (phase) => ({ distDir: phase });`,
      isFunction: true,
      isPromise: true,
    },
  ];
  for (const { shape, original, isFunction, isPromise } of shapes) {
    it(`should keep the shape of the config - ${shape}`, async () => {
      const { overrideNextConfig } = await importOverrides;
      fs.writeFileSync(path.join(tmpDir, "next.config.mjs"), original);
      await overrideNextConfig(tmpDir, "next.config.mjs");

      const { default: config } = await import(
        pathToFileURL(path.join(tmpDir, "next.config.mjs")).href
      );
      assert.equal(typeof config === "function", isFunction);
      const result = isFunction ? config("out") : config;
      assert.equal(typeof result?.then === "function", isPromise);
      assert.deepEqual(await result, { distDir: "out", images: { unoptimized: true } });
    });
  }

  it("should restore the original config when the override fails", async () => {
    const { overrideNextConfig } = await importOverrides;
    const originalConfig = `module.exports = { /* config options here */ }`;

    // ".cjs" stands in for any extension the override does not know how to rewrite. If it
    // ever becomes supported, pick another unsupported extension rather than deleting this.
    fs.writeFileSync(path.join(tmpDir, "next.config.cjs"), originalConfig);

    await assert.rejects(
      async () => await overrideNextConfig(tmpDir, "next.config.cjs"),
      /Unsupported file extension for Next Config/,
    );

    assert.equal(fs.readFileSync(path.join(tmpDir, "next.config.cjs"), "utf-8"), originalConfig);
    assert.ok(
      !fs.existsSync(path.join(tmpDir, "next.config.original.cjs")),
      "No next.config.original.cjs backup should be left behind",
    );
  });

  it("should not do anything if no next.config.* file exists", async () => {
    const { overrideNextConfig } = await importOverrides;
    await overrideNextConfig(tmpDir, "next.config.js");

    // Assert that no next.config* files were created
    const files = fs.readdirSync(tmpDir);
    const nextConfigFiles = files.filter((file) => file.startsWith("next.config"));
    assert.strictEqual(nextConfigFiles.length, 0, "No next.config files should exist");
  });
});

describe("validateNextConfigOverride", () => {
  let tmpDir: string;
  let root: string;
  let projectRoot: string;
  let originalConfigFileName: string;
  let newConfigFileName: string;
  let originalConfigPath: string;
  let newConfigPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-next-config-override"));
    root = tmpDir;
    projectRoot = tmpDir;
    originalConfigFileName = "next.config.js";
    newConfigFileName = "next.config.original.js";
    originalConfigPath = path.join(root, originalConfigFileName);
    newConfigPath = path.join(root, newConfigFileName);

    fs.mkdirSync(root, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("should throw an error when new config file doesn't exist", async () => {
    fs.writeFileSync(originalConfigPath, "module.exports = {}");

    const { validateNextConfigOverride } = await importOverrides;

    await assert.rejects(
      async () => await validateNextConfigOverride(root, projectRoot, originalConfigFileName),
      /New Next.js config file not found/,
    );
  });

  it("should throw an error when original config file doesn't exist", async () => {
    fs.writeFileSync(newConfigPath, "module.exports = {}");

    const { validateNextConfigOverride } = await importOverrides;

    await assert.rejects(
      async () => await validateNextConfigOverride(root, projectRoot, originalConfigFileName),
      /Original Next.js config file not found/,
    );
  });
});

describe("next config restore", () => {
  let tmpDir: string;
  const nextConfigOriginalBody = `
    // @ts-check

    /** @type {import('next').NextConfig} */
    const nextConfig = {
      /* config options here */
    }

    module.exports = nextConfig
    `;
  const nextConfigBody = `
  // This file was automatically generated by Firebase App Hosting adapter
  const fahOptimizedConfig = (config) => ({
    ...config,
    images: {
      ...(config.images || {}),
      ...(config.images?.unoptimized === undefined && config.images?.loader === undefined
          ? { unoptimized: true }
          : {}),
    },
  });

  const fahOptimize = (value) =>
    typeof value?.then === 'function' ? value.then(fahOptimizedConfig) : fahOptimizedConfig(value);

  const config = typeof originalConfig === 'function'
    ? (...args) => fahOptimize(originalConfig(...args))
    : fahOptimize(originalConfig);
  `;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "test-overrides"));
  });

  it("handle no original config file found", async () => {
    const { restoreNextConfig } = await importOverrides;
    fs.writeFileSync(path.join(tmpDir, "next.config.mjs"), nextConfigBody);
    await restoreNextConfig(tmpDir, "next.config.mjs");

    const restoredConfig = fs.readFileSync(path.join(tmpDir, "next.config.mjs"), "utf-8");
    assert.equal(restoredConfig, nextConfigBody);
  });

  it("handle no config file found", async () => {
    const { restoreNextConfig } = await importOverrides;
    assert.doesNotReject(restoreNextConfig(tmpDir, "next.config.mjs"));
  });

  it("original config file restored", async () => {
    const { restoreNextConfig } = await importOverrides;
    fs.writeFileSync(path.join(tmpDir, "next.config.mjs"), nextConfigBody);
    fs.writeFileSync(path.join(tmpDir, "next.config.original.mjs"), nextConfigOriginalBody);
    await restoreNextConfig(tmpDir, "next.config.mjs");

    const restoredConfig = fs.readFileSync(path.join(tmpDir, "next.config.mjs"), "utf-8");
    assert.equal(restoredConfig, nextConfigOriginalBody);
  });
});

// Normalize whitespace for comparison
function normalizeWhitespace(str: string) {
  return str.replace(/\s+/g, " ").trim();
}
