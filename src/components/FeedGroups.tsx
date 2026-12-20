/**
 * [INPUT]: appStore 提供分组顺序、跨模态订阅索引和修改操作。sipApi 把顺序写入书库。
 * [OUTPUT]: FeedGroups 编辑分组。SubscriptionMark 用首字占位，原生头像加载完成后覆盖。SubscriptionActionDialog 提供全类型统一重命名与新建分组并移入弹窗。导出 openSubscriptionManager 与预设状态供侧栏/命令面板直达订阅整理台。
 * [POS]: 设置页和侧栏弹窗共用。排序不改变分组成员。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, List, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  createFeedFolder,
  deleteFeedFolder,
  feedFolders,
  groupIndex,
  moveObsidianSourceToFolder,
  renameFeedFolder,
  updateMediaShowMeta,
  updatePersonalFeedMeta,
  updateQiaomuSourceMeta,
} from "../store/appStore";
import { ChevronDown, ChevronUp, Folder, Ico } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const swatches = [
  ["#F5DFCA","#82421E"],["#DFE7F5","#394F75"],["#D7E8DC","#345943"],
  ["#EAE2F2","#5D447C"],["#F1DADB","#854143"],["#E0E9E9","#315860"],
];

const FAVICON_SKIP_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "mp.weixin.qq.com",
  "feedburner.com",
  "feeds.feedburner.com",
]);

/** Derives a crisp 64px site favicon URL from a channel's siteUrl or feed URL, skipping non-brand relays. */
export function resolveSiteFaviconUrl(
  siteUrl?: string | null,
  fallbackUrl?: string | null
): string | null {
  for (const raw of [siteUrl, fallbackUrl]) {
    const clean = (raw ?? "").trim();
    if (!clean) continue;
    try {
      const normalized = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
      const host = new URL(normalized).hostname.toLowerCase();
      if (!host || !host.includes(".") || FAVICON_SKIP_HOSTS.has(host)) continue;
      return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
    } catch {
      continue;
    }
  }
  return null;
}

export function SubscriptionMark(p:{id:string; title:string; cover?:string|null; size?:number}) {
  const loaded=signal("");
  const size=p.size ?? 18;
  const color=()=>swatches[Array.from(p.id).reduce((h,c)=>(h*31+c.charCodeAt(0))>>>0,0)%swatches.length];
  const initial=()=>p.title.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() || Array.from(p.title.trim())[0] || "·";
  return <View class="items-center justify-center overflow-hidden"
    style={{width:size,height:size,borderRadius:size*0.26,flexShrink:0,backgroundColor:color()[0]}}>
    <If when={!p.cover || loaded()!==p.cover}>
      <Text style={{fontSize:size*0.58,fontWeight:"600",color:color()[1]}}>{initial()}</Text>
    </If>
    <If when={p.cover}>
      {src=><Image src={src()} fadeDuration={0} onLoad={()=>loaded.set(src())} onError={()=>loaded.set("")}
        class="absolute inset-0 object-cover" style={{width:size,height:size}}/>}
    </If>
  </View>;
}

export const groupDialogOpen=signal(false);

export type SubscriptionFilterKind =
  | "all"
  | "qiaomu"
  | "rss"
  | "social"
  | "show"
  | "obsidian"
  | "unsubscribed";

export interface SubscriptionManagerPreset {
  tab: "subscriptions" | "groups";
  kind?: SubscriptionFilterKind;
  platform?: string;
  group?: string;
  nonce: number;
}

export const subscriptionManagerPreset = signal<SubscriptionManagerPreset>({
  tab: "groups",
  kind: "all",
  platform: "",
  group: "",
  nonce: 0,
});

export function openSubscriptionManager(preset?: {
  tab?: "subscriptions" | "groups";
  kind?: SubscriptionFilterKind;
  platform?: string;
  group?: string;
}) {
  subscriptionManagerPreset.update((prev) => ({
    tab: preset?.tab ?? "subscriptions",
    kind: preset?.kind ?? "all",
    platform: preset?.platform ?? "",
    group: preset?.group ?? "",
    nonce: prev.nonce + 1,
  }));
  groupDialogOpen.set(true);
}
export type SubscriptionActionTarget =
  | { kind: "qiaomu"; id: string; title: string; originalName?: string; groupName?: string }
  | { kind: "rss" | "social"; id: string; title: string; groupName?: string }
  | { kind: "show"; id: string; title: string; groupName?: string }
  | { kind: "obsidian"; id: string; title: string; groupName?: string };

