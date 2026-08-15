#!/usr/bin/env bun

/**
 * Assembles every publishable npm package from release assets already on disk.
 *
 * Both scopes ship the same binaries, so they are two entries in `SCOPES`
 * rather than two scripts: nothing publishes one without the other.
 *
 * Fetching the assets is the workflow's job — a step running
 * `gh release download` — so this stays a filesystem operation that can be run
 * and tested locally. Reads `RELEASE_TAG` and `PRERELEASE` from the environment.
 */

import * as fs from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dirname, "..", "..");

/**
 * One published platform package's target. Rust triples and npm's
 * `os`/`cpu`/`libc` are different naming schemes for the same thing; deriving
 * one from the other by string surgery is how `libc: "msvc"` and `.exe.exe`
 * got here, so every value is written down instead.
 *
 * `libc` off Linux is EBADPLATFORM on every host — npm resolves the host libc
 * to `undefined` there and cannot match a declared one.
 *
 * @see https://docs.npmjs.com/cli/configuring-npm/package-json#libc
 */
interface Target {
  /** Rust target triple; names the release asset. */
  rust: string;
  /** Platform package name, minus scope and prefix. */
  pkg: string;
  os: NodeJS.Platform[];
  cpu: NodeJS.Architecture[];
  /** Linux only; see above. */
  libc?: "glibc" | "musl";
  ext: ".exe" | "";
}

/**
 * Targets that get a published platform package.
 *
 * aarch64 musl is absent: it needs awkward cross compilation, and aarch64
 * hosts generally have a sufficiently modern glibc.
 */
export const TARGETS: Target[] = [
  {
    rust: "aarch64-apple-darwin",
    pkg: "aarch64-apple-darwin",
    os: ["darwin"],
    cpu: ["arm64"],
    ext: "",
  },
  {
    rust: "x86_64-apple-darwin",
    pkg: "x86_64-apple-darwin",
    os: ["darwin"],
    cpu: ["x64"],
    ext: "",
  },
  {
    rust: "aarch64-pc-windows-msvc",
    pkg: "aarch64-windows-msvc",
    os: ["win32"],
    cpu: ["arm64"],
    ext: ".exe",
  },
  {
    rust: "x86_64-pc-windows-msvc",
    pkg: "x86_64-windows-msvc",
    os: ["win32"],
    cpu: ["x64"],
    ext: ".exe",
  },
  {
    rust: "aarch64-unknown-linux-gnu",
    pkg: "aarch64-linux-gnu",
    os: ["linux"],
    cpu: ["arm64"],
    libc: "glibc",
    ext: "",
  },
  {
    rust: "x86_64-unknown-linux-gnu",
    pkg: "x86_64-linux-gnu",
    os: ["linux"],
    cpu: ["x64"],
    libc: "glibc",
    ext: "",
  },
  {
    rust: "x86_64-unknown-linux-musl",
    pkg: "x86_64-linux-musl",
    os: ["linux"],
    cpu: ["x64"],
    libc: "musl",
    ext: "",
  },
];

const DEPRECATION_NOTICE = `\
> [!WARNING]
> **This package is deprecated.** Please use [\`@postgres-language-server/cli\`](https://www.npmjs.com/package/@postgres-language-server/cli) instead.
>
> The \`@postgrestools\` namespace is being phased out in favor of \`@postgres-language-server\`. All future updates and development will happen in the new package.\n\n`;

/** One CLI scope's packaging. */
interface Scope {
  /** npm scope, and the directory under `packages/`. */
  scope: string;
  /** Directory under the scope holding the CLI facade. */
  facade: string;
  /** Executable name, and the release assets' filename prefix. */
  binaryName: string;
  /** Further manifests to version-bump and hand a README. */
  siblings?: string[];
  /** Manifests to version-bump and nothing else. */
  versionOnly?: string[];
  /** Rewrites the README before it is copied. */
  decorateReadme?: (readme: string) => string;
}

export const SCOPES: Scope[] = [
  {
    scope: "@postgres-language-server",
    facade: "cli",
    binaryName: "postgres-language-server",
    siblings: ["backend-jsonrpc"],
    versionOnly: ["wasm"],
  },
  {
    scope: "@postgrestools",
    facade: "postgrestools",
    binaryName: "postgrestools",
    siblings: ["backend-jsonrpc"],
    decorateReadme: (readme) => DEPRECATION_NOTICE + readme,
  },
];

