// Build only the existing frontend for the experimental Python server.
// The temporary project excludes all Next API routes; backend functionality must
// be provided separately and is NOT implied by a successful frontend build.
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve, join, relative, sep } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const stage = join(root, ".cache", "h1-static-build");
const destination = join(root, "python_port", "static");
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const file of ["package.json", "tsconfig.json", "postcss.config.mjs"]) cpSync(join(root, file), join(stage, file));
cpSync(join(root, "public"), join(stage, "public"), { recursive: true });
cpSync(join(root, "src"), join(stage, "src"), {
  recursive: true,
  filter(source) {
    const path = relative(join(root, "src"), source).split(sep).join("/");
    return path !== "app/api" && !path.startsWith("app/api/") && path !== "app/sub" && !path.startsWith("app/sub/");
  },
});
symlinkSync(join(root, "node_modules"), join(stage, "node_modules"), "dir");
writeFileSync(join(stage, "next.config.mjs"), 'export default { output: "export", images: { unoptimized: true } };\n');
const result = spawnSync(process.execPath, [join(root, "node_modules", "next", "dist", "bin", "next"), "build"], {
  cwd: stage, stdio: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
});
if (result.status !== 0) process.exit(result.status ?? 1);
rmSync(destination, { recursive: true, force: true });
cpSync(join(stage, "out"), destination, { recursive: true });
console.log("Static frontend written to python_port/static. This is NOT a complete VPN service.");
