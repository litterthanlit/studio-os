// Plan the browser imports only. Unsupported package layouts stop before any install.
import { createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

const segment = "[a-z0-9][a-z0-9._-]*";
const registryName = new RegExp(`^(?:@${segment}/)?${segment}$`);

export function tarball({ name, version, integrity }) {
  if (
    typeof name !== "string" ||
    name.length > 214 ||
    !registryName.test(name) ||
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version) ||
    typeof integrity !== "string" ||
    !/^sha512-[a-zA-Z0-9+/]{86}==$/.test(integrity)
  ) {
    throw new Error(
      "Expected an exact registry package with SHA-512 integrity",
    );
  }
  return `https://registry.npmjs.org/${name}/-/${name.split("/").at(-1)}-${version}.tgz`;
}

export function verifyPackage(bytes, item) {
  if (
    "sha512-" + createHash("sha512").update(bytes).digest("base64") !==
    item.integrity
  )
    throw new Error("Package integrity mismatch for " + item.name);
}

export function resolvePackages(manager, lock, importer, roots) {
  const npm = manager === "npm";
  if (
    npm
      ? lock.lockfileVersion !== 3
      : manager !== "pnpm" || String(lock.lockfileVersion) !== "9.0"
  )
    throw new Error("Only npm lockfile v3 and pnpm lockfile v9 are supported");
  const owner = npm ? lock.packages[""] : lock.importers[importer];
  if (!owner) throw new Error("No package entry in the lockfile");
  const direct = { ...owner.devDependencies, ...owner.dependencies };
  const items = new Map();
  function visit(name, ref) {
    if (!registryName.test(name) || !ref)
      throw new Error("Missing locked dependency: " + name);
    const key = "node_modules/" + name;
    const version = npm
      ? lock.packages[key]?.version
      : String(ref).split("(")[0];
    const record = npm
      ? lock.packages[key]
      : lock.packages[name + "@" + version];
    const from = npm ? record : lock.snapshots[name + "@" + ref];
    if (
      !record ||
      !from ||
      record.link ||
      record.hasInstallScript ||
      record.os ||
      record.cpu ||
      record.resolution?.tarball ||
      record.resolution?.type ||
      (record.name && name !== record.name)
    )
      throw new Error("Unsupported dependency: " + name);
    const item = {
      name,
      version,
      integrity: npm ? record.integrity : record.resolution?.integrity,
    };
    const url = tarball(item);
    if (npm && record.resolved !== url)
      throw new Error("Non-registry resolution: " + name);
    const identity = npm ? version : ref;
    if (items.has(name)) {
      if (items.get(name).identity !== identity)
        throw new Error("Multiple locked variants of " + name);
      return;
    }
    if (items.size >= 256) throw new Error("Dependency limit exceeded");
    items.set(name, { identity, item });
    const dependencies = { ...from.dependencies };
    if (npm) {
      for (const [peer, range] of Object.entries(
        record.peerDependencies ?? {},
      )) {
        if (
          !record.peerDependenciesMeta?.[peer]?.optional ||
          lock.packages["node_modules/" + peer]
        )
          dependencies[peer] = range;
      }
    }
    for (const [child, childRef] of Object.entries(dependencies)) {
      if (npm && lock.packages[key + "/node_modules/" + child])
        throw new Error("Nested resolution is unsupported: " + child);
      visit(child, childRef);
    }
  }
  for (const name of roots)
    visit(name, npm ? direct[name] : direct[name]?.version);
  return [...items.values()]
    .map(({ item }) => item)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function readPlan(repo, packageRoot, roots) {
  const pkg = path.join(repo, packageRoot);
  const npmFile = path.join(pkg, "package-lock.json");
  const pnpmFile = path.join(repo, "pnpm-lock.yaml");
  const npm = existsSync(npmFile);
  if (npm === existsSync(pnpmFile))
    throw new Error("Expected one unambiguous supported lockfile");
  const bytes = readFileSync(npm ? npmFile : pnpmFile);
  if (bytes.length > 8 * 1024 * 1024)
    throw new Error("Lockfile exceeds the preview limit");
  const lock = npm
    ? JSON.parse(bytes)
    : yaml.load(bytes.toString(), { schema: yaml.JSON_SCHEMA });
  const manager = npm ? "npm" : "pnpm";
  const importer = packageRoot || ".";
  const manifest = JSON.parse(
    readFileSync(path.join(pkg, "package.json"), "utf8"),
  );
  const declared = { ...manifest.devDependencies, ...manifest.dependencies };
  const owner = npm ? lock.packages?.[""] : lock.importers?.[importer];
  const refs = { ...owner?.devDependencies, ...owner?.dependencies };
  for (const name of roots) {
    if (
      !declared[name] ||
      declared[name] !== (npm ? refs[name] : refs[name]?.specifier)
    )
      throw new Error("Missing or stale direct dependency: " + name);
  }
  return {
    manager,
    importer,
    lockSha256: createHash("sha256").update(bytes).digest("hex"),
    roots,
    packages: resolvePackages(manager, lock, importer, roots),
  };
}