/** Stamp a manifest's version, and its platform dependencies when it has any. */
function writeManifest(
  manifestPath: string,
  version: string,
  platformDeps?: Record<string, string>,
): void {
  const manifest: Record<string, unknown> = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));

  manifest.version = version;
  if (platformDeps) manifest.optionalDependencies = platformDeps;

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

/** Build every publishable package for one scope. */
export function generatePackages(config: Scope): void {
  const releaseTag = process.env.RELEASE_TAG;
  if (!releaseTag) throw new Error("RELEASE_TAG not defined!");

  const scopeRoot = join(REPO_ROOT, "packages", config.scope);
  const facadeRoot = join(scopeRoot, config.facade);
  const schema = join(REPO_ROOT, "docs", "schema.json");
  const readme = join(REPO_ROOT, "README.md");
  const version = releaseTag + (process.env.PRERELEASE === "true" ? "-rc" : "");

  const builds = TARGETS.map((target) => ({
    ...target,
    name: `${config.scope}/cli-${target.pkg}`,
    asset: `${config.binaryName}_${target.rust}${target.ext}`,
    dir: join(scopeRoot, `${config.binaryName}_${target.rust}`),
  }));

  // Checked up front: failing on the seventh target after six packages have
  // been written leaves a half-built tree that the publish step is happy to
  // push.
  const missing = builds
    .map((build) => join(REPO_ROOT, build.asset))
    .filter((path) => !fs.existsSync(path));
  if (missing.length > 0) {
    throw new Error(
      `\
Release assets missing from ${REPO_ROOT}. Fetch them first, e.g.
  gh release download ${releaseTag} --dir ${REPO_ROOT} --pattern '${config.binaryName}_*'

Not found:
  - ${missing.join("\n  - ")}`,
    );
  }
  for (const file of [schema, readme]) {
    if (!fs.existsSync(file)) throw new Error(`Not found: ${file}`);
  }

  const facades = [config.facade, ...(config.siblings ?? [])];
  const facadeManifest: Record<string, unknown> = JSON.parse(
    fs.readFileSync(join(facadeRoot, "package.json"), "utf-8"),
  );
  const { license, repository, engines } = facadeManifest;

  const platformDeps = Object.fromEntries(builds.map((build) => [build.name, version]));
  const contents = fs.readFileSync(readme, "utf-8");
  const decorated = config.decorateReadme ? config.decorateReadme(contents) : contents;

  for (const packagePath of facades) {
    console.info(`Write ${packagePath}`);
    writeManifest(join(scopeRoot, packagePath, "package.json"), version, platformDeps);
    fs.writeFileSync(join(scopeRoot, packagePath, "README.md"), decorated, "utf-8");
  }

  // The wasm package is versioned in step with the rest but ships no binaries,
  // so it takes neither the platform dependencies nor a README.
  for (const packagePath of config.versionOnly ?? []) {
    console.info(`Version ${packagePath}`);
    writeManifest(join(scopeRoot, packagePath, "package.json"), version);
  }

  // The facade's manifest lists schema.json under `files`; without this copy
  // that entry matches nothing and the published tarball quietly omits it.
  fs.copyFileSync(schema, join(scopeRoot, config.facade, "schema.json"));

  for (const build of builds) {
    const { name, os, cpu, libc, dir, asset, ext } = build;
    fs.mkdirSync(dir, { recursive: true });

    console.info(`Write platform package ${name}`);
    fs.writeFileSync(
      join(dir, "package.json"),
      JSON.stringify(
        {
          name,
          version,
          license,
          repository,
          engines,
          os,
          cpu,
          libc,
          exports: { "./package.json": "./package.json" },
        },
        null,
        2,
      ),
    );

    const binary = join(dir, `${config.binaryName}${ext}`);
    fs.copyFileSync(join(REPO_ROOT, asset), binary);
    fs.chmodSync(binary, 0o755);
    fs.copyFileSync(schema, join(dir, "schema.json"));
  }
}

try {
  for (const config of SCOPES) {
    generatePackages(config);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
