/**
 * [INPUT]: Popup 根层菜单和 videoArtifacts 的风格、语言与配对规则。
 * [OUTPUT]: VideoChoice 选择单项。VideoStylePicker 可改写风格。VideoLanguages 联动主副语言。
 * [POS]: 设置、伴读和重绘共用同一组提示。调用方决定只用一次或保存为默认。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { VIDEO_CREATIVE_STYLES, VIDEO_LANGUAGES, type VideoLanguage, videoLanguages } from "../utils/videoArtifacts";
import { Check, ChevronDown, Ico } from "./Icons";
import { Popup, popupAnchor, SipPopoverCard } from "./Popup";
import { SipButton } from "./SipButton";

export function VideoChoice<T extends string>(props: {
  label: string;
  items: readonly { id: T; label: string }[];
  selected: () => T;
  onSelect: (id: T) => void;
  above?: boolean;
  testID?: string;
}) {
  const open = signal(false);
  const anchor = popupAnchor();
  const title = () => props.items.find((v) => v.id === props.selected())?.label ?? props.selected();
  return (
    <View class="flex-1 min-w-0">
      <View
        ref={anchor.ref}
        role="button"
        accessibilityLabel={props.label + " " + title()}
        testID={props.testID}
        style={{ cursor: "pointer", height: 30 }}
        class="flex-row items-center gap-1.5 px-2 rounded-md bg-secondary/70 hover:bg-secondary active:opacity-75"
        onPress={() => open.set(!open())}
      >
        <Text class="text-[11px] text-muted-foreground">{props.label}</Text>
        <Text class="flex-1 min-w-0 line-clamp-1 text-[11px] font-medium text-foreground">{title()}</Text>
        <Ico icon={ChevronDown} size={11} class="text-muted-foreground" />
      </View>
      <If when={open()}>
        <Popup anchor={anchor} above={props.above} align="start" close={() => open.set(false)}>
          <SipPopoverCard style={{ width: 180 }}>
            <Scroll style={{ height: Math.min(props.items.length, 9) * 29 }}>
              <Each of={props.items}>
                {(item) => (
                  <View
                    role="button"
                    style={{ cursor: "pointer", height: 29, flexShrink: 0 }}
                    class="flex-row items-center gap-2 px-2 rounded-md hover:bg-secondary active:opacity-75"
                    onPress={() => { props.onSelect(item().id); open.set(false); }}
                  >
                    <Text class="flex-1 min-w-0 text-[12px] text-foreground line-clamp-1">{item().label}</Text>
                    <If when={props.selected() === item().id}>
                      <Ico icon={Check} size={12} class="text-foreground" />
                    </If>
                  </View>
                )}
              </Each>
            </Scroll>
          </SipPopoverCard>
        </Popup>
      </If>
    </View>
  );
}

// 预设的 id 就是传给导演的原文。改写后仍保留全文，菜单只显示短名称。
export function VideoStylePicker(props: {
  selected: () => string;
  onSelect: (hint: string) => void;
  above?: boolean;
}) {
  const editing = signal(false);
  const preset = () => VIDEO_CREATIVE_STYLES.find((style) => style.id === props.selected());
  const hint = () => props.selected() === "auto" ? "" : props.selected();
  return (
    <View class="gap-1.5">
      <View class="flex-row items-center gap-2">
        <VideoChoice label="风格" testID="video-style" above={props.above}
          items={VIDEO_CREATIVE_STYLES} selected={() => preset()?.id ?? "自定义"}
          onSelect={props.onSelect} />
        <SipButton size="xs" variant="ghost" label={() => editing() ? "收起提示" : "编辑提示"}
          onPress={() => editing.set(!editing())} />
      </View>
      <If when={!editing()}>
        <Text class="text-[11px] text-muted-foreground line-clamp-2">{preset()?.desc ?? hint()}</Text>
      </If>
      <If when={editing()}>
        <View class="rounded-md border border-border bg-background px-2 py-1.5">
          <Input multiline testID="video-style-input" value={hint()}
            onChange={(e) => props.onSelect(e.value || "auto")}
            placeholder="描述画面和动作，留空让模型自由发挥"
            style={{ height: 78, fontSize: 12, lineHeight: 18 }} class="text-foreground" />
        </View>
      </If>
    </View>
  );
}

export function VideoLanguages(props: {
  primary: () => VideoLanguage;
  secondary: () => VideoLanguage;
  bilingual: () => boolean;
  voice: () => boolean;
  onChange: (values: { primaryLang: VideoLanguage; secondaryLang: VideoLanguage }) => void;
  above?: boolean;
}) {
  return (
    <View class="gap-1">
      <View class="flex-row gap-2">
        <VideoChoice
          label="主语言" testID="video-primary" above={props.above}
          items={VIDEO_LANGUAGES} selected={props.primary}
          onSelect={(value) => props.onChange(videoLanguages(value, props.secondary() === value ? props.primary() : props.secondary()))}
        />
        <If when={props.bilingual()}>
          <VideoChoice
            label="副字幕" testID="video-secondary" above={props.above}
            items={VIDEO_LANGUAGES.filter((v) => v.id !== props.primary())}
            selected={props.secondary}
            onSelect={(value) => props.onChange(videoLanguages(props.primary(), value))}
          />
        </If>
      </View>
      <If when={props.primary() !== "zh" && props.voice()}>
        <Text class="text-[11px] text-muted-foreground">英语优先用已配置的豆包，其他语言自动匹配 Edge 或系统音色。</Text>
      </If>
    </View>
  );
}
