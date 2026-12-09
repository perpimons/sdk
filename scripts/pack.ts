#!/usr/bin/env bun
// Builds the four packages to JavaScript with type declarations and stages each for npm in .pack/<package>, with
// workspace dependencies pinned to the release version. It then installs the packed tarballs into a scratch project
// and loads them under Node, so every release has run outside Bun before it is published.
//   bun scripts/pack.ts [--tag vX.Y.Z]
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGES = ["core", "hl", "sdk", "mcp"] as const;
const OUT = ".pack";

function run(cmd: string[], cwd = ".") {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed in ${cwd}:\n${p.stderr}${p.stdout}`);
  return p.stdout.toString();
}

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const version: string = read("package.json").version;
const flag = process.argv.indexOf("--tag");
if (flag !== -1 && process.argv[flag + 1] !== `v${version}`) {
  throw new Error(`Tag ${process.argv[flag + 1]} does not match the release version v${version} in package.json.`);
}

const pin = (deps: Record<string, string> = {}) =>
  Object.fromEntries(Object.entries(deps).map(([name, range]) => [name, range.startsWith("workspace:") ? version : range]));

rmSync(OUT, { recursive: true, force: true });
run(["bunx", "tsc", "-p", "tsconfig.build.json"]);

const tarballs: string[] = [];
for (const name of PACKAGES) {
  const src = read(`packages/${name}/package.json`);
  if (src.version !== version) throw new Error(`packages/${name} is at ${src.version}; the release is ${version}.`);
  const dir = join(OUT, name);
  cpSync(join(OUT, "build", name, "src"), join(dir, "dist"), { recursive: true });
  cpSync(`packages/${name}/README.md`, join(dir, "README.md"));
  cpSync("LICENSE", join(dir, "LICENSE"));

  const bin = src.bin && Object.fromEntries(
    Object.entries(src.bin as Record<string, string>).map(([cmd, path]) => [cmd, path.replace(/^\.\/src\/(.+)\.ts$/, "./dist/$1.js")]),
  );
  for (const path of Object.values(bin ?? {})) {
    // Source entry points run under Bun; the published ones run under Node.
    const file = join(dir, path);
    writeFileSync(file, readFileSync(file, "utf8").replace(/^#!.*\n/, "#!/usr/bin/env node\n"));
    chmodSync(file, 0o755);
  }

  const manifest = {
    name: src.name,
    version,
    description: src.description,
    license: src.license,
    homepage: src.homepage,
    repository: src.repository,
    bugs: src.bugs,
    type: "module",
    exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
    types: "./dist/index.d.ts",
    ...(bin && { bin }),
    files: ["dist"],
    engines: { node: ">=22" },
    dependencies: pin(src.dependencies),
    publishConfig: { access: "public" },
  };
  writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const [packed] = JSON.parse(run(["npm", "pack", "--json", "--pack-destination", ".."], dir));
  tarballs.push(packed.filename);
  console.log(`${manifest.name}@${version}: ${packed.entryCount} files, ${(packed.size / 1024).toFixed(1)} kB`);
}

const check = join(OUT, "check");
mkdirSync(check);
writeFileSync(join(check, "package.json"), JSON.stringify({ private: true, type: "module" }));
cpSync("scripts/pack-check.mjs", join(check, "check.mjs"));
run(["npm", "install", "--no-audit", "--no-fund", "--ignore-scripts", ...tarballs.map((t) => join("..", t))], check);
process.stdout.write(run(["node", "check.mjs"], check));
