/**
 * [INPUT]: 书库目录偏好、系统文件夹选择器和原生去重扫描。
 * [OUTPUT]: WatchFolders 添加、移除目录并显示扫描结果。仅在用户手动检查时导入。
 * [POS]: 书架菜单与设置复用同一原生扫描接口。移除目录不删除书。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { bookAppearance, reloadBooks, updateBookAppearance } from "../store/bookStore";
import { ArtToggle } from "./ArtControls";
import { SipButton } from "./SipButton";

function paths(){
  const cfg=bookAppearance();
  return cfg.watchFolders?.length ? cfg.watchFolders : cfg.watchFolder ? [cfg.watchFolder] : [];
}
const busy=signal(false);
const message=signal("");
async function scan() {
  if(busy()||!paths().length)return;
  busy.set(true);
  try{
    const res=await sipApi.scanWatchFolder();
    if(res.imported) {
      await reloadBooks();
      notify("已导入 "+res.imported+" 本新书");
    }
    const failed=res.unavailable?.length?" · 无法访问 "+res.unavailable.join("、"):"";
    message.set(`已检查 ${res.scanned} 个文件，新增 ${res.imported} 本${failed}`);
  }catch(e){
    message.set(String(e));
    notify(String(e),"error");
  }finally{busy.set(false);}
}

export function WatchFolders(){
  const saving=signal(false);
  const locked=()=>busy()||saving();
  async function change(folders:string[]){
    saving.set(true);
    try {
      await updateBookAppearance({watchFolders:folders,watchFolder:folders[0]||""});
      message.set("");
    }finally{saving.set(false);}
  }
  async function add(){
    try{
      const {path}=await sipApi.pickLocalFolder("选择书籍文件夹");
      if(!path)return;
      if(paths().includes(path)){notify("已添加这个文件夹");return;}
      await change([...paths(),path]);
    }catch(e){notify(String(e),"error");}
  }
  return <View class="rounded-2xl border border-border bg-card p-5 gap-3">
    <View class="flex-row items-center gap-2">
      <Text class="flex-1 text-[14px] font-semibold text-foreground">手动扫描导入书籍</Text>
      <If when={paths().length>0}><SipButton label="立即检查" loading={busy} loadingLabel="检查中…" onPress={()=>scan()}/></If>
      <SipButton testID="watch-add" variant="primary" label="添加文件夹" disabled={locked} onPress={add}/>
    </View>
    <Text class="text-[12px] leading-[19px] text-[#756F69] dark:text-[#BCB6AC]">点击「立即检查」扫描所选文件夹及其子文件夹，导入新书。移除文件夹会保留已导入的书。</Text>
    <Each of={paths()}>{dir=>
      <View class="flex-row items-center gap-2 rounded-lg px-3 py-1.5 bg-black/[0.03] dark:bg-white/[0.05]">
        <Text class="flex-1 text-[12px] text-[#49453F] dark:text-[#D5D1CA]">{dir()}</Text>
        <SipButton label="移除" variant="ghost" disabled={locked} onPress={()=>change(paths().filter(d=>d!==dir()))}/>
      </View>
    }</Each>
    <ArtToggle label="自动获取封面和作者" id="watch-scrape" value={()=>bookAppearance().watchAutoScrape!==false}
      change={v=>void updateBookAppearance({watchAutoScrape:v})}/>
    <If when={!!message()}><Text class="text-[12px] text-[#807970]">{message()}</Text></If>
  </View>;
}
