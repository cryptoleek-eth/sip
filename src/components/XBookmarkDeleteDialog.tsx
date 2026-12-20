/**
 * [INPUT]: depends on signal/Text/View from "nsh", SipDialog, SipButton, Icons, xBookmarks store, appStore (notify, articles, activeArticle, selectedArticleId, openArticle)
 * [OUTPUT]: exports XBookmarkDeleteDialog custom two-mode deletion dialog (local tombstone remove vs also unbookmark on X)
 * [POS]: Mounted inside SipShell whenever xDeleteDialogTarget() is non-null
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import {
  activeArticle,
  articles,
  notify,
  openArticle,
  selectedArticleId,
} from "../store/appStore";
import { refreshXStatus, xDeleteDialogTarget } from "../store/xBookmarks";
import { Bookmark, ExternalLink, Ico, Trash2 } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function XBookmarkDeleteDialog() {
  const deletingMode = signal<"local" | "remote" | null>(null);

  async function runDelete(alsoUnbookmarkRemote: boolean) {
    const target = xDeleteDialogTarget();
    if (!target || deletingMode()) return;
    deletingMode.set(alsoUnbookmarkRemote ? "remote" : "local");
    try {
      const res = await sipApi.deleteXBookmark(target.id, alsoUnbookmarkRemote);
      const list = articles();
      const idx = list.findIndex((a) => a.id === target.id);
      const nextList = list.filter((a) => a.id !== target.id);
      articles.set(nextList);

      if (selectedArticleId() === target.id) {
        const nextPick = nextList[idx] ?? nextList[idx - 1] ?? null;
        if (nextPick) {
          void openArticle(nextPick.id);
        } else {
          selectedArticleId.set(null);
          activeArticle.set(null);
        }
      }

      xDeleteDialogTarget.set(null);
      void refreshXStatus(false);
      notify(res.message || "已删除该条 X 书签");
    } catch (e) {
      notify(`删除失败：${String(e)}`, "error");
    } finally {
      deletingMode.set(null);
    }
  }

  return (
    <If when={Boolean(xDeleteDialogTarget())}>
      <SipDialog
        open={() => Boolean(xDeleteDialogTarget())}
        closeDisabled={() => deletingMode() !== null}
        onClose={() => {
          if (!deletingMode()) xDeleteDialogTarget.set(null);
        }}
        title="移除这条 X 书签"
        subtitle="选择仅从 Sip 移除，或同步取消 X 端书签"
        size="sm"
        bodyClass="px-5 py-4 gap-3"
        footerLeft={
          <SipButton
            label="取消"
            variant="ghost"
            disabled={() => deletingMode() !== null}
            onPress={() => xDeleteDialogTarget.set(null)}
          />
        }
        footerRight={
          <>
            <SipButton
              testID="x-delete-local-btn"
              label="仅从 Sip 移除"
              icon={Trash2}
              variant="secondary"
              loading={() => deletingMode() === "local"}
              loadingLabel="移除中…"
              disabled={() => deletingMode() !== null}
              onPress={() => void runDelete(false)}
            />
            <SipButton
              testID="x-delete-remote-btn"
              label="同时取消 X 书签"
              icon={ExternalLink}
              variant="primary"
              loading={() => deletingMode() === "remote"}
              loadingLabel="同步取消中…"
              disabled={() => deletingMode() !== null}
              onPress={() => void runDelete(true)}
            />
          </>
        }
      >
          <View class="rounded-xl border border-border bg-card p-3.5 gap-1">
            <View class="flex-row items-center gap-1.5">
              <Ico icon={Bookmark} size={12} class="text-muted-foreground" />
              <Text class="text-[11px] font-medium text-muted-foreground">
                {xDeleteDialogTarget()?.sourceName || "X 书签"}
              </Text>
            </View>
            <Text class="text-[13px] font-medium text-foreground line-clamp-2">
              {xDeleteDialogTarget()?.title}
            </Text>
          </View>

          <View class="gap-1.5 px-0.5">
            <Text class="text-[11.5px] leading-[18px] text-muted-foreground">
              • 仅从 Sip 移除：写入本机忽略列表，保留 X 原书签，后续增量同步不会再次导入（可在「设置 → X 书签」中恢复）。
            </Text>
            <Text class="text-[11.5px] leading-[18px] text-muted-foreground">
              • 同时取消 X 书签：若已在 Sip「设置 → X 书签」登录 X 账号或配置 X API v2，将立即同步取消 X 端书签；否则保留待取消队列。
            </Text>
          </View>
      </SipDialog>
    </If>
  );
}
