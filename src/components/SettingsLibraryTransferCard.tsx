/**
 * [INPUT]: depends on nsh primitives (Picker, signal, Text, View), sipApi, appStore (notify, loadHighlights, loadBootstrap), Icons, SipButton
 * [OUTPUT]: exports SettingsLibraryTransferCard — Picker-First universal read-it-later importer (16 formats auto-detected) and sovereign full-library ZIP exporter
 * [POS]: Settings card mounted inside SettingsFeedsPanel right beneath OPML import/export
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Picker, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { bootstrapApp, loadHighlights, notify } from "../store/appStore";
import { Archive, Check, Download, FolderOpen, Ico, Upload } from "./Icons";
import { SipButton } from "./SipButton";

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsLibraryTransferCard() {
  const picking = signal(false);
  const importing = signal(false);
  const pendingFile = signal<{ fileName: string; base64: string } | null>(null);
  const preview = signal<{
    fileName: string;
    formatLabel: string;
    estimatedArticles: number;
    estimatedHighlights: number;
    sampleTitles: string[];
  } | null>(null);
  const importResult = signal<{
    formatLabel: string;
    articlesAdded: number;
    articlesSkipped: number;
    highlightsAdded: number;
    highlightsSkipped: number;
    matchedBooks: string[];
    matchedArticles: string[];
  } | null>(null);
  const importError = signal<string | null>(null);

  const includeOfflineHtml = signal(true);
  const exportingZip = signal(false);
  const exportResult = signal<{
    path: string;
    fileName: string;
    bytes: number;
    articlesCount: number;
    highlightsCount: number;
    htmlCount: number;
  } | null>(null);
  const exportError = signal<string | null>(null);

  async function handlePickImportFile() {
    if (picking() || importing()) return;
    picking.set(true);
    importError.set(null);
    importResult.set(null);
    preview.set(null);
    try {
      const picked = await Picker.pickFiles({
        multiple: false,
        maxSize: 50 * 1024 * 1024,
        filters: [
          {
            name: "稍后阅读与划线导出文件",
            extensions: ["csv", "json", "html", "htm", "txt", "zip"],
          },
        ],
      }).catch(() => []);
      const first = picked[0];
      if (!first || first.status !== "read" || !first.file) return;
      const buf = await first.file.arrayBuffer();
      const base64 = uint8ToBase64(new Uint8Array(buf));
      const payload = { fileName: first.file.name || "import.txt", base64 };
      const res = await sipApi.previewLibraryImport(payload);
      pendingFile.set(payload);
      preview.set({
        fileName: res.fileName,
        formatLabel: res.formatLabel,
        estimatedArticles: res.estimatedArticles,
        estimatedHighlights: res.estimatedHighlights,
        sampleTitles: res.sampleTitles,
      });
    } catch (e) {
      importError.set(String(e));
    } finally {
      picking.set(false);
    }
  }

  async function handleConfirmImport() {
    const file = pendingFile();
    if (!file || importing()) return;
    importing.set(true);
    importError.set(null);
    try {
      const res = await sipApi.runLibraryImport(file);
      importResult.set({
        formatLabel: res.formatLabel,
        articlesAdded: res.articlesAdded,
        articlesSkipped: res.articlesSkipped,
        highlightsAdded: res.highlightsAdded,
        highlightsSkipped: res.highlightsSkipped,
        matchedBooks: res.matchedBooks,
        matchedArticles: res.matchedArticles,
      });
      pendingFile.set(null);
      preview.set(null);
      await Promise.allSettled([bootstrapApp(), loadHighlights()]);
      notify(`已完成 ${res.formatLabel} 导入`);
    } catch (e) {
      importError.set(String(e));
    } finally {
      importing.set(false);
    }
  }

  async function handleExportZip() {
    if (exportingZip()) return;
    exportingZip.set(true);
    exportError.set(null);
    exportResult.set(null);
    try {
      const res = await sipApi.exportFullLibraryZip({
        includeOfflineHtml: includeOfflineHtml(),
      });
      exportResult.set({
        path: res.path,
        fileName: res.fileName,
        bytes: res.bytes,
        articlesCount: res.articlesCount,
        highlightsCount: res.highlightsCount,
        htmlCount: res.htmlCount,
      });
      notify(`已导出全库备份：${res.fileName}`);
    } catch (e) {
      exportError.set(String(e));
    } finally {
      exportingZip.set(false);
    }
  }

  return (
    <View class="rounded-xl border border-border bg-card p-4 gap-4">
      {/* Section 1: Universal Read-It-Later Importer */}
      <View class="gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-1 min-w-0 gap-0.5">
            <Text class="text-[13px] font-semibold text-foreground">
              稍后阅读与划线迁移导入
            </Text>
            <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
              自动识别 Pocket、Instapaper、Readwise、Omnivore、Matter、Raindrop、GoodLinks、Wallabag、Texthyper、浏览器书签、Kindle 剪贴 / 笔记 HTML 及纯链接列表。
            </Text>
          </View>
          <SipButton
            size="xs"
            variant="secondary"
            icon={Upload}
            label="选择导出文件…"
            loading={picking}
            loadingLabel="识别中…"
            disabled={importing}
            onPress={() => void handlePickImportFile()}
          />
        </View>

        <If when={preview()}>
          {(p) => (
            <View class="rounded-lg bg-muted/60 border border-border p-3 gap-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[12px] font-medium text-foreground">
                  已识别为：{p().formatLabel}
                </Text>
                <Text class="text-[11px] text-muted-foreground">{p().fileName}</Text>
              </View>
              <Text class="text-[11.5px] text-muted-foreground">
                预计 {p().estimatedArticles} 篇文章 · {p().estimatedHighlights} 条划线笔记
              </Text>
              <If when={p().sampleTitles.length > 0}>
                <Text class="text-[11px] text-muted-foreground line-clamp-2">
                  示例：{p().sampleTitles.join(" / ")}
                </Text>
              </If>
              <View class="flex-row items-center justify-end gap-2 pt-0.5">
                <SipButton
                  size="xs"
                  variant="ghost"
                  label="取消"
                  disabled={importing}
                  onPress={() => {
                    pendingFile.set(null);
                    preview.set(null);
                  }}
                />
                <SipButton
                  size="xs"
                  variant="primary"
                  icon={Upload}
                  label="确认导入"
                  loading={importing}
                  loadingLabel="导入中…"
                  onPress={() => void handleConfirmImport()}
                />
              </View>
            </View>
          )}
        </If>

        <If when={importResult()}>
          {(r) => (
            <View class="rounded-lg bg-[#F0FDF4] dark:bg-[#13261B] border border-[#BBF7D0] dark:border-[#214D34] p-2.5 gap-1">
              <View class="flex-row items-center gap-1.5">
                <Ico icon={Check} size={13} class="text-[#15803D] dark:text-[#4ADE80]" />
                <Text class="text-[12px] font-medium text-[#166534] dark:text-[#BBF7D0]">
                  {r().formatLabel} 导入完成
                </Text>
              </View>
              <Text class="text-[11.5px] text-[#15803D] dark:text-[#86EFAC]">
                新增文章 {r().articlesAdded}（跳过重复 {r().articlesSkipped}）· 新增划线 {r().highlightsAdded}（跳过重复 {r().highlightsSkipped}）
              </Text>
              <If when={r().matchedArticles.length > 0}>
                <Text class="text-[11px] text-[#15803D] dark:text-[#86EFAC]">
                  已回流匹配文章：{r().matchedArticles.slice(0, 5).join("、")}
                </Text>
              </If>
            </View>
          )}
        </If>

        <If when={Boolean(importError())}>
          <View class="rounded-lg bg-[#FEF2F2] dark:bg-[#2C1819] border border-[#FECACA] dark:border-[#5B2628] px-3 py-2">
            <Text class="text-[11.5px] text-[#B91C1C] dark:text-[#FCA5A5]">{importError()}</Text>
          </View>
        </If>
      </View>

      <View class="border-t border-border" />

      {/* Section 2: Sovereign Full-Library ZIP Export */}
      <View class="gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-1 min-w-0 gap-0.5">
            <View class="flex-row items-center gap-1.5">
              <Ico icon={Archive} size={13} class="text-muted-foreground" />
              <Text class="text-[13px] font-semibold text-foreground">
                全库主权备份导出（ZIP）
              </Text>
            </View>
            <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
              一键打包全部文章与划线：含 JSON、Pocket/Readwise 兼容 CSV、Markdown、浏览器书签 HTML 及独立离线文章 HTML。
            </Text>
          </View>
          <SipButton
            size="xs"
            variant="secondary"
            icon={Download}
            label="导出全库 ZIP"
            loading={exportingZip}
            loadingLabel="打包导出中…"
            onPress={() => void handleExportZip()}
          />
        </View>

        <View
          onPress={() => includeOfflineHtml.update((v) => !v)}
          role="checkbox"
          accessibilityState={{ checked: includeOfflineHtml() }}
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-2 self-start rounded-md px-1.5 py-1 hover:bg-muted/60 active:opacity-75"
        >
          <View
            class={
              includeOfflineHtml()
                ? "h-3.5 w-3.5 rounded items-center justify-center bg-[#C2410C]"
                : "h-3.5 w-3.5 rounded items-center justify-center border border-border bg-background"
            }
          >
            <If when={includeOfflineHtml()}>
              <Ico icon={Check} size={10} class="text-white" />
            </If>
          </View>
          <Text class="text-[11.5px] text-muted-foreground">
            包含独立离线文章 HTML 快照
          </Text>
        </View>

        <If when={exportResult()}>
          {(res) => (
            <View class="rounded-lg bg-[#F0FDF4] dark:bg-[#13261B] border border-[#BBF7D0] dark:border-[#214D34] p-2.5 gap-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[12px] font-medium text-[#166534] dark:text-[#BBF7D0] line-clamp-1">
                  ✓ 已导出 {res().fileName}
                </Text>
                <Text class="text-[11px] text-[#15803D] dark:text-[#86EFAC] shrink-0">
                  {formatBytes(res().bytes)}
                </Text>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[11px] text-[#15803D] dark:text-[#86EFAC]">
                  {res().articlesCount} 篇文章 · {res().highlightsCount} 条划线 · {res().htmlCount} 份离线 HTML
                </Text>
                <SipButton
                  size="xs"
                  variant="secondary"
                  icon={FolderOpen}
                  label="在 Finder 中显示"
                  onPress={() => void sipApi.revealPath(res().path)}
                />
              </View>
            </View>
          )}
        </If>

        <If when={Boolean(exportError())}>
          <View class="rounded-lg bg-[#FEF2F2] dark:bg-[#2C1819] border border-[#FECACA] dark:border-[#5B2628] px-3 py-2">
            <Text class="text-[11.5px] text-[#B91C1C] dark:text-[#FCA5A5]">{exportError()}</Text>
          </View>
        </If>
      </View>
    </View>
  );
}
