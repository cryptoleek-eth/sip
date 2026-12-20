/**
 * [INPUT]: 从 appStore 读取订阅。sipApi 提供本机目录建议、选取和导出。SipDialog 提供统一弹窗壳。
 * [OUTPUT]: SettingsObsidianSection、LocalFolderDialog 与弹窗开关。
 * [POS]: 发现、订阅设置和侧栏共用本地文件夹流程。确认添加后才读取正文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, openUrl, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  addLocalFolder, editLocalFolder, notify, obsidianSources, selectChannel, unmountObsidianSource,
} from "../store/appStore";
import type { ObsidianSource, SuggestedFolder } from "../types";
import { Check, Copy, ExternalLink, FolderOpen, FolderPlus, Plus } from "./Icons";
import { QIAOMU_CLIPPER_STORE_URL } from "./SettingsClipperCard";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

type Choice = SuggestedFolder & { parent: string };
const visible = signal(false);
const editing = signal<ObsidianSource | null>(null);
const removing = signal(false);
const busy = signal(false);
const searching = signal(false);
const choices = signal<Choice[]>([]);
const path = signal("");
const name = signal("");
const write = signal(false);
const error = signal("");
let request = 0;

export function dismissFolderDialog() {
  if (!visible()) return false;
  if (!busy()) {
    request++;
    visible.set(false);
    choices.set([]);
  }
  return true;
}

export function showFolderDialog(source?: ObsidianSource, remove = false) {
  const id = ++request;
  editing.set(source ?? null);
  removing.set(remove);
  path.set(source?.folderPath ?? "");
  name.set(source?.name ?? "");
  write.set(source?.writebackMode === "managed_block");
  error.set("");
  choices.set([]);
  visible.set(true);
  if (source) return;
  searching.set(true);
  void sipApi.discoverObsidianVaults().then(({vaults}) => {
    if (id !== request) return;
    const connected = obsidianSources();
    choices.set(vaults.flatMap(v => v.suggestedFolders.map(f => ({...f, parent:v.name})))
      .filter(f => !connected.some(s => s.folderPath === f.path || (s.recursive && (f.path.startsWith(s.folderPath + "/") || f.path.startsWith(s.folderPath + "\\"))))));
  }).catch(() => {}).finally(() => { if (id === request) searching.set(false); });
}

function normalizeFolderPath(folder: string): string {
  const trimmed = folder.trim();
  if (/^[A-Za-z]:[\\/]+$/.test(trimmed)) return trimmed.slice(0, 2) + "\\";
  return trimmed.replace(/[\\/]+$/, "");
}

function choose(folder: string) {
  const clean = normalizeFolderPath(folder);
  error.set("");
  if (!clean) { error.set("请选择保存文章的文件夹"); return; }
  const editingId = editing()?.id;
  const existing = obsidianSources().find(s => s.folderPath === clean && s.id !== editingId);
  if (existing) { error.set(`已订阅「${existing.name}」`); return; }
  path.set(clean);
  if (!editingId || !name().trim()) {
    const leaf = clean.split(/[\\/]/).filter(Boolean).pop() ?? clean;
    name.set(leaf);
  }
}

async function browse() {
  const id = request;
  try {
    const result = await sipApi.pickLocalFolder("选择保存 Markdown 文章或笔记的文件夹");
    if (id === request && result.path) choose(result.path);
  } catch (e) {
    if (id === request) error.set(String(e));
  }
}

async function save() {
  if (busy()) return;
  busy.set(true);
  error.set("");
  let done = false;
  try {
    const src = editing();
    if (src && removing()) {
      if (!await unmountObsidianSource(src.id)) { error.set("取消订阅失败，请重试"); return; }
    } else if (src) {
      await editLocalFolder({ id:src.id, name:name().trim(), writebackMode:write() ? "managed_block" : "readonly", folderPath: path() });
    } else {
      await addLocalFolder(path(), name().trim());
    }
    done = true;
  } catch (e) {
    error.set(String(e));
  } finally {
    busy.set(false);
    if (done) dismissFolderDialog();
  }
}

const title = "text-[14px] font-semibold text-foreground";
const hint = "text-[12px] leading-[19px] text-muted-foreground";
const row = "flex-row items-center gap-3 py-2.5 border-t border-border";

export function LocalFolderDialog() {
  return (
    <If when={visible()}>
      <SipDialog
        width={500}
        testID="folder-dialog"
        closeTestID="folder-close"
        closeDisabled={busy}
        dismissOnBackdrop={() => !busy()}
        onClose={dismissFolderDialog}
        title={() => removing() ? `取消订阅「${name()}」？` : editing() ? "编辑本地文件夹" : "添加本地文件夹"}
        titleIcon={FolderOpen}
        footerLeft={
          <If when={!editing() && !!path()}>
            <SipButton variant="ghost" size="sm" label="重选" disabled={busy} onPress={()=>{path.set("");error.set("");}}/>
          </If>
        }
        footerRight={
          <>
            <SipButton testID="folder-cancel" variant="ghost" size="sm" label="取消" onPress={dismissFolderDialog} disabled={busy}/>
            <If when={!!path()}>
              <SipButton testID="folder-confirm" variant="primary" size="sm" label={()=>removing()?"取消订阅":editing()?"保存":"添加并阅读"}
                loading={busy} loadingLabel="请稍候…" disabled={()=>!removing() && !name().trim()} onPress={save}/>
            </If>
          </>
        }
      >
        <If when={removing()}>
          <Text class={hint}>文章将从 Sip 移除。已保存的划线和电脑上的文件会保留。</Text>
        </If>
        <If when={!path()}>
          <Text class={hint}>选择本地 Markdown 文件夹或 Obsidian 仓库，支持添加多个。</Text>
          <If when={obsidianSources().length > 0}>
            <View class="rounded-lg bg-muted/60 px-3 py-1.5">
              <Text class="text-[11.5px] text-muted-foreground">
                已添加 {obsidianSources().length} 个本地文件夹 · 支持同时订阅多个 Obsidian 仓库或子目录
              </Text>
            </View>
          </If>
          <View class="items-start">
            <SipButton label="浏览文件夹…" testID="folder-browse" icon={FolderOpen} onPress={browse} variant="primary"/>
          </View>
          <If when={searching()}><Text class={hint}>正在查找本机的文件夹…</Text></If>
          <If when={choices().length > 0}>
            <Text class={hint}>来自 Obsidian · 选一个文件夹查看详情</Text>
            <Scroll style={{height:Math.min(232, choices().length*60)}}>
              <Each of={choices()}>
                {(f,index)=>(
                  <View role="button" testID={`folder-suggestion-${index()}`} onPress={()=>choose(f().path)}
                    class={row+" hover:bg-black/[0.025] dark:hover:bg-white/[0.04]"} style={{cursor:"pointer"}}>
                    <View class="flex-1 min-w-0 gap-1">
                      <Text class={title+" line-clamp-1"}>{f().name}</Text>
                      <Text class={hint+" line-clamp-1"}>{f().parent}{f().sample ? `  /  ${f().sample}` : ""}</Text>
                    </View>
                    <Text class={hint}>{f().mdCount>500 ? "500+" : f().mdCount} 篇</Text>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
        </If>
        <If when={!!path() && !removing()}>
          <View class="gap-1.5">
            <Text class={hint}>在 Sip 中显示为</Text>
            <Input testID="folder-name" value={name()} placeholder="文件夹名称" onChange={e=>name.set(e.value)}
              class="rounded-lg px-3 py-2 border border-border text-[13px] text-foreground"/>
            <View class="flex-row items-center gap-2 pt-0.5">
              <Text class={hint + " flex-1 min-w-0 line-clamp-1"}>{path()}</Text>
              <If when={Boolean(editing())}>
                <SipButton testID="folder-edit-browse" label="浏览选择…" size="xs" variant="secondary" icon={FolderOpen} onPress={browse} />
              </If>
            </View>
          </View>
          <If when={!editing()}>
            <Text class={hint}>含子文件夹；仅读取文件，笔记保存在 Sip。</Text>
          </If>
          <If when={editing()}>
            <View class={row}>
              <View class="flex-1 gap-1">
                <Text class={title}>将笔记写入原文件</Text>
                <Text class={hint}>开启后，划线与阅读状态会同步写回 Markdown。</Text>
              </View>
              <SipButton size="xs" label={()=>write()?"已开启":"已关闭"} variant={()=>write()?"primary":"secondary"} onPress={()=>write.update(v=>!v)}/>
            </View>
          </If>
        </If>
        <If when={!!error()}><Text class="text-[12px] text-[#B91C1C] dark:text-[#FCA5A5]">{error()}</Text></If>
      </SipDialog>
    </If>
  );
}

export function SettingsObsidianSection(props:{compact?:boolean}={}) {
  const exporting = signal(false);
  const clipFolderPath = signal("");
  const clipIsDefault = signal(true);
  const savingClipFolder = signal(false);
  const copyingConnectCode = signal(false);
  const copiedConnectCode = signal(false);

  async function copyClipperConnectCode() {
    if (copyingConnectCode()) return;
    copyingConnectCode.set(true);
    try {
      const st = await sipApi.getMcpStatus();
      if (!st.running || !st.port || !st.token) {
        notify("本地连接服务未就绪，请稍后重试", "error");
        return;
      }
      const bridgeUrl = `http://127.0.0.1:${st.port}`;
      const code = `sip://connect?url=${encodeURIComponent(bridgeUrl)}&token=${encodeURIComponent(st.token)}`;
      await Clipboard.write({ text: code });
      copiedConnectCode.set(true);
      notify("已复制连接码，去 Chrome 乔木剪藏「设置 → Sip · 细品」粘贴即可");
      setTimeout(() => copiedConnectCode.set(false), 2200);
    } catch (e) {
      notify(`复制连接码失败：${String(e)}`, "error");
    } finally {
      copyingConnectCode.set(false);
    }
  }

  if (!props.compact) {
    void sipApi.getClipFolder().then((res) => {
      clipFolderPath.set(res.folderPath);
      clipIsDefault.set(res.isDefault);
    }).catch(() => {});
  }

  async function pickClipFolder() {
    if (savingClipFolder()) return;
    savingClipFolder.set(true);
    try {
      const picked = await sipApi.pickLocalFolder("选择剪藏保存位置");
      if (!picked.path) return;
      const res = await sipApi.setClipFolder(picked.path);
      clipFolderPath.set(res.folderPath);
      clipIsDefault.set(res.isDefault);
      obsidianSources.set(res.sources);
      notify(`已保存至「${res.source.name}」`);
    } catch (e) {
      notify(`设置剪藏位置失败：${String(e)}`, "error");
    } finally {
      savingClipFolder.set(false);
    }
  }

  async function resetClipFolder() {
    if (savingClipFolder()) return;
    savingClipFolder.set(true);
    try {
      const res = await sipApi.setClipFolder("");
      clipFolderPath.set(res.folderPath);
      clipIsDefault.set(res.isDefault);
      obsidianSources.set(res.sources);
      notify("已恢复默认网页剪藏存储位置");
    } catch (e) {
      notify(`恢复默认位置失败：${String(e)}`, "error");
    } finally {
      savingClipFolder.set(false);
    }
  }

  async function exportNotes() {
    exporting.set(true);
    try {
      const target = await sipApi.pickLocalFolder("选择导出位置，建议使用空文件夹");
      if (!target.path) return;
      const result = await sipApi.exportToObsidianVault({targetDir:target.path, queryDsl:"has:highlights", mode:"highlights"});
      notify(`已导出 ${result.exportedFiles} 篇笔记`);
    } catch(e) { notify(`导出失败：${String(e)}`,"error"); }
    finally { exporting.set(false); }
  }
  return (
    <View class={props.compact?"gap-2":"p-5 gap-3 rounded-2xl bg-card border border-border"}>
      <If when={!props.compact}>
        <View class="flex-row items-center gap-3 pb-2.5 border-b border-border">
          <View class="flex-1 min-w-0 gap-1">
            <Text class={title}>网页剪藏位置</Text>
            <Text class={hint}>右键外链「抓取」的图文 Markdown 将保存到此目录。</Text>
            <If when={!!clipFolderPath()}>
              <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                {clipFolderPath()}
              </Text>
            </If>
          </View>
          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <If when={!clipIsDefault()}>
              <SipButton label="恢复默认" size="xs" variant="ghost" disabled={savingClipFolder} onPress={() => void resetClipFolder()} />
            </If>
            <SipButton
              testID="clip-folder-pick"
              label="选择文件夹…"
              loadingLabel="保存中…"
              loading={savingClipFolder}
              size="xs"
              variant="secondary"
              icon={FolderOpen}
              onPress={() => void pickClipFolder()}
            />
          </View>
        </View>
        <View class="flex-row items-center gap-3 pb-2.5 border-b border-border">
          <View class="flex-1 min-w-0 gap-1">
            <Text class={title}>连接乔木剪藏 Chrome 扩展</Text>
            <Text class={hint}>安装扩展后自动连接本机 Sip，手动配对可复制连接码。</Text>
          </View>
          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <SipButton
              testID="clipper-obsidian-store-btn"
              label="去 Chrome 商店安装"
              size="xs"
              variant="ghost"
              icon={ExternalLink}
              onPress={() => void openUrl(QIAOMU_CLIPPER_STORE_URL)}
            />
            <SipButton
              testID="clipper-copy-connect-code"
              label={() => (copiedConnectCode() ? "已复制连接码" : "复制连接码")}
              loadingLabel="读取中…"
              loading={copyingConnectCode}
              size="xs"
              variant={() => (copiedConnectCode() ? "success" : "secondary")}
              icon={copiedConnectCode() ? Check : Copy}
              onPress={() => void copyClipperConnectCode()}
            />
          </View>
        </View>
      </If>
      <View class="flex-row items-center gap-2">
        <View class="flex-1 gap-1">
          <Text class={title}>本地文件夹</Text>
          <If when={!props.compact}><Text class={hint}>支持同时订阅多个仓库或子目录，可在左侧随时添加。</Text></If>
        </View>
        <SipButton label="添加文件夹" testID="folder-add" icon={Plus} variant="secondary" onPress={()=>showFolderDialog()} />
      </View>
      <Each of={obsidianSources()}>
        {(s,i)=>(
          <View class={row}>
            <View role="button" class="flex-1 min-w-0 gap-1" style={{cursor:"pointer"}}
              onPress={()=>void selectChannel({mode:"obsidian",sourceId:s().id,label:s().name})}>
              <Text class={title+" line-clamp-1"}>{s().name}</Text>
              <Text class={hint+" line-clamp-1"}>{s().fileCount} 篇 · {s().writebackMode==="readonly"?"只读":"会写入原文件"} · {s().folderPath}</Text>
            </View>
            <SipButton testID={`folder-edit-${i()}`} label="编辑" size="xs" variant="secondary" onPress={()=>showFolderDialog(s())}/>
            <SipButton testID={`folder-remove-${i()}`} label="取消订阅" size="xs" variant="ghost" onPress={()=>showFolderDialog(s(),true)}/>
          </View>
        )}
      </Each>
      <If when={!props.compact}>
        <View class="items-start">
          <SipButton label="导出划线和笔记…" icon={FolderPlus} variant="ghost" size="xs" loading={exporting} onPress={exportNotes}/>
        </View>
      </If>
    </View>
  );
}
