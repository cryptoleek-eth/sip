/**
 * [INPUT]: PodcastSample 播放双语样本。OnboardingArt 提供四季插画与翻页效果。appStore 提供阅读外观、模型状态与发现入口。
 * [OUTPUT]: OnboardingOverlay 提供四季使用指南。示例在内存中切换，不发起翻译或问答请求。
 * [POS]: 从关于页手动进入。SipDialog 管理关闭。翻页时仅当前页响应操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  Animated,
  AnimatedValue,
  cleanup,
  createMotion,
  Image,
  keymap,
  reduceMotion,
  ShaderEffect,
  shadersAvailable,
  signal,
  Text,
  View,
} from "nsh";
import { platform } from "os";
import {
  activeColorMode,
  activeThemeId,
  agentsScanning,
  commandOpen,
  downloadGuideModel,
  hasAiReady,
  onboardingOpen,
  openDiscoverPage,
  openSettingsPage,
  setAppColorMode,
  setAppTheme,
  unifiedSettings,
} from "../store/appStore";
import { SIP_THEMES } from "../utils/tokens";
import { ChevronLeft, ChevronRight, Ico, Monitor, Moon, Sun, X } from "./Icons";
import { Landscape, pageHeight, pageTurn, pageWidth, plateWidth } from "./OnboardingArt";
import { PodcastSample } from "./OnboardingPodcast";
import { SipDialog } from "./SipDialog";
import paper from "../../assets/sip-paper.png";

const book = platform() === "windows" ? "SimSun" : "Songti SC";
const serif = platform() === "windows" ? "Georgia" : "Baskerville";
const ink = "#222c27";
const seal = "#993b24";
const muted = "#6a6154";
const leaf = "#fbf6ea";
const rule = "#dfd4c1";
const navHeight = 54;
const steps = [
  { label: "AI 播客", season: "春听", title: "听懂一段英文播客", color: "#176650" },
  { label: "海外资讯", season: "夏览", title: "原文译文，随手切换", color: "#345579" },
  { label: "AI 伴读", season: "秋问", title: "跟着一个问题往下读", color: "#a03821" },
  { label: "阅读外观", season: "冬夜", title: "找到舒服的明暗与色彩", color: "#4a4f66" },
] as const;
const mod = platform() === "macos" ? "⌘" : "Ctrl + ";
const close = () => onboardingOpen.set(false);
function discover(tab?: string) {
  close();
  openDiscoverPage(tab);
}
function search() {
  close();
  commandOpen.set(true);
}

// ---- 共同的纸张与字阶 ----
function Imprint(props: { text: string; color?: string }) {
  return (
    <View
      style={{
        borderRadius: 3,
        backgroundColor: props.color ?? seal,
        paddingHorizontal: 5,
        paddingVertical: 3,
      }}
    >
      <Text style={{ fontSize: 14, fontFamily: book, letterSpacing: 1, color: "#fff5df" }}>{props.text}</Text>
    </View>
  );
}
function Press(props: { label: string; onPress: () => void; testID?: string; primary?: boolean }) {
  return (
    <View
      role="button"
      accessibilityLabel={props.label}
      testID={props.testID}
      onPress={props.onPress}
      class="flex-row items-center justify-center gap-2 rounded-md hover:opacity-85 active:opacity-65"
      style={{
        cursor: "pointer",
        height: props.primary ? 40 : 29,
        paddingHorizontal: props.primary ? 19 : 11,
        backgroundColor: props.primary ? ink : "#efe6d4",
      }}
    >
      <Text
        style={{
          fontFamily: book,
          fontSize: props.primary ? 16 : 14,
          letterSpacing: props.primary ? 1.3 : 0.4,
          color: props.primary ? "#fff6df" : ink,
        }}
      >
        {props.label}
      </Text>
      <If when={props.primary}>
        <Ico icon={ChevronRight} size={15} class="text-[#fff6df]" />
      </If>
    </View>
  );
}
function Key(props: { label: string; onPress: () => void; testID?: string }) {
  return (
    <View
      role="button"
      accessibilityLabel={props.label}
      testID={props.testID}
      onPress={props.onPress}
      class="px-2.5 items-center justify-center rounded-md hover:bg-black/5 active:bg-black/10"
      style={{
        cursor: "pointer",
        height: 27,
        minWidth: 31,
        borderColor: "#cbbda5",
        borderWidth: 1,
        borderBottomWidth: 2,
      }}
    >
      <Text style={{ color: ink, fontSize: 13, fontWeight: "600" }}>{props.label}</Text>
    </View>
  );
}
function Divider() {
  return <View style={{ height: 1, backgroundColor: rule }} />;
}
function Cover(props: PageState & { next: () => void }) {
  const entry = createMotion({ enter: "fadeInUp", duration: reduceMotion() ? 0 : 620 });
  return (
    <View style={{ width: pageWidth, height: pageHeight }}>
      <Landscape page={-1} />
      <View class="absolute" style={{ left: 62, top: 51 }}>
        <View style={entry.style}>
          <View class="flex-row items-center gap-3">
            <Text style={{ fontFamily: serif, fontSize: 35, letterSpacing: -0.6, color: ink }}>Sip</Text>
            <Imprint text="细品" />
          </View>
          <Text
            style={{ fontFamily: book, color: ink, fontSize: 46, letterSpacing: 1.5, lineHeight: 57, marginTop: 28 }}
          >
            {"世界，\n值得细品。"}
          </Text>
          <Text
            style={{
              fontFamily: book,
              fontSize: 17,
              letterSpacing: 1,
              color: "#584332",
              lineHeight: 30,
              marginTop: 18,
            }}
          >
            {"听 AI 播客，读海外资讯。\n从一句话，追问到一本书。"}
          </Text>
        </View>
      </View>
      <View class="absolute" style={{ left: 62, bottom: 66 }}>
        <Press
          primary
          testID={props.active() ? "onboarding-next" : undefined}
          label="翻开细品"
          onPress={props.next}
        />
      </View>
    </View>
  );
}

// ---- 播客试听与海外资讯。示例不写入媒体进度和文章已读数 ----
type PageState = { active: () => boolean };
function Podcast(props: PageState) {
  return (
    <View class="gap-1">
      <PodcastSample active={props.active} />
      <View class="flex-row items-center gap-3">
        <Press label="发现视频与播客" testID="guide-open-media" onPress={() => discover("media")} />
        <Text style={{ fontSize: 12, color: muted }}>搜索节目名，预览后再订阅</Text>
      </View>
    </View>
  );
}
const headlines = [
  { en: "Can a slower AI agent be the better teammate?", zh: "慢一点的 AI 智能体，会是更好的队友吗？" },
  { en: "What happens when a model checks its own work?", zh: "让模型检查自己的工作，会发生什么？" },
  { en: "How much context does a coding agent really need?", zh: "编程智能体究竟需要多少上下文？" },
] as const;
const readings = ["双语", "译文", "原文"] as const;
function GlobalNews(props: PageState) {
  const mode = signal(0);
  const cursor = signal(0);
  const cycle = () => mode.update((v) => (v + 1) % readings.length);
  const next = () => cursor.update((i) => (i + 1) % headlines.length);
  const previous = () => cursor.update((i) => (i + headlines.length - 1) % headlines.length);
  keymap.bind(
    { t: () => props.active() && cycle(), j: () => props.active() && next(), k: () => props.active() && previous() },
    { when: "notEditing" },
  );
  return (
    <View class="gap-3">
      <View class="flex-row items-center justify-between">
        <Text style={{ fontSize: 12, letterSpacing: 1, color: muted }}>科技资讯 · 双语示例</Text>
        <Text style={{ fontFamily: serif, fontSize: 15, color: muted }}>{`0${cursor() + 1}   /   03`}</Text>
      </View>
      <View style={{ height: 96 }} class="justify-center gap-2">
        <If when={mode() !== 1}>
          <Text style={{ fontFamily: serif, fontSize: 24, color: ink, lineHeight: 27 }}>
            {headlines[cursor()].en}
          </Text>
        </If>
        <If when={mode() !== 2}>
          <Text style={{ fontFamily: book, fontSize: 18, color: steps[1].color, lineHeight: 24 }}>
            {headlines[cursor()].zh}
          </Text>
        </If>
      </View>
      <View class="flex-row items-center gap-2">
        <Key label="J" testID="guide-j" onPress={next} />
        <Text style={{ fontSize: 13, color: muted }}>下一篇</Text>
        <Key label="K" testID="guide-k" onPress={previous} />
        <Text style={{ fontSize: 13, color: muted }}>上一篇</Text>
        <View class="flex-1" />
        <Key label="T" testID="guide-translate" onPress={cycle} />
        <Text style={{ fontSize: 13, color: ink }}>{`切换语言 · ${readings[mode()]}`}</Text>
      </View>
      <Divider />
      <Text style={{ color: muted, fontSize: 13, lineHeight: 20 }}>
        订阅海外博客或逛 Hacker News；正文外链右键可「抓取」剪藏。
      </Text>
      <View class="flex-row items-center gap-3">
        <Press label="浏览独立博客" testID="guide-open-blogs" onPress={() => discover("blogs")} />
        <Press label={mod + "K  全库搜索"} onPress={search} />
      </View>
    </View>
  );
}

// ---- 以同一段内容对照五套主题的浅色与深色 ----
const modes = [
  { id: "system", label: "跟随系统", icon: Monitor },
  { id: "light", label: "浅色", icon: Sun },
  { id: "dark", label: "深色", icon: Moon },
] as const;
function Appearance() {
  const preview = signal<number | null>(null);
  const picked = () => SIP_THEMES.findIndex((theme) => theme.id === activeThemeId());
  const showing = () => preview() ?? picked();
  const theme = () => SIP_THEMES[showing()] ?? SIP_THEMES[0];
  return (
    <View class="gap-3">
      <View class="flex-row gap-2">
        <Each of={["light", "dark"] as const}>
          {(scheme) => {
            const p = () => theme()[scheme()];
            const label = () => (scheme() === "light" ? "浅色" : "深色");
            return (
              <View
                class="flex-1 rounded-lg px-3 py-3 gap-2"
                style={{ backgroundColor: p().list, borderWidth: 1, borderColor: p().border }}
              >
                <View class="flex-row items-center justify-between">
                  <Text style={{ fontSize: 11, fontWeight: "600", color: p().accentText }}>AI 播客</Text>
                  <Text style={{ fontSize: 11, color: p().muted }}>{label()}</Text>
                </View>
                <View class="gap-1">
                  <Text style={{ fontSize: 17, fontFamily: book, color: p().ink }}>快一点，还是稳一点？</Text>
                  <Text style={{ fontSize: 13, fontFamily: serif, color: p().muted }}>
                    The faster one missed a step.
                  </Text>
                </View>
                <View class="flex-row gap-2 items-center">
                  <View class="rounded-full" style={{ width: 8, height: 8, backgroundColor: p().accentDot }} />
                  <View class="flex-1 rounded-full" style={{ backgroundColor: p().border, height: 4 }}>
                    <View style={{ height: 4, width: "62%", backgroundColor: p().accentDot, borderRadius: 3 }} />
                  </View>
                  <Text style={{ fontSize: 10, color: p().muted }}>0:04</Text>
                </View>
              </View>
            );
          }}
        </Each>
      </View>
      <View class="flex-row gap-2">
        <Each of={SIP_THEMES}>
          {(t, i) => {
            const selected = () => activeThemeId() === t().id;
            return (
              <View
                class="flex-1 gap-1.5 items-center py-1 active:opacity-70"
                role="button"
                accessibilityLabel={t().name}
                testID={`guide-theme-${i()}`}
                accessibilityState={{ selected: selected() }}
                style={{ cursor: "pointer" }}
                onMouseEnter={() => preview.set(i())}
                onMouseLeave={() => preview.set(null)}
                onPress={() => {
                  preview.set(null);
                  if (!selected()) void setAppTheme(t().id);
                }}
              >
                <View
                  class="flex-row rounded-lg overflow-hidden"
                  style={{
                    width: "100%",
                    height: 41,
                    borderWidth: 2,
                    borderColor: showing() === i() ? t().light.accentDot : rule,
                  }}
                >
                  <View class="flex-1 items-center justify-center" style={{ backgroundColor: t().light.accentDot }}>
                    <Text style={{ fontFamily: serif, fontSize: 18, color: "#fff" }}>Aa</Text>
                  </View>
                  <View class="flex-1 items-center justify-center" style={{ backgroundColor: t().dark.list }}>
                    <Text style={{ fontFamily: book, fontSize: 17, color: t().dark.accentDot }}>品</Text>
                  </View>
                </View>
                <Text
                  style={{
                    fontSize: 12,
                    color: selected() ? t().light.accentText : muted,
                    fontWeight: selected() ? "700" : "400",
                  }}
                >
                  {t().name}
                </Text>
                <View
                  style={{ width: 14, height: 2, backgroundColor: selected() ? t().light.accentDot : "transparent" }}
                />
              </View>
            );
          }}
        </Each>
      </View>
      <View class="flex-row gap-2">
        <Each of={modes}>
          {(m) => (
            <View
              role="button"
              accessibilityLabel={m().label}
              accessibilityState={{ selected: activeColorMode() === m().id }}
              class="flex-1 flex-row items-center justify-center gap-2 py-2 rounded-md hover:bg-black/5 active:opacity-60"
              style={{
                borderWidth: 1,
                borderColor: activeColorMode() === m().id ? theme().light.accentDot : rule,
                cursor: "pointer",
              }}
              onPress={() => void setAppColorMode(m().id)}
            >
              <Ico icon={m().icon} size={14} class="text-[#292c27]" />
              <Text style={{ fontSize: 13, color: ink }}>{m().label}</Text>
            </View>
          )}
        </Each>
      </View>
      <Text style={{ color: muted, fontSize: 12 }}>{`${theme().name}   ·   悬停预览，点击应用到整个界面`}</Text>
    </View>
  );
}

// ---- 第三章，固定示例与本机真实状态分开 ----
const questions = [
  {
    q: "这句话什么意思？",
    a: "两个智能体做同一件事。先交卷的漏了一步，另一个发现了疏漏。如果只比速度，就看不出谁做得更仔细。",
  },
  {
    q: "怎么验证结果？",
    a: "先写下任务必须完成的步骤。检查两份结果有没有遗漏，再把返工时间算进去，比较真正完成任务用了多久。",
  },
] as const;
function Autumn() {
  const choice = signal(0);
  const installed = () =>
    unifiedSettings()?.localModels?.some((model) => model.id === "qwen3-asr" && model.installed);
  const ready = () => installed() && unifiedSettings()?.crispasrInstalled;
  return (
    <View class="gap-2">
      <Text style={{ fontFamily: book, fontSize: 19, color: ink, letterSpacing: 0.3 }}>
        “快的那个漏了一步，慢的那个发现了。”
      </Text>
      <View class="flex-row items-center gap-2">
        <Text style={{ fontSize: 12, color: muted }}>播客示例</Text>
        <Each of={questions}>
          {(item, i) => (
            <View
              role="button"
              testID={`guide-question-${i()}`}
              accessibilityLabel={item().q}
              accessibilityState={{ selected: choice() === i() }}
              class="rounded-md px-3 py-2 hover:opacity-80 active:opacity-60"
              style={{ cursor: "pointer", backgroundColor: choice() === i() ? "#f3e1ce" : "#f2ecdf" }}
              onPress={() => choice.set(i())}
            >
              <Text style={{ fontSize: 13, color: choice() === i() ? seal : muted }}>{item().q}</Text>
            </View>
          )}
        </Each>
      </View>
      <View style={{ height: 56 }}>
        <Text testID="guide-answer" style={{ fontSize: 14, lineHeight: 23, color: "#544a3e" }}>
          {questions[choice()].a}
        </Text>
      </View>
      <Divider />
      <View class="flex-row items-center gap-3">
        <View class="flex-1 gap-1">
          <Text style={{ fontFamily: book, fontSize: 17, color: ink }}>AI 伴读</Text>
          <Text style={{ fontSize: 13, color: muted }}>
            {hasAiReady()
              ? "已就绪。在节目、文章或书中选文追问。"
              : agentsScanning()
                ? "正在检测本机 AI…"
                : "连接 AI 后，在节目、文章或书中选文追问。"}
          </Text>
        </View>
        <Press label="发现图书" testID="guide-open-books" onPress={() => discover("books")} />
        <Press
          label="AI 设置"
          onPress={() => {
            close();
            openSettingsPage("ai");
          }}
        />
      </View>
      <View class="flex-row items-center gap-3">
        <View class="flex-1 gap-1">
          <Text style={{ fontFamily: book, fontSize: 17, color: ink }}>离线转写</Text>
          <Text style={{ fontSize: 13, color: muted, lineHeight: 19 }}>
            {ready()
              ? "已就绪。可在本机为视频和播客生成字幕。"
              : installed()
                ? "还需约 20 MB 的识别引擎。"
                : "模型约 960 MB，识别引擎约 20 MB。"}
          </Text>
        </View>
        <If when={!ready()}>
          <Press label={installed() ? "下载引擎" : "下载模型"} onPress={() => void downloadGuideModel()} />
        </If>
      </View>
    </View>
  );
}

// ---- 画、文字与书沟在同一页上，目录留在翻页层外 ----
function Chapter(props: PageState & { index: number; back: () => void; next: () => void }) {
  const current = steps[props.index];
  return (
    <View class="flex-row" style={{ width: pageWidth, height: pageHeight, backgroundColor: leaf }}>
      <Landscape page={props.index} />
      <View class="flex-1" style={{ paddingHorizontal: 40, paddingTop: 34, paddingBottom: 26 }}>
        <Image
          src={paper}
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: pageWidth - plateWidth,
            height: pageHeight,
            opacity: 0.17,
            pointerEvents: "none",
          }}
        />
        <View class="flex-row items-center gap-3">
          <Imprint color={current.color} text={current.season} />
          <Text style={{ fontFamily: book, fontSize: 14, letterSpacing: 1.8, color: current.color }}>
            {current.label}
          </Text>
        </View>
        <Text
          role="header"
          style={{
            fontFamily: book,
            fontSize: 31,
            letterSpacing: 1.7,
            color: ink,
            marginTop: 14,
            marginBottom: 19,
          }}
        >
          {current.title}
        </Text>
        <View class="flex-1">
          <If when={props.index === 0}>{() => <Podcast active={props.active} />}</If>
          <If when={props.index === 1}>{() => <GlobalNews active={props.active} />}</If>
          <If when={props.index === 2}>{() => <Autumn />}</If>
          <If when={props.index === 3}>{() => <Appearance />}</If>
        </View>
        <View class="flex-row items-center justify-between">
          <View
            role="button"
            testID={props.active() ? "onboarding-back" : undefined}
            onPress={props.back}
            class="flex-row items-center gap-1 py-2 hover:opacity-75 active:opacity-60"
            style={{ cursor: "pointer" }}
          >
            <Ico icon={ChevronLeft} size={14} class="text-[#6a6154]" />
            <Text style={{ fontFamily: book, fontSize: 15, color: muted }}>
              {props.index === 0 ? "回到封面" : "上一章"}
            </Text>
          </View>
          <View class="flex-row items-center gap-4">
            <If when={props.index === 3}>
              <View
                role="button"
                testID="onboarding-finish"
                onPress={close}
                class="py-2 hover:opacity-70 active:opacity-60"
                style={{ cursor: "pointer" }}
              >
                <Text style={{ fontFamily: book, fontSize: 15, color: muted }}>完成</Text>
              </View>
            </If>
            <Press
              primary
              testID={props.active() ? "onboarding-next" : undefined}
              label={props.index === 3 ? "去探索发现" : "下一章"}
              onPress={props.next}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

function ReadingGuide() {
  // 新页先铺在底层。旧页只留到卷边离开，避免原生快照切换时露出空白底色。
  const layers = signal([-1]);
  const page = () => layers()[0];
  const direction = () => (page() < layers()[1] ? -1 : 1);
  const progress = new AnimatedValue(0);
  const opacity = progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  cleanup(() => progress.stop());
  const turn = (target: number) => {
    if (target === page() || target < -1 || target >= steps.length) return;
    progress.set(0);
    if (reduceMotion()) {
      layers.set([target]);
      return;
    }
    const pair = [target, page()];
    layers.set(pair);
    void Animated.timing(progress, { toValue: 1, duration: shadersAvailable() ? 510 : 210, easing: "linear" }).start(
      ({ finished }) => {
        if (finished && layers() === pair) layers.set([target]);
      },
    );
  };
  const back = () => turn(page() - 1);
  const forward = () => turn(page() + 1);
  const next = () => (page() === steps.length - 1 ? discover() : forward());
  keymap.bind({ left: back, right: forward, "mod+k": search }, { when: "notEditing" });

  return (
    <SipDialog
      raw
      width={pageWidth + 2}
      height={pageHeight + navHeight + 2}
      title="细品使用指南"
      testID="onboarding-overlay"
      onClose={close}
      backdropTone="dark"
    >
      <View class="flex-1" style={{ backgroundColor: leaf }}>
        <View style={{ width: pageWidth, height: pageHeight, overflow: "hidden" }}>
          <Each of={layers()}>
            {(index) => {
              const active = () => index() === page();
              return (
                <ShaderEffect
                  source={shadersAvailable() && !reduceMotion() ? pageTurn : undefined}
                  progress={active() ? 0 : progress}
                  uniforms={{ direction: direction() }}
                  accessibilityElementsHidden={!active()}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: pageWidth,
                    height: pageHeight,
                    pointerEvents: active() ? "auto" : "none",
                    opacity: active() || shadersAvailable() ? 1 : opacity,
                  }}
                >
                  {index() < 0 ? (
                    <Cover active={active} next={next} />
                  ) : (
                    <Chapter active={active} index={index()} back={back} next={next} />
                  )}
                </ShaderEffect>
              );
            }}
          </Each>
        </View>
        <View
          role="button"
          testID="onboarding-skip-btn"
          accessibilityLabel="关闭指南"
          onPress={close}
          class="absolute rounded-full items-center justify-center hover:opacity-80 active:opacity-60"
          style={{ top: 16, right: 16, width: 30, height: 30, cursor: "pointer", backgroundColor: "#f4ecdb" }}
        >
          <Ico icon={X} size={15} class="text-[#4c4338]" />
        </View>
        <View
          role="navigation"
          class="flex-row items-center justify-center"
          style={{ height: navHeight, borderTopWidth: 1, borderTopColor: rule, backgroundColor: "#f3ecdc" }}
        >
          <Each of={steps}>
            {(chapter, i) => (
              <View
                role="button"
                testID={`onboarding-chapter-${i()}`}
                accessibilityLabel={chapter().label}
                accessibilityState={{ current: page() === i() ? "step" : false }}
                onPress={() => turn(i())}
                class="flex-row gap-3 items-center justify-center hover:bg-black/5 active:opacity-70"
                style={{ cursor: "pointer", width: 184, height: navHeight }}
              >
                <Text style={{ fontFamily: serif, fontSize: 16, color: chapter().color }}>{`0${i() + 1}`}</Text>
                <Text
                  style={{
                    fontFamily: book,
                    letterSpacing: 1,
                    fontSize: 15,
                    fontWeight: page() === i() ? "700" : "400",
                    color: page() === i() ? chapter().color : "#514932",
                  }}
                >
                  {chapter().label}
                </Text>
                <If when={page() === i()}>
                  <View
                    style={{
                      position: "absolute",
                      bottom: 0,
                      height: 2,
                      width: 44,
                      backgroundColor: chapter().color,
                    }}
                  />
                </If>
              </View>
            )}
          </Each>
        </View>
      </View>
    </SipDialog>
  );
}

export function OnboardingOverlay() {
  return <If when={onboardingOpen()}>{() => <ReadingGuide />}</If>;
}
