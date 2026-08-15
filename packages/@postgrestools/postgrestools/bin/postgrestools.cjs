#!/usr/bin/env node
"use strict";

const { platform, arch, env, report } = require("node:process");
const { existsSync, readdirSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { name: pkgName, optionalDependencies, bugs } = require("#pkg");

const BINARY_NAME = "postgrestools";
const BINARY_ENV = "POSTGRESTOOLS_BINARY";
const LIBC_ENV = "POSTGRESTOOLS_LIBC";
const ISSUES = bugs;

const EXE = platform === "win32" ? `${BINARY_NAME}.exe` : BINARY_NAME;
const declared = Object.keys(optionalDependencies || {});

/** @type {Record<string, string>} */
const ARCH_TOKEN = { arm64: "aarch64", x64: "x86_64" };

/** @type {Record<string, string[]>} */
const GLIBC_LOADERS = {
  arm64: ["/lib/ld-linux-aarch64.so.1", "/lib/aarch64-linux-gnu/libc.so.6"],
  x64: ["/lib64/ld-linux-x86-64.so.2", "/lib/x86_64-linux-gnu/libc.so.6"],
};

const GLIBC_PATHS = ["/lib/libc.so.6", "/lib64/libc.so.6", "/usr/lib/libc.so.6"];

/** @param {string} dir @returns {string[]} contents */
const listDir = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** @param {string} suffix */
const packageFor = (suffix) => declared.find((pkg) => pkg.endsWith(suffix));

/** @param {string} pkg */
const resolveManifest = (pkg) => {
  try {
    return require.resolve(`${pkg}/package.json`);
  } catch {
    return null;
  }
};

/** @returns {string | null} */
function glibcVersionFromReport() {
  if (!report || typeof report.getReport !== "function") return null;
  // skip getReport's network enumeration (can trigger reverse DNS lookups)
  if ("excludeNetwork" in report) report.excludeNetwork = true;

  let raw;
  try {
    raw = report.getReport();
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || !("header" in raw)) return null;
  const header = raw.header;
  if (typeof header !== "object" || header === null || !("glibcVersionRuntime" in header))
    return null;
  const version = header.glibcVersionRuntime;
  return typeof version === "string" && version.length > 0 ? version : null;
}

/** @returns {{ libc: "glibc" | "musl" | null, source: string }} */
function detectLibc() {
  const forced = (env[LIBC_ENV] ?? "").trim().toLowerCase();
  if (forced === "musl") return { libc: "musl", source: `${LIBC_ENV}=musl` };
  if (forced === "gnu" || forced === "glibc")
    return { libc: "glibc", source: `${LIBC_ENV}=${forced}` };

  const version = glibcVersionFromReport();
  if (version) return { libc: "glibc", source: `glibc ${version} via process.report` };

  const token = ARCH_TOKEN[arch];
  const muslPaths = ["/etc/alpine-release"];
  if (token) muslPaths.push(`/lib/ld-musl-${token}.so.1`);
  for (const path of muslPaths) {
    if (existsSync(path)) return { libc: "musl", source: path };
  }
  for (const dir of ["/lib", "/usr/lib"]) {
    for (const entry of listDir(dir)) {
      if (entry.startsWith("ld-musl-") || entry.startsWith("libc.musl-")) {
        return { libc: "musl", source: `${dir}/${entry}` };
      }
    }
  }
  for (const path of (GLIBC_LOADERS[arch] || []).concat(GLIBC_PATHS)) {
    if (existsSync(path)) return { libc: "glibc", source: path };
  }
  return { libc: null, source: "no conclusive libc signal" };
}

/** @typedef {{ suffixes: string[], libc: "glibc" | "musl" | null, libcSource: string }} Plan */

/** @returns {Plan} */
function planCandidates() {
  const token = ARCH_TOKEN[arch];
  if (!token) return { suffixes: [], libc: null, libcSource: "" };
  if (platform === "win32")
    return { suffixes: [`-${token}-windows-msvc`], libc: null, libcSource: "" };
  if (platform === "darwin")
    return { suffixes: [`-${token}-apple-darwin`], libc: null, libcSource: "" };
  if (platform !== "linux") return { suffixes: [], libc: null, libcSource: "" };

  const { libc, source } = detectLibc();
  // musl host cannot run the gnu build; glibc host can run the static musl one
  const suffixes =
    libc === "musl" ? [`-${token}-linux-musl`] : [`-${token}-linux-gnu`, `-${token}-linux-musl`];
  return { suffixes, libc, libcSource: source };
}

/** @param {string} binary */
function run(binary) {
  const result = spawnSync(binary, process.argv.slice(2), { shell: false, stdio: "inherit", env });
  if (result.error) {
    console.error(`${pkgName}: failed to execute ${binary}: ${result.error.message}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.status ?? 1;
}

/** @param {Plan} plan @param {string[]} attempts */
function fail(plan, attempts) {
  process.exitCode = 1;
  if (plan.suffixes.length === 0) {
    console.error(
      `${pkgName}: no prebuilt ${EXE} is published for ${platform}-${arch}. Please file an issue: ${ISSUES}`,
    );
    return;
  }

  const lines = [`${pkgName}: no usable ${EXE} found for ${platform}-${arch}.`, ""];
  if (platform === "linux") {
    lines.push(`Detected libc: ${plan.libc || "undetermined"} (${plan.libcSource})`, "");
  }

  const token = ARCH_TOKEN[arch];
  const gnuSibling = plan.libc === "musl" ? packageFor(`-${token}-linux-gnu`) : undefined;
  if (gnuSibling && resolveManifest(gnuSibling)) {
    lines.push(
      `${gnuSibling} is installed, but it is built for glibc and cannot run here.`,
      `Install the matching package instead: npm install ${packageFor(`-${token}-linux-musl`)}`,
      "",
    );
  } else {
    lines.push(
      "This usually means your package manager skipped optionalDependencies",
      "(common with --no-optional, --omit=optional, or some Docker/CI setups).",
      "",
      "Workarounds:",
      "  - reinstall without --no-optional / --omit=optional",
      `  - point at a binary directly: ${BINARY_ENV}=/path/to/${EXE}`,
      `  - file an issue if your platform is unsupported: ${ISSUES}`,
      "",
    );
  }

  if (platform === "linux" && plan.libc === null) {
    lines.push(`If the libc was misidentified, set ${LIBC_ENV}=glibc or ${LIBC_ENV}=musl.`, "");
  }

  lines.push("Attempted:");
  for (const attempt of attempts) lines.push(`  - ${attempt}`);
  console.error(lines.join("\n"));
}

function main() {
  const override = env[BINARY_ENV];
  if (override) {
    run(override);
    return;
  }

  const plan = planCandidates();
  /** @type {string[]} */
  const attempts = [];

  for (const suffix of plan.suffixes) {
    const pkg = packageFor(suffix);
    if (!pkg) {
      attempts.push(`no platform package declared matching *${suffix}`);
      continue;
    }

    const manifest = resolveManifest(pkg);
    if (!manifest) {
      attempts.push(`${pkg}: not installed`);
      continue;
    }

    const binary = join(dirname(manifest), EXE);
    if (!existsSync(binary)) {
      attempts.push(`${pkg}: installed, but ${EXE} is missing at ${binary}`);
      continue;
    }

    run(binary);
    return;
  }

  fail(plan, attempts);
}

main();