export const subscriptionActionState = signal<{
  mode: "rename" | "new-folder";
  target: SubscriptionActionTarget;
} | null>(null);

export function SubscriptionActionDialog() {
  const inputVal = signal("");
  const busy = signal(false);
  const activeKey = signal("");

  function close() {
    if (busy()) return;
    subscriptionActionState.set(null);
    activeKey.set("");
    inputVal.set("");
  }

  async function applyMove(target: SubscriptionActionTarget, groupName: string) {
    if (target.kind === "qiaomu") {
      await updateQiaomuSourceMeta(target.id, { group: groupName });
    } else if (target.kind === "rss" || target.kind === "social") {
      await updatePersonalFeedMeta(target.id, target.title, groupName);
    } else if (target.kind === "show") {
      await updateMediaShowMeta(target.id, { group: groupName });
    } else if (target.kind === "obsidian") {
      await moveObsidianSourceToFolder(target.id, groupName);
    }
  }

  async function submit(overrideName?: string) {
    const state = subscriptionActionState();
    if (!state || busy()) return;
    const raw = overrideName !== undefined ? overrideName : inputVal().trim();
    if (state.mode === "new-folder" && !raw) return;
    if (state.mode === "rename" && overrideName === undefined && !raw) return;
    busy.set(true);
    try {
      if (state.mode === "rename") {
        const t = state.target;
        if (t.kind === "qiaomu") {
          await updateQiaomuSourceMeta(t.id, { name: raw });
        } else if (t.kind === "rss" || t.kind === "social") {
          await updatePersonalFeedMeta(t.id, raw, t.groupName || "");
        } else if (t.kind === "show") {
          await updateMediaShowMeta(t.id, { title: raw });
        }
      } else {
        await applyMove(state.target, raw);
      }
      subscriptionActionState.set(null);
      activeKey.set("");
      inputVal.set("");
    } finally {
      busy.set(false);
    }
  }

  return (
    <If when={subscriptionActionState()}>
      {(state) => {
        const cur = state();
        if (!cur) return <View />;
        const key = `${cur.mode}:${cur.target.kind}:${cur.target.id}`;
        if (activeKey() !== key) {
          activeKey.set(key);
          inputVal.set(cur.mode === "rename" ? cur.target.title : "");
        }
        const canResetOriginal =
          cur.mode === "rename" &&
          cur.target.kind === "qiaomu" &&
          Boolean((cur.target as Extract<SubscriptionActionTarget, { kind: "qiaomu" }>).originalName) &&
          (cur.target as Extract<SubscriptionActionTarget, { kind: "qiaomu" }>).originalName !==
            cur.target.title;
        return (
          <SipDialog
            size="sm"
            testID="subscription-action-dialog"
            title={() => (state()?.mode === "rename" ? "重命名订阅" : "新建分组并移入")}
            subtitle={() =>
              state()?.mode === "rename"
                ? "仅保存在本地，远端同步不会覆盖"
                : `为「${state()?.target.title ?? ""}」创建并归入新分组`
            }
            closeDisabled={busy}
            onClose={close}
            footerLeft={
              canResetOriginal ? (
                <SipButton
                  label="恢复原名"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onPress={() => void submit("")}
                />
              ) : undefined
            }
            footerRight={
              <>
                <SipButton
                  label="取消"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onPress={close}
                />
                <SipButton
                  testID="subscription-action-confirm"
                  label={state().mode === "rename" ? "保存" : "创建并移入"}
                  size="sm"
                  variant="primary"
                  loading={busy}
                  disabled={() => !inputVal().trim()}
                  onPress={() => void submit()}
                />
              </>
            }
          >
            <Input
              testID="subscription-action-input"
              class={inputClass}
              value={inputVal()}
              autoFocus
              placeholder={state().mode === "rename" ? "输入新名称" : "输入新分组名称，例如 AI 前沿"}
              onChange={(e) => inputVal.set(e.value)}
              onSubmit={() => void submit()}
            />
          </SipDialog>
        );
      }}
    </If>
  );
}

export const groupTitle="text-[14px] font-semibold text-foreground";
export const groupHint="text-[12px] text-muted-foreground";
export const inputClass="flex-1 min-w-0 border border-border rounded-lg px-3 py-2 text-[13px] bg-secondary text-foreground";

