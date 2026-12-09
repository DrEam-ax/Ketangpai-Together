/**
 * 把 dist/ 里的 APK 发到 GitHub Releases（仓库里不再存 APK）。
 *
 * 用法:
 *   node tools/release.mjs 0.9.2
 *   node tools/release.mjs 0.9.3 "修了 xxx；新增 yyy"
 *
 * 它做四件事：
 *   1. 从 git 的凭据管理器里取 token（借 `git credential fill`，不读任何硬编码密钥）
 *   2. 建 tag + Release（已存在就复用）
 *   3. 把 dist/ktp-signin-<版本>.apk 传成 asset（同名旧资产会先删掉，方便重发）
 *   4. 打印下载页地址
 *
 * 仓库里只留源码；APK 一律走 Release 资产，这样 clone 不会拉下十几 MB 的包。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const OWNER = "DrEam-ax";
const REPO = "Ketangpai-Together";
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;

const version = (process.argv[2] || "").trim();
// 撤版：node tools/release.mjs --delete 0.9.2  （坏版本撤下来，别让人下到）
const delMode = version === "--delete";
const target = delMode ? (process.argv[3] || "").trim() : version;
if (!/^\d+\.\d+\.\d+$/.test(target)) {
  console.error("用法:");
  console.error("  node tools/release.mjs <版本号，如 0.9.3> [更新说明]");
  console.error("  node tools/release.mjs --delete <版本号>   撤掉一个 Release");
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");
const apk = path.join(root, "dist", `ktp-signin-${target}.apk`);
if (!delMode && !existsSync(apk)) {
  console.error(`找不到 ${apk} —— 先把 APK 打进 dist/`);
  process.exit(1);
}

/** 从 git 的凭据管理器取 token（GitHub 走 HTTPS 时 password 就是 PAT）。 */
function tokenFromGit() {
  const out = execFileSync("git", ["credential", "fill"], {
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
  });
  const line = out
    .split(/\r?\n/)
    .find((l) => l.startsWith("password="));
  if (!line) throw new Error("git 凭据里没有 password（可能用的是 SSH 或没登录）");
  return line.slice("password=".length);
}

const token = tokenFromGit();
const headers = {
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "ktp-release-script",
};

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON（上传资产时可能返回空） */
  }
  if (!res.ok) {
    throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 300)}`);
  }
  return json;
}

const tag = `v${target}`;
const notes =
  process.argv[3] ||
  `课堂派签到 App ${target}\n\n下载下面的 apk 安装即可（Android 7.0+）。`;

// 撤版模式：直接删 Release（tag 留着不影响，latest 会自动落到上一个）
if (delMode) {
  const rel = await api("GET", `${API}/releases/tags/v${target}`);
  await api("DELETE", `${API}/releases/${rel.id}`);
  console.log(`已撤销 Release v${target}（id=${rel.id}）`);
  process.exit(0);
}
// 1) tag 和 release：已存在就复用
let release = null;
try {
  release = await api("GET", `${API}/releases/tags/${tag}`);
  console.log(`Release ${tag} 已存在，复用（id=${release.id}）`);
} catch {
  release = await api("POST", `${API}/releases`, {
    tag_name: tag,
    target_commitish: "main",
    name: tag,
    body: notes,
    draft: false,
    prerelease: false,
  });
  console.log(`已创建 Release ${tag}（id=${release.id}）`);
}

// 2) 同名资产先删（重发同一版本时不会出现两个同名文件）
const assets = release.assets || [];
for (const a of assets) {
  if (a.name === path.basename(apk)) {
    await api("DELETE", `${API}/releases/assets/${a.id}`);
    console.log(`删掉旧的同名资产 ${a.name}`);
  }
}

// 3) 上传 APK
const bytes = readFileSync(apk);
const uploadUrl = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(
  path.basename(apk),
)}`;
const up = await fetch(uploadUrl, {
  method: "POST",
  headers: {
    ...headers,
    "Content-Type": "application/vnd.android.package-archive",
  },
  body: bytes,
});
if (!up.ok) {
  throw new Error(`上传失败 ${up.status} ${(await up.text()).slice(0, 300)}`);
}
const asset = await up.json();
console.log(`已上传 ${asset.name}（${(asset.size / 1024 / 1024).toFixed(1)} MB）`);
console.log(`\n下载页: https://github.com/${OWNER}/${REPO}/releases/latest`);
