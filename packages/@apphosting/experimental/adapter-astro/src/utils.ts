import { createRequire } from "module";
import fsExtra from "fs-extra";
import semVer from "semver";
import type { AstroAdapterFeatureMap } from "astro";
import type { Options } from "./types.js";

const { readFileSync } = fsExtra;

export const ASTRO_PACKAGE_NAME = "astro";
export const ASTROJS_NODE_PACKAGE_NAME = "@astrojs/node";
// The `@astrojs/node` major that replaced the adapter `args` config with the virtual config module.
const VIRTUAL_CONFIG_MIN_MAJOR = 10;
// `@astrojs/node`'s own default, applied here because its server reads this from the virtual config.
const DEFAULT_BODY_SIZE_LIMIT = 1024 * 1024 * 1024;
const VIRTUAL_CONFIG_ID = "virtual:astro-node:config";
const RESOLVED_VIRTUAL_CONFIG_ID = "\0" + VIRTUAL_CONFIG_ID;
const SERVER_ENVIRONMENTS = ["ssr", "prerender", "astro"];
export const SUPPORTED_ASTRO_FEATURES: AstroAdapterFeatureMap = {
  hybridOutput: "stable",
  staticOutput: "stable",
  serverOutput: "stable",
  sharpImageService: "stable",
  i18nDomains: "experimental",
  envGetSecret: "stable",
} as const;
const IMAGE_ENDPOINT = {
  dev: "astro/assets/endpoint/dev",
  node: "astro/assets/endpoint/node",
} as const;

/**
 * Resolves which entrypoint serves the image endpoint. A user-configured entrypoint always wins;
 * otherwise Astro's dev endpoint serves `astro dev` and its Node endpoint serves builds.
 * @param entrypoint The entrypoint already set on the Astro config, if any.
 * @param command The Astro command running this build.
 * @return The entrypoint to serve the image endpoint from.
 */
export function resolveImageEntrypoint(entrypoint: string | undefined, command: string): string {
  return entrypoint ?? (command === "dev" ? IMAGE_ENDPOINT.dev : IMAGE_ENDPOINT.node);
}

/**
 * Reads the version of a package as installed in the user's project.
 * @param packageName The package to look up.
 * @return The installed version, or undefined if its package.json cannot be read.
 */
export function getPackageVersion(packageName: string): string | undefined {
  const require = createRequire(import.meta.url);

  try {
    // A module specifier, not a filesystem path: it must stay forward-slashed on every platform.
    const packageJsonPath = require.resolve(`${packageName}/package.json`, {
      paths: [process.cwd()],
    });
    const { version } = JSON.parse(readFileSync(packageJsonPath, "utf-8"));
    return version;
  } catch {
    // Package not installed, or its package.json is unreadable or malformed
    return undefined;
  }
}

/**
 * Determines how the installed `@astrojs/node` expects its config: v10 replaced the adapter `args` with
 * a `virtual:astro-node:config` module.
 * @return Whether the config must be served through the virtual module. Falls back to the `args`
 * config when the installed version cannot be determined.
 */
export function usesVirtualConfig(): boolean {
  const version = getPackageVersion(ASTROJS_NODE_PACKAGE_NAME);
  if (!version) return false;
  return Number.parseInt(version, 10) >= VIRTUAL_CONFIG_MIN_MAJOR;
}

/**
 * Determines whether `@astrojs/node` serves prerendered redirect routes from its server, with their status
 * codes. That needs `@astrojs/node` >=9.5.0 and `astro` >=5.14.5, which keeps these routes in the server
 * manifest. Older versions only have the meta refresh pages the build writes for them.
 * @param astroVersion The installed `astro` version, if known.
 * @param astroNodeVersion The installed `@astrojs/node` version, if known.
 * @return Whether the build can leave configured redirects to the server.
 */
export function servesPrerenderedRedirects(
  astroVersion: string | undefined,
  astroNodeVersion: string | undefined,
): boolean {
  if (typeof astroVersion !== "string" || typeof astroNodeVersion !== "string") return false;
  // `astro` 5.14.5 and `@astrojs/node` 9.5.0 started serving them.
  // See: https://github.com/withastro/astro/commit/62ec8ea14a42c1dba81f68c50e987b111fabcce5
  return (
    semVer.satisfies(astroVersion, ">=5.14.5") && semVer.satisfies(astroNodeVersion, ">=9.5.0")
  );
}

/** The `virtual:astro-node:config` Vite plugin, narrowed to the hooks this adapter defines. */
export interface VirtualConfigPlugin {
  name: string;
  configEnvironment(environmentName: string): { resolve: { noExternal: string[] } } | undefined;
  resolveId: { filter: { id: RegExp }; handler(): string };
  load: { filter: { id: RegExp }; handler(): string };
}

/**
 * Builds the Vite plugin that serves `@astrojs/node`'s `virtual:astro-node:config` module, exposing the
 * adapter config to its server entrypoint (the mechanism `@astrojs/node`@10+ uses instead of `args`).
 * @param config The resolved adapter options to expose through the virtual module.
 * @return The Vite plugin providing the virtual config module.
 */
export function createConfigPlugin(config: Options): VirtualConfigPlugin {
  // `@astrojs/node`'s server imports these directly, so the module must export them all.
  const virtualConfig: Options = {
    staticHeaders: false,
    bodySizeLimit: DEFAULT_BODY_SIZE_LIMIT,
    experimentalDisableStreaming: false,
    ...config,
  };
  return {
    name: VIRTUAL_CONFIG_ID,
    configEnvironment(environmentName: string) {
      if (SERVER_ENVIRONMENTS.includes(environmentName)) {
        return { resolve: { noExternal: ["@astrojs/node"] } };
      }
    },
    resolveId: {
      filter: { id: new RegExp(`^${VIRTUAL_CONFIG_ID}$`) },
      handler() {
        return RESOLVED_VIRTUAL_CONFIG_ID;
      },
    },
    load: {
      filter: { id: new RegExp(`^${RESOLVED_VIRTUAL_CONFIG_ID}$`) },
      handler() {
        return Object.entries(virtualConfig)
          .map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`)
          .join("\n");
      },
    },
  };
}
