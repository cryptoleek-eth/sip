/**
 * [INPUT]: 相邻的 qiaomu-reader 源码、依赖和 Sip 阅读器入口。
 * [OUTPUT]: 离线阅读页面、脚本、样式和 Kindle 转换器。校验阅读脚本语法。
 * [POS]: 只在更新阅读引擎时运行。普通构建使用已提交的产物。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Script } from "node:vm";
import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { createPdfjsPatchPlugin } from "./pdfjs-patch-plugin.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const qiaomuReaderRoot = path.resolve(repoRoot, "..", "qiaomu-reader");
const qiaomuNodeModules = path.join(qiaomuReaderRoot, "node_modules");
const requireFromQiaomu = createRequire(path.join(qiaomuReaderRoot, "package.json"));
const esbuild = requireFromQiaomu("esbuild");

const outDir = path.join(repoRoot, "ext", "sip-native", "assets", "book-engine");
fs.mkdirSync(outDir, { recursive: true });

// Build main offline Book Engine bundle (Foliate + PDF.js + CMaps/WASM + Marked + Bridge)
await esbuild.build({
  entryPoints: [path.join(__dirname, "src", "sip-book-engine.js")],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: ["safari16", "chrome118"],
  minify: true,
  outfile: path.join(outDir, "book-engine.js"),
  nodePaths: [qiaomuNodeModules],
  plugins: [createPdfjsPatchPlugin()],
  define: {
    "process.env.NODE_ENV": '"production"',
  },
  logLevel: "info",
});

// Build standalone offline Kindle EPUB -> AZW3 converter (from qiaomu-reader)
await esbuild.build({
  entryPoints: [path.join(qiaomuReaderRoot, "src", "kindle-converter-worker.js")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: ["node20"],
  minify: true,
  alias: {
    setimmediate: path.join(qiaomuReaderRoot, "src", "kindle-zip-scheduler.js"),
    immediate: path.join(qiaomuReaderRoot, "src", "kindle-zip-scheduler.js"),
  },
  outfile: path.join(outDir, "kindle-converter.cjs"),
  nodePaths: [qiaomuNodeModules],
  logLevel: "info",
});

fs.copyFileSync(path.join(__dirname, "src", "index.html"), path.join(outDir, "index.html"));
fs.copyFileSync(path.join(__dirname, "src", "book-engine.css"), path.join(outDir, "book-engine.css"));

// 脚本包含二进制字典。只解析，不在构建进程执行阅读器。
const enginePath = path.join(outDir, "book-engine.js");
new Script(fs.readFileSync(enginePath, "utf8"), { filename: enginePath });
const stat = fs.statSync(enginePath);
const kStat = fs.statSync(path.join(outDir, "kindle-converter.cjs"));
console.log(
  `Built book-engine.js (${(stat.size / 1024 / 1024).toFixed(2)} MB) + kindle-converter.cjs (${(kStat.size / 1024).toFixed(0)} KB)`
);
