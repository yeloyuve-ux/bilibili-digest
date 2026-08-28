const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const path = require("node:path");

function findBashOnPath() {
  const result = spawnSync("where.exe", ["bash.exe"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) return null;
  return result.stdout.split(/\r?\n/).find(Boolean) || null;
}

function windowsBashCandidates(env) {
  const programFiles = [
    env.ProgramFiles,
    env.ProgramW6432,
    env["ProgramFiles(x86)"],
  ].filter(Boolean);
  return [...new Set(programFiles)].map((directory) =>
    path.join(directory, "Git", "bin", "bash.exe"),
  );
}

function resolveBash({
  platform = process.platform,
  env = process.env,
  findOnPath = findBashOnPath,
  exists = existsSync,
} = {}) {
  if (platform !== "win32") return "bash";

  const onPath = findOnPath();
  if (onPath) return onPath;

  const bundledGitBash = windowsBashCandidates(env).find(exists);
  if (bundledGitBash) return bundledGitBash;

  throw new Error(
    "Bash was not found. Install Git for Windows or add bash.exe to PATH.",
  );
}

function run(script, args) {
  const bash = resolveBash();
  const result = spawnSync(bash, [script, ...args], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (require.main === module) {
  const [script, ...args] = process.argv.slice(2);
  if (!script) {
    console.error("Usage: node scripts/run-bash.js <script> [arguments...]");
    process.exitCode = 2;
  } else {
    try {
      run(script, args);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { resolveBash, windowsBashCandidates };