export function FeedGroups() {
  const value=signal("");
  const editing=signal("");
  const removing=signal("");
  const busy=signal(false);
  const error=signal("");
  function reset(name=""){
    value.set(name);
    editing.set(name);
    removing.set("");
    error.set("");
  }
  async function run(action:()=>Promise<boolean>){
    if(busy())return;
    busy.set(true);
    error.set("");
    try {
      if(await action())reset();
      else error.set("未能保存，请重试");
    } catch { error.set("未能保存，请重试"); }
    finally {busy.set(false);}
  }
  function submit(){
    const name=value().trim();
    if(!name || busy())return;
    if(name===editing())return reset();
    if(feedFolders().includes(name))return error.set("已有这个分组，请换个名称");
    void run(()=>editing()?renameFeedFolder(editing(),name):createFeedFolder(name));
  }
  async function move(name:string,up:boolean){
    if(busy())return;
    busy.set(true);
    error.set("");
    try{feedFolders.set((await sipApi.moveFolder(name,up)).folders);}
    catch{error.set("排序失败，请重试");}
    finally{busy.set(false);}
  }
  return <View class="gap-2.5">
    <If when={!!removing()} else={
      <View class="flex-row items-center gap-2">
        <Input class={inputClass} testID="group-name" placeholder="分组名称" value={value()}
          onChange={e=>{value.set(e.value);error.set("");}} onSubmit={submit}/>
        <If when={!!editing()}><SipButton label="取消" variant="ghost" size="sm" onPress={()=>reset()}/></If>
        <SipButton testID="group-submit" label={()=>editing()?"保存":"新建分组"} size="sm" variant="primary"
          loading={busy} disabled={()=>!value().trim()} onPress={submit}/>
      </View>
    }>
      <View class="gap-2">
        <Text class={groupTitle+" line-clamp-1"}>删除「{removing()}」？</Text>
        <View class="flex-row items-center gap-2">
          <SipButton label="取消" size="sm" variant="ghost" onPress={()=>reset()}/>
          <If when={!!groupIndex().get(removing())?.feeds.length}>
            <SipButton label="同时取消 RSS 订阅" size="sm" disabled={busy}
              onPress={()=>run(()=>deleteFeedFolder(removing(),true))}/>
          </If>
          <SipButton testID="group-keep" label="仅删分组，保留订阅" size="sm" variant="primary"
            disabled={busy} onPress={()=>run(()=>deleteFeedFolder(removing()))}/>
        </View>
      </View>
    </If>
    <If when={!!error()}><Text class="text-[12px] text-[#BD392A]">{error()}</Text></If>
    <If when={feedFolders().length>0} else={
      <Text class={groupHint}>把文章、视频和播客放进同一组，例如「设计」或「英语」。</Text>
    }>
      <List testID="group-list" each={feedFolders()} estimatedItemSize={41}
        style={{height:Math.min(5,feedFolders().length)*41}} keyExtractor={name=>name}>
        {(name,index)=>{
          const members=()=>groupIndex().get(name());
          const count=()=>
            (members()?.feeds.length || 0) +
            (members()?.socials.length || 0) +
            (members()?.qiaomu.length || 0) +
            (members()?.shows.length || 0) +
            (members()?.obsidian.length || 0);
          return <View class="flex-row items-center gap-2 border-b border-border" style={{height:41}}>
            <Ico icon={Folder} size={14} class="text-muted-foreground"/>
            <Text class="flex-1 min-w-0 line-clamp-1 text-[13px] font-medium text-foreground">{name()}</Text>
            <Text class={groupHint+" tabular-nums"}>{count()} 项</Text>
            <Each of={["up","down"]}>{dir=>{
              const up=()=>dir()==="up";
              const off=()=>busy()||(up()?index()===0:index()===feedFolders().length-1);
              return <View testID={`group-${dir()}-${index()}`} role="button" accessibilityLabel={up()?"上移":"下移"}
                style={{width:24,height:26,opacity:off()?0.25:1,cursor:off()?"default":"pointer"}}
                class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                onPress={()=>{if(!off())void move(name(),up());}}>
                <Ico icon={up()?ChevronUp:ChevronDown} size={14} class="text-muted-foreground"/>
              </View>;
            }}</Each>
            <SipButton testID={"group-edit-"+index()} label="改名" size="xs" variant="ghost" disabled={busy} onPress={()=>reset(name())}/>
            <SipButton testID={"group-remove-"+index()} label="删除" size="xs" variant="ghost" disabled={busy}
              onPress={()=>{reset();removing.set(name());}}/>
          </View>;
        }}
      </List>
    </If>
  </View>;
}
