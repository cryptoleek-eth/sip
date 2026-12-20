/**
 * [INPUT]: study 的时间转换与文本导出、appStore 的当前单集、sipApi.study 的原生操作、SipDialog 弹窗容器。
 * [OUTPUT]: StudyDialog 提供章节、校准、字幕来源、校订、导出和播放队列。
 * [POS]: MediaWorkspace 只挂载一个对话框。每次写入都核对单集和版本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {Clipboard,computed,signal,Scroll,Text,View,cleanup} from "nsh";
import {Input} from "nsh/base";
import {SipButton as Button} from "./SipButton";
import {SipDialog} from "./SipDialog";
import {activeEpisodeDetail,episodes,selectedEpisodeId,notify,notifyFileSaved,getMediaAiJob} from "../store/appStore";
import {sipApi} from "../api/client";
import {pane,editLine,playhead,playbackTime,upNext,enqueue,sleepUntil,stamps,missing,serialize,type Chapter,type OutputFormat,type Display} from "../store/study";
import { buildTranscriptPdfHtml } from "../utils/exportPdfHtml";
import type {EpisodeDetail} from "../types";
import {formatClock} from "../utils/format";

const hint="text-[12px] leading-[19px] text-muted-foreground";
const title="text-[13px] font-semibold text-foreground";
const row="flex-row flex-wrap gap-1.5 items-center";
type Track={auto:boolean;language:string};
export function StudyDialog(p:{detail:()=>EpisodeDetail;index:()=>number;jump:(sec:number)=>void;play:(id:string)=>void}){
  const d=p.detail, id=()=>d().episode.id;
  const busy=signal(""),status=signal(""),error=signal(false);
  const format=signal<OutputFormat|"pdf">("srt"), language=signal<Display>(d().zh?.some(Boolean)?"both":"orig");
  const lines=()=>d().transcript?.segments??[];
  const index=()=>editLine()??Math.max(0,p.index());
  const current=()=>lines()[index()];
  const tracks=signal<Track[]>([]);
  const text=signal(current()?.text??"");
  const more=signal<Chapter[]>([]);
  const chapters=computed(()=>{
    const list=more().length?more():d().study?.chapters;
    if(list?.length)return list;
    const a=stamps(d().episode.notes??"",d().episode.duration??0);
    return a.length?a:stamps(d().guide??"",d().episode.duration??0);
  });
  const files=computed(()=>pane()==="导出"&&format()!=="pdf"?serialize(d(),format() as OutputFormat,language()):"");
  const failed=computed(()=>missing(d()));
  const revision=()=>d().study?.revision;
  const offset=()=>d().study?.offset??0;
  const source=()=>({youtube:"官方字幕","youtube-auto":"自动字幕",shared:"共享字幕",native:"本机识别",official:"官方字幕"} as Record<string,string>)[d().transcript?.source??""]??"当前字幕";
  const hasLines=()=>!!lines().length;
  const disabled=()=>!!busy();
  let alive=true;
  cleanup(()=>{alive=false;});
  function close(){pane.set(null);}
  function message(s:string,bad=false){status.set(s);error.set(bad);}
  async function run(name:string,action:()=>Promise<void>){
    if(disabled())return;
    busy.set(name);message("");
    try{await action();}catch(e){message(String(e).replace(/^Error: /,""),true);}
    finally{busy.set("");}
  }
  function update(action:string,params:Record<string,unknown>={},done="已更新字幕"){
    const label:Record<string,string>={offset:"调整时间",track:"切换字幕",align:"校准",reset:"恢复时间",edit:"应用修改"};
    return run(label[action]??"更新",async()=>{
      const curId=id(), curRev=revision();
      if(getMediaAiJob("deep",curId)||getMediaAiJob("guide",curId))throw Error("请等本集内容生成完成后再试");
      const updated=await sipApi.study<EpisodeDetail>(curId,action,{...params,revision:curRev});
      if(selectedEpisodeId()!==curId)return;
      activeEpisodeDetail.set(updated);
      if(alive)close();
      notify(done);
    });
  }
  function shift(n:number){
    return update("offset",{offset:Math.round(n*1000)/1000},"已调整字幕时间");
  }
  function move(i:number,delta:number){
    const list=upNext().slice();
    const target=i+delta;
    if(target<0||target>=list.length)return;
    [list[i],list[target]]=[list[target],list[i]];
    upNext.set(list);
  }
  function repair(){
    void run("补译",async()=>{
      const curId=id(), curRev=revision();
      const ids=failed();
      for(let i=0;i<ids.length;i+=12){
        if(!alive || selectedEpisodeId()!==curId)return;
        message("正在补译 "+(i+1)+" / "+ids.length+" 句");
        const r=await sipApi.study<{zh:EpisodeDetail["zh"]}>(curId,"repair",{revision:curRev,ids:ids.slice(i,i+12)});
        const cur=activeEpisodeDetail();
        if(!cur||cur.episode.id!==curId||cur.study?.revision!==curRev)return;
        activeEpisodeDetail.set({...cur,zh:r.zh});
      }
      message(failed().length?"还有 "+failed().length+" 句未译":"译文已补齐");
    });
  }
  return <SipDialog
    width={548}
    height={476}
    maxWidth="94%"
    testID="study-dialog"
    closeTestID="study-close"
    title={()=>d().episode.title}
    closeDisabled={disabled}
    onClose={close}
  >
      <View class={row}>
        <Each of={["章节","字幕","校准","校订","导出","播放"] as const}>{tab=>
          <Button size="sm" testID={"study-"+tab()} label={tab} disabled={disabled}
            variant={()=>pane()===tab()?"primary":"ghost"} onPress={()=>{message("");pane.set(tab());if(tab()==="校订"){editLine.set(index());text.set(current()?.text??"");}}}/>
        }</Each>
      </View>
      <Scroll class="flex-1" contentClass="gap-3 py-1">
        <If when={pane()==="章节"}>
          <If when={!chapters().length}><Text class={hint}>简介和导读中还没有章节时间。</Text>
            <Button label="查找共享章节" disabled={disabled} onPress={()=>run("查找章节",async()=>{
              const r=await sipApi.study<{chapters:Chapter[]|null}>(id(),"chapters");
              more.set(r.chapters??[]);if(!r.chapters?.length)message("这期节目还没有共享章节");
            })}/></If>
          <Each of={chapters()}>{ch=>
            <View role="button" style={{ cursor: "pointer" }} class="flex-row gap-3 py-2 px-2 hover:bg-accent active:opacity-75 rounded-lg" onPress={()=>{close();p.jump(playbackTime(ch().start,d().study));}}>
              <Text class="text-[12px] tabular-nums text-sip-accent">{formatClock(ch().start)}</Text>
              <Text class={"flex-1 "+title}>{ch().title||"跳到这里"}</Text>
            </View>}
          </Each>
        </If>
        <If when={pane()==="字幕"}>
          <Text class={title}>{hasLines()?source()+" · "+(d().transcript?.language||"语言未知")+" · "+lines().length+" 句":"暂无字幕"}</Text>
          <If when={hasLines() && d().zh?.some(Boolean) && failed().length>0}>
            <Text class={hint}>只翻译缺失或仍是原文的句子。关闭后不再发起下一批。</Text>
            <Button testID="study-repair" label={()=>"补译 "+failed().length+" 句"} disabled={disabled} onPress={repair}/>
          </If>
          <If when={!!d().episode.videoId}>
            <Text class={title}>YouTube 字幕</Text>
            <Button testID="study-tracks" label="查看可用语言" disabled={disabled} onPress={()=>run("读取字幕轨",async()=>{
              const r=await sipApi.study<{tracks:Track[]}>(id(),"tracks");tracks.set(r.tracks);if(!r.tracks.length)message("没有可切换的字幕");
            })}/>
            <Each of={tracks()}>{t=><Button label={t().language+(t().auto?" · 自动生成":" · 官方字幕")} disabled={disabled}
              onPress={()=>update("track",{auto:t().auto,language:t().language})}/>}</Each>
          </If>
          <Text class={hint}>更换字幕后可以恢复上一版。每集只保留一份备份。</Text>
        </If>
        <If when={!hasLines() && (pane()==="校准"||pane()==="校订"||pane()==="导出")}><Text class={hint}>请先生成字幕。</Text></If>
        <If when={pane()==="校准" && hasLines()}>
          <Text class={title}>手动偏移 {offset()>0?"+":""}{Number(offset().toFixed(3))} 秒{d().study?.map?.pieces?.length?" · 已自动校准":""}</Text>
          <View class={row}>
            <Button label="提前 0.5 秒" disabled={disabled} onPress={()=>shift(offset()-0.5)}/>
            <Button label="推后 0.5 秒" disabled={disabled} onPress={()=>shift(offset()+0.5)}/>
            <Button label="重置" variant="ghost" disabled={disabled} onPress={()=>update("reset",{},"已还原字幕时间")}/>
          </View>
          <Text class={hint}>自动校准会读取节目音频，检查广告插入造成的时间差。</Text>
          <Button label="自动校准" disabled={disabled} onPress={()=>update("align",{at:playhead()},"已核对字幕时间")}/>
          <If when={current()}>{line=><View class="gap-2">
            <Text class={title}>{line().text}</Text>
            <Button label="把这句对到当前播放位置" disabled={disabled} onPress={()=>shift(playhead()-playbackTime(line().start,d().study)+offset())}/>
          </View>}</If>
        </If>
        <If when={pane()==="校订"&&current()}>
          <Text class={hint}>第 {index()+1} 句 · {formatClock(current()?.start??0)}　仅修改这句，原时间保留。</Text>
          <Text class={title}>{current()?.text}</Text>
          <Input testID="study-text" multiline value={text()} onChange={e=>text.set(e.value)} class="rounded-lg border border-border bg-card p-3 text-[14px] text-foreground" style={{height:88}}/>
          <Text class={hint}>优先用本机 Qwen3-ASR 试转；应用后需重新生成本句译文与精读。</Text>
          <View class={row}>
            <Button label="本机试转这句" disabled={disabled} onPress={()=>run("试转",async()=>{
              const r=await sipApi.study<{text:string}>(id(),"preview",{revision:revision(),index:index()});text.set(r.text);message("已试转，请核对后再应用");
            })}/>
            <Button testID="study-apply" label="应用修改" variant="primary" disabled={()=>disabled()||!text().trim()||text().trim()===current()?.text}
              onPress={()=>update("edit",{text:text().trim(),index:index()})}/>
          </View>
        </If>
        <If when={pane()==="导出"&&hasLines()}>
          <View class={row}><Each of={["srt","vtt","txt","md","pdf"] as const}>{fmt=><Button label={fmt().toUpperCase()} variant={()=>fmt()===format()?"primary":"secondary"} onPress={()=>format.set(fmt())}/>}</Each></View>
          <View class={row}><Each of={["orig","both","zh"] as const}>{mode=>
            <Button label={({orig:"原文",both:"双语",zh:"译文"})[mode()]} variant={()=>mode()===language()?"primary":"secondary"} onPress={()=>language.set(mode())}/>}</Each></View>
          <Text class={hint}>{format()==="pdf"?"导出排版精致的 A4 双语字幕 PDF 文档，保存到「下载」文件夹。":(files().slice(0,230)||"没有可导出的译文")}</Text>
          <View class={row}>
            <If when={format()!=="pdf"}>
              <Button label="复制全文" disabled={()=>!files()} onPress={()=>run("复制",async()=>{await Clipboard.write({text:files()});message("已复制");})}/>
            </If>
            <Button label={format()==="pdf"?"导出 A4 PDF":"保存到下载文件夹"} testID="study-export" variant="primary" disabled={()=>(format()!=="pdf"&&!files())||disabled()} onPress={()=>run("导出",async()=>{
              if(format()==="pdf"){
                const html=buildTranscriptPdfHtml(d(),language());
                const result=await sipApi.exportPdf(`${d().episode.title} - 字幕`,html);
                message("已导出 PDF 到 "+result.path);
                notifyFileSaved(`已导出 PDF：${result.path.split("/").pop() || result.path}`, result.path);
              }else{
                const result=await sipApi.study<{path:string}>(id(),"export",{format:format(),text:files()});
                message("已保存到 "+result.path);
                notifyFileSaved("已导出字幕文件", result.path);
              }
            })}/>
          </View>
        </If>
        <If when={pane()==="播放"}>
          <If when={!d().episode.videoId && !!d().episode.audioUrl}>
            <If when={!!d().study?.audioPath} else={
              <Button label="下载音频供离线播放" testID="study-download" disabled={disabled} onPress={()=>run("下载音频",async()=>{
                const curId=id();
                const saved=await sipApi.study<{path:string}>(curId,"download");
                const cur=activeEpisodeDetail();
                if(cur?.episode.id===curId && cur.study)activeEpisodeDetail.set({...cur,study:{...cur.study,audioPath:saved.path}});
                notify("音频已下载，下次打开时优先播放本地文件");
              })}/>
            }><Text class={hint}>已下载 · 可离线收听</Text></If>
          </If>
          <Text class={title}>定时停止{sleepUntil()>0?" · "+new Date(sleepUntil()).toLocaleTimeString():""}</Text>
          <View class={row}><Each of={[15,30,60,0]}>{min=><Button label={min()?min()+" 分钟":"关闭定时"} onPress={()=>sleepUntil.set(min()?Date.now()+min()*60000:0)}/>}</Each></View>
          <Text class={title}>接下来播放 · {upNext().length}</Text>
          <Each of={upNext()}>{(item,i)=><View class="flex-row gap-1 items-center">
            <View role="button" style={{ cursor: "pointer" }} class="flex-1 py-1 px-1.5 rounded hover:bg-accent active:opacity-75" onPress={()=>{close();p.play(item().id);}}><Text class={title}>{item().title}</Text></View>
            <Button size="xs" label="上移" disabled={()=>i()===0} onPress={()=>move(i(),-1)}/>
            <Button size="xs" label="下移" disabled={()=>i()===upNext().length-1} onPress={()=>move(i(),1)}/>
            <Button size="xs" label="移除" variant="ghost" onPress={()=>upNext.set(upNext().filter(x=>x.id!==item().id))}/>
          </View>}</Each>
          <Each of={episodes().filter(x=>x.id!==id()&&!upNext().some(y=>y.id===x.id)).slice(0,8)}>{ep=>
            <View class="flex-row gap-2 items-center"><Text class={"flex-1 line-clamp-2 "+hint}>{ep().title}</Text>
              <Button size="xs" label="加入队列" onPress={()=>enqueue({id:ep().id,title:ep().title})}/></View>}</Each>
        </If>
      </Scroll>
      <If when={disabled()||!!status()}><Text class={error()?"text-[12px] text-[#B33D24]":hint}>{status()||"正在"+busy()+"…"}</Text></If>
  </SipDialog>;
}
