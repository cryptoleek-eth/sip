/**
 * [INPUT]: WordCard 提供单词和例句点查。SelectionBar 提供划词翻译、析句、收金句与生词收藏。walkTranslation 提供双语切换，walk 提供抽取与回看，ShelfQuote 提供金句操作，appStore 打开阅读器与节目。
 * [OUTPUT]: 页签保持点击区域和字重。WalkView 渲染一条内容（所有英文标题与摘要均支持单词直点查词与划词工具栏，中文段落支持划词），底栏提供 ← / →、J / K 与空格切换及双向历史态提示。两组选项共用 WalkTab。isFromWalk 判断漫步来源，WalkReturn 作为内嵌返回按钮供文章与节目顶栏复用。
 * [POS]: SipShell 挂载的随机漫步页。底部切换区独立于长文滚动区。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { englishTerm, LookupSentence, openWordCard, sentenceFor, wordCardsEnabled, type WordSource } from "./WordCard";
import { SelectionBar } from "./SelectionTools";
import type { Passage } from "../store/selection";
import { type Bounds, type TextStyle, colorScheme, effect, Overlay, Scroll, signal, Text, View } from "nsh";
import { TextView } from "nsh/base";
import {
  activeChannel,
  episodes,
  openArticle,
  openEpisode,
  selectChannel,
  sidebarVisible,
  sipSettings,
} from "../store/appStore";
import { walk, kinds, type Filter, type Encounter } from "../store/walk";
import { createWalkTranslation, walkLanguages } from "../store/walkTranslation";
import { formatDuration } from "../utils/format";
import { t } from "../utils/i18n";
import {
  resolveEnglishFontFamily,
  resolveEnglishFontSize,
  resolveFontFamily,
} from "../utils/fonts";
import { activeThemePalette, SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { ArrowLeft, Ico, PanelLeftClose, PanelLeftOpen, Shuffle } from "./Icons";
import { SipButton } from "./SipButton";
import { SipIconButton } from "./SipChrome";
import { SipEmptyState } from "./SipEmptyState";
import { ShelfQuote } from "./ShelfQuote";

const labelFor = (mode: Filter) => {
  if (mode === "all") return t("walk.tabAll");
  if (mode === "quote") return t("walk.tabQuote");
  if (mode === "article") return t("walk.tabArticle");
  if (mode === "podcast") return t("walk.tabPodcast");
  return t("walk.tabWord");
};
const hintFor = (mode: Filter) => {
  if (mode === "all") return t("walk.emptyAll");
  if (mode === "quote") return t("walk.emptyQuote");
  if (mode === "article") return t("walk.emptyArticle");
  if (mode === "podcast") return t("walk.emptyPodcast");
  return t("walk.emptyWord");
};
const modes: Filter[] = ["all", ...kinds];
const accent = "text-[14px] font-medium text-sip-accent";
const body = "text-[18px] leading-[32px] text-foreground/85";
const source = "text-[13px] leading-[22px] text-muted-foreground";
const bar = "flex-row items-center gap-2.5 pr-4 border-b border-border bg-background";
const barStyle = () => ({
  height: SIP_LAYOUT.TOP_BAR_H,
  paddingLeft: sidebarVisible() ? 16 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
});

// 固定最小点击区域并随语言自适应留白，锁定字重防止切换微抖。
function WalkTab(p:{id:string; label:string|(()=>string); selected:()=>boolean; choose:()=>void; compact?:boolean}) {
  return (
    <View role="button" testID={"walk-"+p.id} onPress={p.choose}
      style={{cursor:"pointer",minWidth:p.compact?44:48,height:24}}
      class={p.selected()
        ? "items-center justify-center rounded-md px-2.5 bg-background shadow-xs"
        : "items-center justify-center rounded-md px-2.5 hover:bg-background/50 active:opacity-75"}>
      <Text class={p.selected()
        ? "text-center text-[12px] font-medium text-foreground"
        : "text-center text-[12px] font-medium text-muted-foreground"}>
        {typeof p.label === "function" ? p.label() : p.label}
      </Text>
    </View>
  );
}

export function isFromWalk() {
  const ch = activeChannel();
  return "fromWalk" in ch && !!ch.fromWalk;
}

export function WalkReturn() {
  return (
    <View
      testID="walk-return"
      role="button"
      onPress={() => selectChannel({ mode: "walk", label: "随机漫步" })}
      style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, flexShrink: 0 }}
      class="flex-row items-center gap-1 rounded-md px-2 hover:bg-accent active:opacity-75"
    >
      <Ico icon={ArrowLeft} size={13.5} class="text-muted-foreground" />
      <Text class="text-[12.5px] font-medium text-muted-foreground">随机漫步</Text>
    </View>
  );
}

type WalkSelection = {
  passage: Passage;
  bounds?: Bounds | null;
};

function WalkRichText(p: {
  text: string;
  source: WordSource;
  fontSize: number;
  lineHeight: number;
  fontFamily?: string;
  fontWeight?: TextStyle["fontWeight"];
  color: string;
  testID?: string;
  onSelecting?: () => void;
  onSelected: (selected: string, bounds?: Bounds | null) => void;
}) {
  const hasEnglish = () => /[a-z]/i.test(p.text);
  return (
    <If
      when={wordCardsEnabled() && hasEnglish()}
      else={
        <TextView
          testID={p.testID}
          document={{ blocks: [{ type: "paragraph", content: [{ type: "text", text: p.text }] }] }}
          selectable={true}
          styles={{
            root: {
              fontSize: p.fontSize,
              lineHeight: p.lineHeight,
              fontFamily: p.fontFamily,
              fontWeight: p.fontWeight,
              color: p.color,
            },
            paragraph: { marginBottom: 0 },
          }}
          onSelectionChange={(e) => {
            if (e.dragging) p.onSelecting?.();
            else if (e.text.trim()) p.onSelected(e.text.trim(), e.pageBounds);
          }}
        />
      }
    >
      <LookupSentence
        testID={p.testID}
        text={p.text}
        source={p.source}
        fontSize={p.fontSize}
        lineHeight={p.lineHeight}
        family={p.fontFamily}
        fontWeight={p.fontWeight}
        color={p.color}
        onSelecting={p.onSelecting}
        onSelected={p.onSelected}
      />
    </If>
  );
}

function Content(p: {
  entry: Encounter;
  onSelect: (sel: WalkSelection | null) => void;
}) {
  const e = p.entry;
  const pal = () => activeThemePalette(colorScheme());
  const headingColor = () => pal().ink;
  const bodyColor = () => pal().ink;
  const origColor = () => pal().muted;

  if (e.kind === "quote") {
    const saved = signal(e.saved);
    return (
      <View class="gap-3">
        <ShelfQuote
          standalone
          book={e.book}
          item={e.item}
          index={0}
          collected={saved()}
          onSaved={() => {
            e.saved = true;
            saved.set(true);
          }}
          prefs={{
            fontFamily: "Noto Serif SC",
            fontSize: 24,
            lineHeight: 1.85,
            maxWidth: 740,
            articleLetterSpacing: 0.3,
            articlePaper: "default",
            articleParaSpacing: 1,
          }}
        />
      </View>
    );
  }
  if (e.kind === "word") {
    const revealed = signal(false);
    const w=e.word;
    const sentence=w.sentence?.trim() || w.ctx?.trim() || "";
    const origin: WordSource={
      sentence:sentence||w.word, sentenceZh:w.sentenceZh||undefined,
      episodeId:w.episodeId, episodeTitle:w.episodeTitle, showTitle:w.showTitle||undefined,
      start:w.start, end:w.end, local:w.episodeId?.startsWith("article:obsdoc:"),
    };
    const clickable=()=>wordCardsEnabled() && !!englishTerm(w.word);
    const selectWordSentence = (selected: string, bounds?: Bounds | null) => {
      const isArticle = !!w.episodeId?.startsWith("article:");
      const isBook = !!w.showTitle?.startsWith("sip://book/");
      p.onSelect({
        bounds,
        passage: {
          sentence: sentence || selected,
          end: w.end || undefined,
          quote: {
            sourceKind: isBook ? "book" : isArticle ? "article" : "media",
            sourceId: isArticle ? w.episodeId.slice("article:".length) : w.episodeId,
            sourceTitle: w.episodeTitle || w.word,
            sourceAuthor: w.showTitle || "",
            sourceUrl: isBook ? w.showTitle || "" : "",
            quoteOrig: selected,
            quoteZh: selected === sentence ? w.sentenceZh || "" : "",
            positionOrder: w.start || 0,
          },
        },
      });
    };

    return (
      <View class="gap-4">
        <Text class={accent}>收藏生词</Text>
        <View class="flex-row">
          <View testID="walk-headword" role={clickable()?"button":undefined}
            style={{cursor:clickable()?"pointer":"default",maxWidth:"100%"}}
            onPress={()=>{if(clickable())openWordCard(origin,w.word);}}>
            <Text class="text-[38px] font-semibold text-[#211F1C] dark:text-[#F6F5F0]">{w.word}</Text>
          </View>
        </View>
        <If when={!!e.word.ipa}>
          <Text class={source}>{e.word.ipa}</Text>
        </If>
        <If when={!!sentence}>
          <If when={wordCardsEnabled() && /[a-z]/i.test(sentence)} else={<Text class={body}>{sentence}</Text>}>
            <LookupSentence text={sentence} source={origin} focus={w.word}
              onSelecting={() => p.onSelect(null)} onSelected={selectWordSentence}/>
          </If>
        </If>
        <If when={revealed()}>
          <Text class={body}>{e.word.meaning}</Text>
          <If when={!!e.word.sentenceZh}>
            <Text class={source}>{e.word.sentenceZh || ""}</Text>
          </If>
        </If>
        <View class="flex-row">
          <SipButton
            testID="walk-reveal"
            variant="secondary"
            label={() => (revealed() ? "收起释义" : "查看释义")}
            onPress={() => revealed.update((v) => !v)}
          />
        </View>
      </View>
    );
  }
  const article = e.kind === "article";
  const tr = createWalkTranslation(e);
  const s = () => sipSettings();
  const origFirst = () => (s().bilingualOrder ?? "orig-first") === "orig-first";
  const bStyle = () => s().bilingualStyle ?? "subtle";
  const zhFont = () => resolveFontFamily(s().fontFamily);
  const enFont = () => resolveEnglishFontFamily(s().englishFontFamily, s().fontFamily);
  const baseFs = () => s().fontSize || 17;
  const enFs = () => resolveEnglishFontSize(baseFs(), s().englishFontSizeOffset);
  const zhSubFs = () => Math.max(13, Math.round(baseFs() * 0.92));
  const blurRevealed = signal(false);
  const zhSecondaryCls = () =>
    bStyle() === "tint"
      ? SIP_ACCENT.text
      : "text-muted-foreground";
  const duration = article ? "" : formatDuration(e.episode.duration);
  const baseWordSource = (sentence: string, sentenceZh?: string): WordSource => ({
    sentence,
    sentenceZh: sentenceZh || undefined,
    episodeId: article ? "article:" + e.articleId : e.episode.id,
    episodeTitle: article ? e.title : e.episode.title,
    showTitle: article ? e.source : e.episode.showTitle || "",
    start: 0,
    end: 0,
    local: article && e.articleId.startsWith("obsdoc:"),
  });
  const selectText = (blockText: string, blockZh?: string) => (selected: string, bounds?: Bounds | null) => {
    const ctxSentence = sentenceFor(blockText, selected);
    const sourceUrl = article
      ? ""
      : e.episode.videoId
        ? "https://www.youtube.com/watch?v=" + e.episode.videoId
        : e.episode.link || "";
    p.onSelect({
      bounds,
      passage: {
        sentence: ctxSentence,
        quote: {
          sourceKind: article ? (e.articleId.startsWith("obsdoc:") ? "obsidian" : "article") : "media",
          sourceId: article ? e.articleId : e.episode.id,
          sourceTitle: article ? e.title : e.episode.title,
          sourceAuthor: article ? e.source : e.episode.showTitle || "播客",
          sourceUrl,
          quoteOrig: selected,
          quoteZh: blockZh && selected === blockText ? blockZh : "",
          positionOrder: 0,
        },
      },
    });
  };
  return (
    <View class="gap-4">
      <View class="flex-row items-center justify-between gap-2 flex-wrap">
        <Text class={accent}>{article ? "推荐文章" : "播客单集" + (duration ? "　·　" + duration : "")}</Text>
        <If when={tr.foreign}>
          <View class="flex-row rounded-lg p-0.5 bg-muted">
            <Each of={walkLanguages}>{(option) => (
              <WalkTab id={option().id} label={option().label} compact
                selected={()=>tr.language()===option().id} choose={()=>tr.select(option().id)}/>
            )}</Each>
          </View>
        </If>
      </View>
      <View class="gap-1">
        <WalkRichText
          testID="walk-title-text"
          text={origFirst() && tr.titleOriginal() ? tr.titleOriginal() : tr.title()}
          source={baseWordSource(
            origFirst() && tr.titleOriginal() ? tr.titleOriginal() : tr.title(),
            origFirst() && tr.titleOriginal() ? tr.title() : undefined,
          )}
          fontSize={27}
          lineHeight={40}
          fontFamily={origFirst() && tr.titleOriginal() ? enFont() : zhFont()}
          fontWeight="600"
          color={headingColor()}
          onSelecting={() => p.onSelect(null)}
          onSelected={selectText(
            origFirst() && tr.titleOriginal() ? tr.titleOriginal() : tr.title(),
          )}
        />
        <If when={!!tr.titleOriginal()}>
          <WalkRichText
            testID="walk-title-orig"
            text={origFirst() ? tr.title() : tr.titleOriginal()}
            source={baseWordSource(
              origFirst() ? tr.title() : tr.titleOriginal(),
              origFirst() ? tr.titleOriginal() : tr.title(),
            )}
            fontSize={15.5}
            lineHeight={23}
            fontFamily={origFirst() ? zhFont() : enFont()}
            fontWeight="500"
            color={
              origFirst() && bStyle() === "tint"
                ? activeThemePalette(colorScheme()).accentText
                : origColor()
            }
            onSelecting={() => p.onSelect(null)}
            onSelected={selectText(
              origFirst() ? tr.title() : tr.titleOriginal(),
              origFirst() ? tr.titleOriginal() : tr.title(),
            )}
          />
        </If>
      </View>
      <If when={!!tr.summary()}>
        <View class="gap-1">
          <WalkRichText
            testID="walk-summary-text"
            text={origFirst() && tr.summaryOriginal() ? tr.summaryOriginal() : tr.summary()}
            source={baseWordSource(
              origFirst() && tr.summaryOriginal() ? tr.summaryOriginal() : tr.summary(),
              origFirst() && tr.summaryOriginal() ? tr.summary() : undefined,
            )}
            fontSize={origFirst() && tr.summaryOriginal() ? enFs() : baseFs()}
            lineHeight={Math.round(
              (origFirst() && tr.summaryOriginal() ? enFs() : baseFs()) * 1.65,
            )}
            fontFamily={origFirst() && tr.summaryOriginal() ? enFont() : zhFont()}
            color={bodyColor()}
            onSelecting={() => p.onSelect(null)}
            onSelected={selectText(
              origFirst() && tr.summaryOriginal() ? tr.summaryOriginal() : tr.summary(),
            )}
          />
          <If when={!!tr.summaryOriginal()}>
            {(() => {
              if (origFirst() && bStyle() === "blur" && !blurRevealed()) {
                return (
                  <View
                    onPress={() => blurRevealed.set(true)}
                    role="button"
                    style={{ cursor: "pointer", alignSelf: "flex-start" }}
                    class="rounded-lg bg-secondary hover:bg-accent px-3 py-1.5 active:opacity-75 mt-0.5"
                  >
                    <Text class="text-[12px] text-muted-foreground">点击显现中文对照</Text>
                  </View>
                );
              }
              const subFs = origFirst() ? zhSubFs() : Math.max(13, Math.round(enFs() * 0.92));
              const subColor =
                origFirst() && bStyle() === "tint"
                  ? activeThemePalette(colorScheme()).accentText
                  : origColor();
              const subNode = (
                <WalkRichText
                  testID="walk-summary-orig"
                  text={origFirst() ? tr.summary() : tr.summaryOriginal()}
                  source={baseWordSource(
                    origFirst() ? tr.summary() : tr.summaryOriginal(),
                    origFirst() ? tr.summaryOriginal() : tr.summary(),
                  )}
                  fontSize={subFs}
                  lineHeight={Math.round(subFs * 1.58)}
                  fontFamily={origFirst() ? zhFont() : enFont()}
                  color={subColor}
                  onSelecting={() => p.onSelect(null)}
                  onSelected={selectText(
                    origFirst() ? tr.summary() : tr.summaryOriginal(),
                    origFirst() ? tr.summaryOriginal() : tr.summary(),
                  )}
                />
              );
              if (origFirst() && bStyle() === "paper") {
                return (
                  <View class="rounded-lg border border-border/70 bg-card/80 px-3 py-2 mt-0.5">
                    {subNode}
                  </View>
                );
              }
              return subNode;
            })()}
          </If>
        </View>
      </If>
      <Text class={source}>{article ? e.source : e.episode.showTitle || ""}</Text>
      <View class="flex-row items-center gap-2">
        <SipButton
          label={() => (article ? t("walk.readArticle") : t("walk.openEpisode"))}
          testID="walk-open"
          variant="secondary"
          onPress={() => {
            if (article) {
              activeChannel.set({ mode: "qiaomu", label: t("walk.title"), fromWalk: true });
              void openArticle(e.articleId);
            } else {
              episodes.set([e.episode]);
              activeChannel.set({ mode: "media", label: t("walk.title"), fromWalk: true });
              void openEpisode(e.episode.id);
            }
          }}
        />
        <If when={wordCardsEnabled() && tr.foreign && (tr.language()!=="zh" || tr.missing())}>
          <SipButton label={() => t("walk.lookupWord")} testID="walk-lookup" variant="ghost" onPress={()=>openWordCard({
            sentence:tr.originalText, episodeId:article?"article:"+e.articleId:e.episode.id,
            episodeTitle:article?e.title:e.episode.title, showTitle:article?e.source:e.episode.showTitle||"",
            start:0,end:0,local:article&&e.articleId.startsWith("obsdoc:"),
          })}/>
        </If>
        <If when={tr.missing() && !tr.original()}>
          <SipButton testID="walk-translate" variant="ghost" onPress={tr.translate}
            loading={tr.busy} loadingLabel={t("walk.translating")} label={() => tr.tried() ? t("walk.retryTranslate") : t("walk.translateToZh")} />
        </If>
      </View>
    </View>
  );
}

export function WalkView() {
  if ((!walk.current() || walk.error()) && !walk.busy()) void walk.next();
  const empty = () => !!walk.error();
  const selected = signal<WalkSelection | null>(null);
  const closeSelection = () => selected.set(null);
  effect(() => {
    walk.current();
    selected.set(null);
  });
  return (
    <View class="flex-1 min-w-0 relative" testID="walk-view">
      <If when={selected()}>
        {(sel) => (
          <Overlay
            anchor={sel().bounds}
            placement="top"
            offset={8}
            margin={12}
            onCancel={closeSelection}
            onPressOutside={closeSelection}
          >
            <SelectionBar
              prefix="walk"
              passage={() => sel().passage}
              close={closeSelection}
              canLookup={/[a-zA-Z]/.test(sel().passage.quote.quoteOrig)}
            />
          </Overlay>
        )}
      </If>
      <View desktop={{ windowDrag: true }} style={barStyle()} class={bar}>
        <SipIconButton
          icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
          tooltip={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
          onPress={() => sidebarVisible.update((v) => !v)}
        />
        <Text class="text-[14.5px] font-semibold flex-1 text-foreground">{t("walk.title")}</Text>
        <View class="flex-row p-0.5 rounded-lg bg-muted">
          {modes.map((mode) => (
            <WalkTab id={mode} label={() => labelFor(mode)}
              selected={()=>walk.filter()===mode} choose={()=>void walk.next(mode)}/>
          ))}
        </View>
      </View>
      <Scroll class="flex-1" contentClass="grow items-center justify-center px-9 py-10">
        <View class="w-full gap-5" style={{ maxWidth: 600 }}>
          <If when={walk.busy() && !walk.current()}>
            <Text class="text-[14px] text-center text-muted-foreground">正在挑选内容…</Text>
          </If>
          <If when={!walk.busy() && empty()}>
            <SipEmptyState kind="compass" title={walk.error()} hint={hintFor(walk.filter())}>
              <If
                when={walk.filter() !== "all"}
                else={
                  <SipButton
                    label={() => t("nav.discover")}
                    variant="primary"
                    onPress={() => void selectChannel({ mode: "discover", label: t("nav.discover") })}
                  />
                }
              >
                <SipButton label={() => t("walk.tabAll")} variant="secondary" onPress={() => walk.next("all")} />
              </If>
            </SipEmptyState>
          </If>
          <Each of={!empty() && walk.current() ? [walk.current()!] : []}>
            {(entry) => <Content entry={entry()} onSelect={(s) => selected.set(s)} />}
          </Each>
        </View>
      </Scroll>
      <View class="items-center px-9 pb-8">
        <View
          class="w-full pt-5 border-t border-border flex-row items-center justify-between"
          style={{ maxWidth: 600 }}
        >
          <SipButton
            testID="walk-prev"
            label="上一条"
            icon={ArrowLeft}
            variant="ghost"
            onPress={walk.previous}
            disabled={() => !walk.canPrevious()}
            tooltip="上一条"
            tooltipShortcut="← / K"
          />
          <Text class={source}>{empty() ? "" : walk.only() ? "目前只有这一条" : "← → / J K / 空格 切换"}</Text>
          <SipButton
            testID="walk-next"
            label={() => (empty() ? t("walk.anotherItem") : walk.canForward() ? t("walk.nextItem") : t("walk.anotherItem"))}
            icon={Shuffle}
            variant="primary"
            loading={walk.busy}
            loadingLabel={t("stream.loading")}
            onPress={() => walk.next()}
            tooltip={() => (empty() ? t("walk.anotherItem") : walk.canForward() ? t("walk.nextItem") : t("walk.anotherItem"))}
            tooltipShortcut="→ / J / Space"
          />
        </View>
      </View>
    </View>
  );
}
