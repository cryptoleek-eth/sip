/**
 * [INPUT]: appStore 提供栏目开关与明暗/主题切换函数。SidebarSubscriptions 承担「订阅」区（跨模态分组、四维排序、拖拽重排、来源分支与多本地 Obsidian 文件夹）。SIP_THEMES 提供五套主题快捷菜单。SipTooltip 提供折叠导航栏与顶部/底部图标的自定义提示。
 * [OUTPUT]: 探索发现和电子书架分列两组。电子书架隐藏角标。Sidebar 提供每日阅读、3 项聚合书房（电子书架/收藏/知识本）、订阅区委托及左下角设置/明暗切换。语言决定字标。
 * [POS]: SipShell 左栏。书架接收文件拖入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT, SIP_BACKDROP, SIP_LAYOUT, SIP_THEMES } from "../utils/tokens";
import { colorScheme, computed, locale, Scroll, signal, Text, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import {
  activeChannel,
  activeColorMode,
  activeTasks,
  activeThemeId,
  availableUpdate,
  commandOpen,
  highlights,
  openDiscoverPage,
  openKnowledgeHub,
  openSavedHub,
  openSettingsPage,
  selectChannel,
  setAppColorMode,
  setAppTheme,
  sidebarCollapsed,
  sidebarWidth,
  sipSettings,
  settingsSection,
  toggleAppColorMode,
  vocabBook,
} from "../store/appStore";
import {
  calibreModalOpen,
  importBooksViaPicker,
  importDroppedBookUris,
  openBookReader,
  openBookshelf,
  readingBooks,
  restoreStarterLibrary,
} from "../store/bookStore";
import { xBookmarkCount } from "../store/xBookmarks";
import { restartToApplyUpdate, updaterState } from "../store/updater";
import {
  failedActivityCount,
  openActivityCenter,
  runningActivityCount,
} from "../store/activity";
import { SipSpinner } from "./SipArt";
import {
  BookMarked,
  BookOpen,
  Bookmark,
  CommandIcon,
  Compass,
  Folder,
  Ico,
  Inbox,
  MessageCircle,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Shuffle,
  Sun,
  Tv,
} from "./Icons";
import { resolveFontFamily } from "../utils/fonts";
import { resolvedUiLocale, t } from "../utils/i18n";
import type { KubaiIconName } from "../utils/kubaiIconsData";
import { KubaiIcon } from "./KubaiIcon";
import { SidebarSubscriptions } from "./SidebarSubscriptions";
import { SipBrewLogo } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

export function Sidebar() {
  const personalTreeOpen = signal(false);
  const booksTreeOpen = signal(false);
  const bookFileDragOver = signal(false);
  const themeBtnHovered = signal(false);

  const runningGlobalTask = computed(
    () =>
      activeChannel().mode !== "settings"
        ? activeTasks().find((t) => !t.done && t.kind === "model") ?? null
        : null
  );
  const dueVocabCount = computed(() => vocabBook()?.stats.dueCount ?? 0);

  function NavRow(props: {
    testID?: string;
    label: string | (() => string);
    icon: string;
    kubai?: KubaiIconName | (() => KubaiIconName);
    active: () => boolean;
    badge?: () => string;
    accentBadge?: boolean;
    indent?: number;
    onContextMenu?: (e: { pagePosition: { x: number; y: number } }) => void;
    onPress: () => void;
  }) {
    const hovered = signal(false);
    return (
      <View
        testID={props.testID}
        onPress={props.onPress}
        onContextMenu={props.onContextMenu}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        role="button"
        style={{
          minHeight: 31,
          paddingLeft: 10 + (props.indent ?? 0) * 12,
          cursor: "pointer",
        }}
        class={
          props.active()
            ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-muted border border-transparent pr-2.5 py-1"
            : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2.5 py-1 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
        }
      >
        <View class="flex-row items-center gap-2 flex-1 min-w-0">
          <View style={{ flexShrink: 0, width: 15, height: 15 }} class="items-center justify-center">
            <If
              when={Boolean(props.kubai)}
              else={
                <Ico
                  icon={props.icon}
                  size={14}
                  class={props.active() ? SIP_ACCENT.text : "text-muted-foreground"}
                />
              }
            >
              <KubaiIcon
                name={props.kubai!}
                size={15}
                active={props.active}
                hovered={hovered}
              />
            </If>
          </View>
          <Text
            class={
              props.active()
                ? "line-clamp-1 text-[13px] leading-[20px] font-medium text-foreground flex-1 min-w-0"
                : "line-clamp-1 text-[13px] leading-[20px] font-medium text-muted-foreground flex-1 min-w-0"
            }
          >
            {typeof props.label === "function" ? props.label() : props.label}
          </Text>
        </View>
        <If when={props.badge && props.badge() !== ""}>
          <View
            style={{ flexShrink: 0 }}
            class={
              props.accentBadge
                ? "rounded-full bg-sip-dot/12 px-1.5 py-0.5"
                : "px-0.5"
            }
          >
            <Text
              class={
                props.accentBadge
                  ? "text-[10px] font-semibold text-sip-accent"
                  : "text-[11px] text-muted-foreground"
              }
            >
              {props.badge?.()}
            </Text>
          </View>
        </If>
      </View>
    );
  }

  function RailIconBtn(props: {
    icon: string;
    kubai?: KubaiIconName | (() => KubaiIconName);
    label: string;
    shortcut?: string;
    active: () => boolean;
    onPress: () => void;
    onContextMenu?: (e: { pagePosition: { x: number; y: number } }) => void;
    testID?: string;
  }) {
    const hovered = signal(false);
    return (
      <View
        testID={props.testID}
        onPress={props.onPress}
        onContextMenu={props.onContextMenu}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        role="button"
        tooltip={<SipTooltip label={props.label} shortcut={props.shortcut} placement="right" />}
        style={{ width: 36, height: 36, cursor: "pointer" }}
        class={
          props.active()
            ? "rounded-xl bg-card border border-border items-center justify-center shadow-sm"
            : "rounded-xl border border-transparent hover:bg-accent active:opacity-75 items-center justify-center"
        }
      >
        <If
          when={Boolean(props.kubai)}
          else={
            <Ico
              icon={props.icon}
              size={16}
              class={props.active() ? SIP_ACCENT.text : "text-muted-foreground"}
            />
          }
        >
          <KubaiIcon
            name={props.kubai!}
            size={17}
            active={props.active}
            hovered={hovered}
          />
        </If>
      </View>
    );
  }

  return (
    <If
      when={!sidebarCollapsed()}
      else={
        /* 80px Compact Icon-Only Navigation Rail framing macOS traffic lights cleanly with Native Sidebar Vibrancy */
        <View
          macos={SIP_BACKDROP.sidebar}
          class="bg-white/[0.14] dark:bg-black/[0.22] border-r border-border flex-col items-center justify-between"
          style={{ width: SIP_LAYOUT.COLLAPSED_RAIL_W, flexShrink: 0 }}
        >
          <View class="w-full items-center">
            <View desktop={{ windowDrag: true }} class="w-full" style={{ height: SIP_LAYOUT.TITLEBAR_SAFE_H }} />
            <View class="items-center gap-2 pb-3 border-b border-border w-full">
              <View
                onPress={() => sidebarCollapsed.set(false)}
                role="button"
                tooltip={<SipTooltip label={() => t("common.expandSidebar")} placement="right" />}
                style={{ cursor: "pointer" }}
                class="active:opacity-75"
              >
                <SipBrewLogo size={24} />
              </View>
              <RailIconBtn
                testID="sidebar-expand-btn"
                icon={PanelLeftOpen}
                label={t("common.expandSidebar")}
                active={() => false}
                onPress={() => sidebarCollapsed.set(false)}
              />
              <RailIconBtn
                icon={CommandIcon}
                label={t("nav.globalSearch")}
                shortcut="⌘K"
                active={() => commandOpen()}
                onPress={() => commandOpen.set(true)}
              />
            </View>
          </View>

          <Scroll class="flex-1 w-full" contentClass="items-center gap-1 py-3">
            <RailIconBtn
              icon={Compass}
              kubai="compass"
              label={t("nav.discover")}
              active={() => activeChannel().mode === "discover"}
              onPress={() => openDiscoverPage()}
            />
            <RailIconBtn
              icon={Sun}
              kubai="sun"
              label={t("nav.forYou")}
              active={() => activeChannel().mode === "recommend"}
              onPress={() => void selectChannel({ mode: "recommend", label: t("nav.forYou") })}
            />
            <RailIconBtn
              icon={Shuffle}
              kubai="shuffle"
              label={t("nav.walk")}
              active={() => activeChannel().mode === "walk"}
              onPress={() => void selectChannel({ mode: "walk", label: t("nav.walk") })}
            />
            <RailIconBtn
              icon={Inbox}
              kubai="inbox"
              label={t("nav.featured")}
              active={() => {
                const ch = activeChannel();
                return ch.mode === "qiaomu" && !ch.divider && !ch.sourceId;
              }}
              onPress={() => void selectChannel({ mode: "qiaomu", label: t("nav.featured") })}
            />
            <RailIconBtn
              icon={BookOpen}
              kubai="book-open"
              label={t("nav.myBookshelf")}
              active={() =>
                activeChannel().mode === "books" || activeChannel().mode === "book-reader"
              }
              onPress={() => openBookshelf("all")}
            />
            <RailIconBtn
              icon={Bookmark}
              kubai="bookmark"
              label={t("nav.saved")}
              active={() =>
                activeChannel().mode === "bookmarks" || activeChannel().mode === "x_bookmarks"
              }
              onPress={() => void openSavedHub()}
            />
            <If when={sipSettings().showHighlights || sipSettings().showVocab || sipSettings().showStats !== false}>
              <RailIconBtn
                icon={BookMarked}
                kubai="book-text"
                label={t("nav.knowledgeHub")}
                active={() => {
                  const m = activeChannel().mode;
                  return m === "highlights" || m === "vocab" || m === "stats";
                }}
                onPress={() => void openKnowledgeHub()}
              />
            </If>
            <View class="w-6 my-1 border-t border-border" />
            <RailIconBtn
              icon={Folder}
              kubai="folder"
              label={t("nav.allSubscriptions")}
              active={() => activeChannel().mode === "all" || activeChannel().mode === "personal"}
              onPress={() => {
                sidebarCollapsed.set(false);
                void selectChannel({ mode: "all", label: t("nav.allSubscriptions") });
              }}
            />
            <If when={sipSettings().showSocial !== false}>
              <RailIconBtn
                icon={MessageCircle}
                kubai="message-circle"
                label={t("nav.allSocial")}
                active={() => activeChannel().mode === "social"}
                onPress={() => void selectChannel({ mode: "social", label: t("nav.allSocial") })}
              />
            </If>
            <RailIconBtn
              icon={Tv}
              kubai="tv"
              label={t("nav.allMedia")}
              active={() => activeChannel().mode === "media"}
              onPress={() => void selectChannel({ mode: "media", label: t("nav.allMedia") })}
            />
          </Scroll>

          <View class="w-full items-center gap-1 py-2.5 border-t border-border">
            <RailIconBtn
              testID="sidebar-collapsed-color-mode-btn"
              icon={colorScheme() === "dark" ? Sun : Moon}
              kubai={() => (colorScheme() === "dark" ? "sun" : "moon")}
              label={t("nav.toggleColorMode")}
              active={() => false}
              onPress={() => void toggleAppColorMode()}
              onContextMenu={(e) => {
                const items: MenuItem[] = [
                  {
                    label: t("appearance.lightMode"),
                    checked: activeColorMode() === "light",
                    onSelect: () => void setAppColorMode("light"),
                  },
                  {
                    label: t("appearance.darkMode"),
                    checked: activeColorMode() === "dark",
                    onSelect: () => void setAppColorMode("dark"),
                  },
                  {
                    label: t("appearance.followSystem"),
                    checked: activeColorMode() === "system",
                    onSelect: () => void setAppColorMode("system"),
                  },
                  { type: "separator" },
                  ...SIP_THEMES.map((theme) => ({
                    label: `${theme.name}${theme.isDefault ? t("common.defaultParen") : ""}`,
                    checked: activeThemeId() === theme.id,
                    onSelect: () => void setAppTheme(theme.id),
                  })),
                ];
                void Menu.popup(items, e.pagePosition);
              }}
            />
            <RailIconBtn
              icon={Settings}
              kubai="settings"
              label={t("nav.settings")}
              shortcut="⌘,"
              active={() => activeChannel().mode === "settings"}
              onPress={() => openSettingsPage(availableUpdate() ? "about" : settingsSection())}
            />
          </View>
        </View>
      }
    >
      <View
        macos={SIP_BACKDROP.sidebar}
        class="bg-white/[0.14] dark:bg-black/[0.22] flex-col relative"
        style={{ width: sidebarWidth(), flexShrink: 0 }}
      >
        {/* Traffic-Light Safe Drag Strip aligned to titleBar.height (36px) */}
        <View desktop={{ windowDrag: true }} style={{ height: SIP_LAYOUT.TITLEBAR_SAFE_H }} />

        {/* Serene Brand Header: Logo + Sip on left, only 2 quiet icons (Search / Collapse) on right */}
        <View class="px-3.5 pb-2.5">
          <View class="flex-row items-center justify-between" style={{ height: 30 }}>
            <View class="flex-row items-center gap-2">
              <SipBrewLogo size={22} />
              <If when={!resolvedUiLocale().startsWith("zh")} else={
                <Text testID="brand-zh" style={{fontFamily:resolveFontFamily("Zhuque Fangsong"),fontSize:18.5,fontWeight:"600",position:"relative",top:-1.5}}
                  class="text-foreground">{t("brand.name")}</Text>
              }>
                <Text testID="brand-en" style={{fontFamily:'"Arial Rounded MT Bold", "Segoe UI Variable Display", "Segoe UI", "Microsoft YaHei UI", sans-serif',fontSize:19,fontWeight:"700"}}
                  class="text-foreground">Sip</Text>
              </If>
            </View>
            <View class="flex-row items-center gap-0.5">
              <View
                testID="sidebar-cmd-btn"
                onPress={() => commandOpen.set(true)}
                role="button"
                tooltip={<SipTooltip label={() => t("nav.globalSearch")} shortcut="⌘K" />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-black/[0.055] dark:hover:bg-white/[0.08] active:opacity-75"
              >
                <Ico icon={Search} size={13.5} class="text-muted-foreground" />
              </View>
              <View
                testID="sidebar-collapse-btn"
                onPress={() => {
                  sidebarCollapsed.set(true);
                }}
                role="button"
                tooltip={<SipTooltip label={() => t("common.collapseSidebar")} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-black/[0.055] dark:hover:bg-white/[0.08] active:opacity-75"
              >
                <Ico icon={PanelLeftClose} size={13.5} class="text-muted-foreground" />
              </View>
            </View>
          </View>
        </View>

        {/* Scrollable Calmly Grouped Rail (Things 3 / Apple Books rhythm) */}
        <Scroll class="flex-1" contentClass="px-2.5 pt-1 pb-3 gap-4">
          {/* Group 1: 每日阅读与随机漫步 */}
          <View class="gap-0.5">
            <NavRow
              label={() => t("nav.discover")}
              icon={Compass}
              kubai="compass"
              active={() => activeChannel().mode === "discover"}
              onPress={() => openDiscoverPage()}
            />
            <NavRow
              label={() => t("nav.forYou")}
              icon={Sun}
              kubai="sun"
              active={() => activeChannel().mode === "recommend"}
              onPress={() => void selectChannel({ mode: "recommend", label: t("nav.forYou") })}
            />
            <NavRow
              label={() => t("nav.walk")}
              icon={Shuffle}
              kubai="shuffle"
              active={() => activeChannel().mode === "walk"}
              onPress={() => void selectChannel({ mode: "walk", label: t("nav.walk") })}
            />
            <NavRow
              label={() => t("nav.featured")}
              icon={Inbox}
              kubai="inbox"
              active={() => {
                const ch = activeChannel();
                return ch.mode === "qiaomu" && !ch.divider && !ch.sourceId;
              }}
              onPress={() => void selectChannel({ mode: "qiaomu", label: t("nav.featured") })}
            />
          </View>

          {/* 书房 */}
          <View class="gap-0.5">
            <Text class="px-2.5 pb-1 text-[10.5px] font-medium tracking-wider text-muted-foreground">
              {t("nav.study")}
            </Text>
            <View
              onFileDragEnter={() => bookFileDragOver.set(true)}
              onFileDragLeave={() => bookFileDragOver.set(false)}
              onFileDrop={(e) => {
                bookFileDragOver.set(false);
                void (async () => {
                  const imported = await importDroppedBookUris(e.uris);
                  if (imported.added === 1 && imported.firstBook) {
                    await openBookReader(imported.firstBook.id);
                  } else if (imported.added > 1) {
                    openBookshelf("all");
                  }
                })();
              }}
              class={
                bookFileDragOver()
                  ? "rounded-lg border border-sip-dot bg-sip-dot/10"
                  : "rounded-lg border border-transparent"
              }
            >
              <NavRow
                label={() => (bookFileDragOver() ? t("nav.dropToImportBooks") : t("nav.bookshelf"))}
                icon={BookOpen}
                kubai="book-open"
                active={() => {
                  const ch = activeChannel();
                  return (
                    (ch.mode === "books" && (!ch.filter || ch.filter === "all")) ||
                    ch.mode === "book-reader"
                  );
                }}
                onContextMenu={(e) => {
                  const items: MenuItem[] = [
                    { label: t("nav.importLocalBooks"), onSelect: () => void importBooksViaPicker() },
                    { label: t("nav.addFromCalibre"), onSelect: () => calibreModalOpen.set(true) },
                    { label: t("nav.discoverBooks"), onSelect: () => openDiscoverPage("books") },
                    { type: "separator" },
                    {
                      label: booksTreeOpen() ? t("nav.collapseReadingList") : t("nav.expandReadingList"),
                      onSelect: () => booksTreeOpen.update((v) => !v),
                    },
                    { label: t("nav.restoreStarterBooks"), onSelect: () => void restoreStarterLibrary() },
                  ];
                  void Menu.popup(items, e.pagePosition);
                }}
                onPress={() => openBookshelf("all")}
              />
            </View>
            {/* Opt-in collapsible Currently Reading list (hidden by default to keep Sidebar calm) */}
            <If when={booksTreeOpen() && readingBooks().length > 0}>
              <View class="gap-0.5 pl-1">
                <Each of={readingBooks().slice(0, 3)}>
                  {(bk) => (
                    <NavRow
                      label={bk().title}
                      icon={BookOpen}
                      indent={1}
                      badge={() => `${Math.round((bk().progressFraction || 0) * 100)}%`}
                      active={() => {
                        const ch = activeChannel();
                        return ch.mode === "book-reader" && ch.bookId === bk().id;
                      }}
                      onPress={() => void openBookReader(bk().id)}
                    />
                  )}
                </Each>
              </View>
            </If>
            <NavRow
              testID="sidebar-saved-btn"
              label={() => t("nav.saved")}
              icon={Bookmark}
              kubai="bookmark"
              badge={() =>
                sipSettings().showXBookmarks !== false && xBookmarkCount() > 0
                  ? String(xBookmarkCount())
                  : ""
              }
              active={() =>
                activeChannel().mode === "bookmarks" || activeChannel().mode === "x_bookmarks"
              }
              onContextMenu={(e) => {
                const items: (MenuItem | false)[] = [
                  {
                    label: t("nav.siteSaved"),
                    onSelect: () => void selectChannel({ mode: "bookmarks", label: t("nav.saved") }),
                  },
                  sipSettings().showXBookmarks !== false && {
                    label: t("nav.xBookmarks"),
                    onSelect: () => void selectChannel({ mode: "x_bookmarks", label: t("nav.xBookmarks") }),
                  },
                  { type: "separator" },
                  {
                    label: t("nav.xBookmarksSyncSettings"),
                    onSelect: () => openSettingsPage("x_bookmarks"),
                  },
                ];
                void Menu.popup(items, e.pagePosition);
              }}
              onPress={() => void openSavedHub()}
            />
            <If when={sipSettings().showHighlights || sipSettings().showVocab || sipSettings().showStats !== false}>
              <NavRow
                testID="sidebar-knowledge-btn"
                label={() => t("nav.knowledgeHub")}
                icon={BookMarked}
                kubai="book-text"
                badge={() => {
                  if (sipSettings().showVocab && dueVocabCount() > 0) {
                    return String(dueVocabCount());
                  }
                  if (sipSettings().showHighlights && highlights().length > 0) {
                    return String(highlights().length);
                  }
                  return "";
                }}
                active={() => {
                  const m = activeChannel().mode;
                  return m === "highlights" || m === "vocab" || m === "stats";
                }}
                onContextMenu={(e) => {
                  const items: (MenuItem | false)[] = [
                    sipSettings().showHighlights && {
                      label: t("nav.highlights"),
                      onSelect: () => void openKnowledgeHub("highlights"),
                    },
                    sipSettings().showVocab && {
                      label: t("nav.vocab"),
                      onSelect: () => void openKnowledgeHub("vocab"),
                    },
                    sipSettings().showStats !== false && {
                      label: t("nav.stats"),
                      onSelect: () => void openKnowledgeHub("stats"),
                    },
                    { type: "separator" },
                    {
                      label: t("nav.customizeStudy"),
                      onSelect: () => openSettingsPage("appearance"),
                    },
                  ];
                  void Menu.popup(items, e.pagePosition);
                }}
                onPress={() => void openKnowledgeHub()}
              />
            </If>
          </View>

          {/* 订阅 */}
          <SidebarSubscriptions personalTreeOpen={personalTreeOpen} />
        </Scroll>

        {/* Global Model Download Indicator */}
        <If when={runningGlobalTask()}>
          {(task) => (
            <View
              role="button"
              onPress={() => openActivityCenter()}
              style={{ cursor: "pointer" }}
              class="mx-2.5 mb-1.5 px-2.5 py-1.5 rounded-lg bg-muted hover:bg-accent active:opacity-75 gap-1"
            >
              <View class="flex-row items-center justify-between gap-2">
                <Text class="line-clamp-1 text-[11px] text-muted-foreground flex-1">
                  {task().message}
                </Text>
                <Text class="text-[10px] font-mono text-sip-accent">
                  {Math.round(task().progress * 100)}%
                </Text>
              </View>
              <View class="h-1 rounded-full bg-border overflow-hidden">
                <View
                  class="h-full rounded-full bg-sip-dot"
                  style={{ width: `${Math.max(4, Math.round(task().progress * 100))}%` }}
                />
              </View>
            </View>
          )}
        </If>

        {/* Live Background Auto-Update Progress Strip or One-Click Ready Pill */}
        <If when={updaterState().phase === "downloading" && Boolean(updaterState().update)}>
          <View
            testID="sidebar-update-progress"
            role="button"
            onPress={() => openSettingsPage("about")}
            style={{ cursor: "pointer" }}
            class="mx-2.5 mb-1.5 px-2.5 py-1.5 rounded-lg bg-muted hover:bg-accent active:opacity-75 gap-1"
          >
            <View class="flex-row items-center justify-between gap-2">
              <Text class="line-clamp-1 text-[11px] text-muted-foreground flex-1">
                {() => `更新 v${updaterState().update?.version ?? ""}`}
              </Text>
              <Text class="text-[11px] tabular-nums text-sip-accent">
                {() => (updaterState().pct > 0 ? `${updaterState().pct}%` : "连接中")}
              </Text>
            </View>
            <View class="h-1 rounded-full bg-border overflow-hidden">
              <View
                class="h-full rounded-full bg-sip-dot"
                style={{ width: `${Math.max(4, updaterState().pct)}%` }}
              />
            </View>
          </View>
        </If>

        <If
          when={
            (updaterState().phase === "ready" || updaterState().phase === "scheduled") &&
            Boolean(updaterState().update)
          }
        >
          <View
            testID="sidebar-update-ready"
            class="mx-2.5 mb-1.5 px-2.5 py-2 rounded-xl border border-[#E5D6C0] dark:border-[#3D3124] bg-sip-dot/10 flex-row items-center justify-between gap-2"
          >
            <View
              role="button"
              onPress={() => openSettingsPage("about")}
              style={{ cursor: "pointer" }}
              class="flex-1 min-w-0 hover:opacity-85 active:opacity-75"
            >
              <Text class="text-[11.5px] font-semibold text-foreground line-clamp-1">
                {() => `v${updaterState().update?.version ?? ""} 已就绪`}
              </Text>
              <Text class="text-[10px] text-muted-foreground line-clamp-1">
                {() => (updaterState().phase === "scheduled" ? "退出时自动安装" : "点击查看更新说明")}
              </Text>
            </View>
            <View
              testID="sidebar-update-restart-btn"
              role="button"
              onPress={() => void restartToApplyUpdate()}
              style={{ cursor: "pointer", flexShrink: 0 }}
              class="rounded-lg bg-sip-accent px-2 py-1 hover:opacity-90 active:opacity-75"
            >
              <Text class="text-[10.5px] font-medium text-white">重启更新</Text>
            </View>
          </View>
        </If>

        <View class="border-t border-border px-2.5 py-2 flex-row items-center gap-1">
          <View class="flex-1 min-w-0">
            <NavRow
              label={() => t("nav.settings")}
              icon={Settings}
              kubai="settings"
              active={() => activeChannel().mode === "settings"}
              badge={() =>
                updaterState().phase === "available" ? t("common.updateAvailable") : ""
              }
              accentBadge
              onPress={() => openSettingsPage(availableUpdate() ? "about" : settingsSection())}
            />
          </View>
          <View
            testID="sidebar-activity-btn"
            onPress={() => openActivityCenter()}
            tooltip={
              <SipTooltip
                label={() => {
                  const r = runningActivityCount();
                  const f = failedActivityCount();
                  if (r > 0) return t("nav.activityRunning", { count: r });
                  if (f > 0) return t("nav.activityFailed", { count: f });
                  return t("nav.activity");
                }}
                shortcut="Mod+Shift+A"
                placement="top"
                align="end"
              />
            }
            role="button"
            accessibilityLabel={t("nav.activity")}
            style={{ width: 28, height: 28, cursor: "pointer", flexShrink: 0 }}
            class="rounded-lg border border-transparent hover:bg-accent active:opacity-75 items-center justify-center relative"
          >
            <If
              when={runningActivityCount() > 0}
              else={
                <Ico
                  icon={Inbox}
                  size={14}
                  class={failedActivityCount() > 0 ? "text-red-500" : "text-muted-foreground"}
                />
              }
            >
              <SipSpinner size={13} color={SIP_ACCENT.mark} trackColor="rgba(128, 128, 128, 0.22)" />
            </If>
            <If when={failedActivityCount() > 0 && runningActivityCount() === 0}>
              <View class="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-red-500" />
            </If>
          </View>
          <View
            testID="sidebar-color-mode-btn"
            onPress={() => void toggleAppColorMode()}
            onMouseEnter={() => themeBtnHovered.set(true)}
            onMouseLeave={() => themeBtnHovered.set(false)}
            tooltip={<SipTooltip label={() => t("nav.toggleColorModeHint")} placement="top" align="end" />}
            onContextMenu={(e) => {
              const items: MenuItem[] = [
                {
                  label: t("appearance.lightMode"),
                  checked: activeColorMode() === "light",
                  onSelect: () => void setAppColorMode("light"),
                },
                {
                  label: t("appearance.darkMode"),
                  checked: activeColorMode() === "dark",
                  onSelect: () => void setAppColorMode("dark"),
                },
                {
                  label: t("appearance.followSystem"),
                  checked: activeColorMode() === "system",
                  onSelect: () => void setAppColorMode("system"),
                },
                { type: "separator" },
                ...SIP_THEMES.map((theme) => ({
                  label: `${theme.name}${theme.isDefault ? t("common.defaultParen") : ""}`,
                  checked: activeThemeId() === theme.id,
                  onSelect: () => void setAppTheme(theme.id),
                })),
              ];
              void Menu.popup(items, e.pagePosition);
            }}
            role="button"
            style={{ width: 28, height: 28, cursor: "pointer", flexShrink: 0 }}
            class="rounded-lg border border-transparent hover:bg-accent active:opacity-75 items-center justify-center"
          >
            <KubaiIcon
              name={() => (colorScheme() === "dark" ? "sun" : "moon")}
              size={15}
              hovered={themeBtnHovered}
            />
          </View>
        </View>
      </View>
    </If>
  );
}
