"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

/**
 * 플랫폼별 npm 실행 파일명을 반환합니다.
 *
 * @returns {string}
 */
function npmCommand() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

/**
 * 플랫폼별 npx 실행 파일명을 반환합니다.
 *
 * @returns {string}
 */
function npxCommand() {
  return process.platform === "win32" ? "npx.cmd" : "npx";
}

/**
 * 외부 명령을 실행하고 실패 시 즉시 예외를 던집니다.
 *
 * @param {string} command 실행 파일
 * @param {string[]} args 인자 배열
 * @param {string | undefined} cwd 작업 디렉터리
 */
function run(command, args, cwd) {
  const printable = [command, ...args].join(" ");
  console.log(`[run] ${printable}`);

  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32"
  });

  if (result.error) {
    throw result.error;
  }

  if (typeof result.status === "number" && result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${printable}`);
  }
}

/**
 * 빌드용 임시 디렉터리를 비우고 다시 생성합니다.
 *
 * @param {string} dirPath 디렉터리 경로
 */
function cleanDir(dirPath) {
  fs.rmSync(dirPath, { recursive: true, force: true });
  fs.mkdirSync(dirPath, { recursive: true });
}

/**
 * Node MCP 서버 소스를 스테이징 디렉터리로 복사합니다.
 *
 * @param {string} repoRoot 저장소 루트
 * @param {string} stageDir 스테이징 디렉터리
 */
function copyServerSources(repoRoot, stageDir) {
  const srcRoot = path.join(repoRoot, "node_src");
  const dstRoot = path.join(stageDir, "server");

  if (!fs.existsSync(srcRoot)) {
    throw new Error(`Source directory not found: ${srcRoot}`);
  }

  fs.cpSync(srcRoot, dstRoot, {
    recursive: true,
    force: true,
    filter: (sourcePath) => {
      const normalized = sourcePath.replace(/\\/g, "/");
      return !normalized.includes("/node_modules/");
    }
  });
}

/**
 * README/LICENSE 문서를 번들 루트에 복사합니다.
 *
 * @param {string} repoRoot 저장소 루트
 * @param {string} stageDir 스테이징 디렉터리
 */
function copyBundleDocs(repoRoot, stageDir) {
  for (const docName of ["README.md", "LICENSE"]) {
    const src = path.join(repoRoot, docName);
    const dst = path.join(stageDir, docName);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
    }
  }
}

/**
 * Node 런타임 의존성을 스테이징 서버 디렉터리에 설치합니다.
 *
 * @param {string} serverDir 스테이징의 server 디렉터리
 */
function installServerDependencies(serverDir) {
  const lockPath = path.join(serverDir, "package-lock.json");
  if (fs.existsSync(lockPath)) {
    run(npmCommand(), ["ci", "--omit=dev"], serverDir);
  } else {
    run(npmCommand(), ["install", "--omit=dev"], serverDir);
  }
}

/**
 * manifest 템플릿을 읽어 JSON 유효성을 확인하고 스테이징에 기록합니다.
 *
 * @param {string} manifestTemplate 템플릿 경로
 * @param {string} stageDir 스테이징 디렉터리
 * @returns {string} 생성된 manifest.json 경로
 */
function writeManifest(manifestTemplate, stageDir) {
  const raw = fs.readFileSync(manifestTemplate, "utf-8");
  const normalized = raw.replace(/^\uFEFF/, "");
  const parsed = JSON.parse(normalized);
  const manifestPath = path.join(stageDir, "manifest.json");
  fs.writeFileSync(manifestPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf-8");
  return manifestPath;
}

/**
 * mcpb CLI로 manifest를 검증합니다.
 *
 * @param {string} manifestPath 검증 대상 manifest 경로
 * @param {string} mcpbVersion 사용할 mcpb 버전
 */
function runMcpbValidate(manifestPath, mcpbVersion) {
  run(npxCommand(), ["--yes", `@anthropic-ai/mcpb@${mcpbVersion}`, "validate", manifestPath]);
}

/**
 * mcpb 파일을 패키징합니다.
 *
 * @param {string} stageDir 스테이징 디렉터리
 * @param {string} outputPath 출력 .mcpb 경로
 * @param {string} mcpbVersion 사용할 mcpb 버전
 */
function runMcpbPack(stageDir, outputPath, mcpbVersion) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  run(npxCommand(), ["--yes", `@anthropic-ai/mcpb@${mcpbVersion}`, "pack", stageDir, outputPath]);
}

/**
 * CLI 인자를 파싱합니다.
 *
 * @returns {{
 *   manifestTemplate: string,
 *   stageDir: string,
 *   output: string,
 *   mcpbVersion: string,
 *   skipInstall: boolean,
 *   skipPack: boolean
 * }}
 */
function parseArgs() {
  const options = {
    manifestTemplate: "mcpb/manifest.windows-node.json",
    stageDir: "build/mcpb/amadeus-flight-mcp-win-node",
    output: "dist/amadeus-flight-mcp-win-node.mcpb",
    mcpbVersion: "2.1.2",
    skipInstall: false,
    skipPack: false
  };

  const args = process.argv.slice(2);

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];

    if (arg === "--skip-install") {
      options.skipInstall = true;
      continue;
    }
    if (arg === "--skip-pack") {
      options.skipPack = true;
      continue;
    }

    const [key, inlineValue] = arg.split("=", 2);
    const needsValue = ["--manifest-template", "--stage-dir", "--output", "--mcpb-version"].includes(key);
    if (!needsValue) {
      throw new Error(`Unknown argument: ${arg}`);
    }

    const value = inlineValue ?? args[i + 1];
    if (!value) {
      throw new Error(`Missing value for ${key}`);
    }
    if (inlineValue === undefined) {
      i += 1;
    }

    if (key === "--manifest-template") {
      options.manifestTemplate = value;
    } else if (key === "--stage-dir") {
      options.stageDir = value;
    } else if (key === "--output") {
      options.output = value;
    } else if (key === "--mcpb-version") {
      options.mcpbVersion = value;
    }
  }

  return options;
}

/**
 * 전체 빌드 파이프라인을 수행합니다.
 */
function main() {
  const args = parseArgs();
  const repoRoot = path.resolve(__dirname, "..");
  const stageDir = path.resolve(repoRoot, args.stageDir);
  const outputPath = path.resolve(repoRoot, args.output);
  const manifestTemplate = path.resolve(repoRoot, args.manifestTemplate);

  if (!fs.existsSync(manifestTemplate)) {
    throw new Error(`Manifest template not found: ${manifestTemplate}`);
  }

  cleanDir(stageDir);
  copyServerSources(repoRoot, stageDir);
  copyBundleDocs(repoRoot, stageDir);

  if (!args.skipInstall) {
    installServerDependencies(path.join(stageDir, "server"));
  }

  const manifestPath = writeManifest(manifestTemplate, stageDir);
  runMcpbValidate(manifestPath, args.mcpbVersion);

  if (!args.skipPack) {
    runMcpbPack(stageDir, outputPath, args.mcpbVersion);
    console.log(`[done] Created: ${outputPath}`);
  } else {
    console.log("[done] Staging and validation completed. Pack step skipped.");
  }
}

try {
  main();
} catch (error) {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error(message);
  process.exit(1);
}
