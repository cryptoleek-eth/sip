/**
 * [INPUT]: selection 提供工具位置和出处。WordCard 查词。appStore 保存金句并提供 unifiedSettings 双语翻译引擎配置。SipDialog 提供统一弹窗壳。
 * [OUTPUT]: SelectionBar、SelectionTranslation 和 SelectionSettings。
 * [POS]: 各阅读器只提供选文与专用动作。工具栏与更多菜单共用一份操作表。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {Clipboard,cleanup,computed,effect,Scroll,signal,Text,View} from "nsh";
import {Input} from "nsh/base";
import {sipApi} from "../api/client";
import {hasAiReady,highlights,notify,openPosterForQuote,saveHighlight,unifiedSettings,vocabBook} from "../store/appStore";
import {configuringTools,names,prefs,resetTools,toolLabel,tools,wordSource,type Passage,type Place,type Tool} from "../store/selection";
import {t} from "../utils/i18n";
import {englishTerm,openWordCard} from "./WordCard";
import {isAnalyzableEnglishSentence,openSentenceAnalysis} from "./SentenceAnalysisDialog";
import {SipButton} from "./SipButton";
import {SipDialog} from "./SipDialog";
import {SipSpinner} from "./SipArt";
import {SIP_ACCENT} from "../utils/tokens";
import {HIGHLIGHT_PALETTE} from "../utils/textHighlights";
import {BookOpen,Bookmark,Copy,Ellipsis,Feather,GitBranch,Highlighter,Ico,ImageIcon,Languages,PenLine,RefreshCw,Settings,Volume2} from "./Icons";

const ink="text-[#322F2B] dark:text-[#F1EDE7]";
const accent="text-[#AC4708] dark:text-[#FFAA68]";
const muted="text-[12px] leading-[19px] text-[#756F68] dark:text-[#B6B0A7]";
const surface="bg-card border border-border";
const hover="rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.09] active:opacity-65";
const icons={color:Highlighter,translate:Languages,analyze:GitBranch,quote:Bookmark,lookup:BookOpen,note:PenLine,ask:Feather,poster:ImageIcon,read:Volume2,copy:Copy};
const places:Place[]=["bar","more","off"];
const position={bar:"常用",more:"更多",off:"隐藏"};

export function SelectionSettings(props:{embedded?:boolean}={}){
  return <View class="gap-2.5">
    <If when={!props.embedded}>
      <View class="flex-row items-center">
        <Text class={"flex-1 text-[15px] font-semibold "+ink}>选文工具栏</Text>
        <SipButton label="恢复默认" size="xs" variant="ghost" testID="tools-reset" onPress={resetTools}/>
      </View>
    </If>
    <Text class={muted}>常用工具直接显示，其余收进「…」。</Text>
    <Each of={tools}>{id=>
      <View class="flex-row items-center gap-2">
        <Ico icon={icons[id()]} size={15} class={ink}/>
        <Text class={"text-[13px] flex-1 "+ink}>{toolLabel(id())}{id()==="read"?" · EPUB":""}</Text>
        <View class="flex-row items-center rounded-lg p-0.5 bg-[#F4F2EE] dark:bg-[#343330]">
          <Each of={places}>{loc=>{
            const active=()=>prefs[id()].place()===loc();
            return <View role="button" accessibilityLabel={names[id()]+" · "+position[loc()]}
              testID={"tool-"+id()+"-"+loc()} style={{cursor:"pointer"}}
              class={"rounded-md px-3 py-1 "+(active()?"bg-white shadow-sm dark:bg-[#514E49]":"hover:opacity-75")}
              onPress={()=>prefs[id()].set(loc())}>
              <Text class={"text-[12px] "+(active()?"font-semibold "+ink:"text-[#716C65] dark:text-[#C5BFB8]")}>{position[loc()]}</Text>
            </View>;
          }}</Each>
        </View>
      </View>}
    </Each>
    <Text class={muted}>翻译时会把选文发给翻译服务。查词优先用本机词典。</Text>
  </View>;
}

type Panel="more"|"color"|"note"|null;
type Actions={passage:()=>Passage;close:()=>void;ask?:()=>void;read?:()=>void;afterNote?:()=>void;onTranslate?:()=>void;onLookup?:()=>void};
const current=signal<Passage|null>(null);
const translation=signal(""),pending=signal(false),engine=signal<"auto"|"bilibili"|"microsoft"|"google"|"google2"|"yandex"|"deepl"|"ai">("auto"),target=signal("zh-CN");
let version=0;
export const translatingSelection=()=>!!current();
export function closeTranslation(){
  if(!current())return false;
  version++;current.set(null);pending.set(false);return true;
}
async function translate(p:Passage,useExisting=false){
  const ticket=++version;
  translation.set(useExisting && target()==="zh-CN"?p.quote.quoteZh?.trim()||"":"");
  pending.set(!translation());
  if(!pending())return;
  try{
    const res=await sipApi.bookLookup({
      text:p.quote.quoteOrig,
      sentence:p.sentence,
      passage:p.sentence,
      bookTitle:p.quote.sourceTitle,
      target:target(),
      engine:engine(),
      translateOnly:true,
    });
    if(ticket===version)translation.set((res.translation||res.meaning||"").trim());
  }catch{
    // 保留原文，允许切换引擎或重试。
  }finally{if(ticket===version)pending.set(false);}
}
const saving=new Set<string>();
async function collect(p:Passage,kind:"quote"|"note"|"color",color="amber",note=""){
  const q=p.quote;
  const key=JSON.stringify([q.sourceKind,q.sourceId,q.sourceUrl,q.positionOrder,q.quoteOrig]);
  if(saving.has(key))return false;
  const duplicate=kind==="quote"&&highlights().some(h=>h.sourceKind===q.sourceKind&&h.sourceId===q.sourceId&&
    h.quoteOrig===q.quoteOrig&&h.sourceUrl===q.sourceUrl&&(h.positionOrder??0)===(q.positionOrder??0)&&
    (!q.quoteZh||h.quoteZh===q.quoteZh));
  if(duplicate){notify("已在笔记中");return true;}
  saving.add(key);
  try{
    const item=await saveHighlight({...q,color,note,tags:kind==="quote"?["金句"]:[]},
      kind==="quote"?"已收入笔记":kind==="note"?"已保存想法":"已保存划线");
    if(item)p.onSaved?.();
    return !!item;
  }finally{saving.delete(key);}
}

function defaultSelectionEngine():"auto"|"bilibili"|"microsoft"|"google"|"google2"|"yandex"|"deepl"|"ai"{
  if(!hasAiReady())return "auto";
  const sub=(unifiedSettings()?.subcast??{}) as Record<string,unknown>;
  const bm=typeof sub.bilingualTranslateMode==="string"?sub.bilingualTranslateMode.trim():"";
  if(bm==="google")return "auto";
  if(bm==="auto"||bm==="llm"||bm==="ai")return "ai";
  const bp=typeof sub.bilingualProvider==="string"?sub.bilingualProvider.trim():"";
  if(bp)return "ai";
  const tm=typeof sub.translateMode==="string"?sub.translateMode.trim():"";
  if(tm==="google")return "auto";
  const tp=typeof sub.translateProvider==="string"?sub.translateProvider.trim():"";
  if(tp)return "ai";
  return "auto";
}

export function selectionAction(id:Tool,a:Actions){
  if(!prefs[id].enabled())return;
  const p=a.passage(),q=p.quote;
  if(id==="color"||id==="quote"){void collect(p,id).then(ok=>{if(ok)a.close();});return;}
  if(id==="ask"){a.ask?.();return;}
  if(id==="read"){a.read?.();return;}
  if(id==="lookup"){
    if(a.onLookup){a.onLookup();return;}
    const term=englishTerm(q.quoteOrig);
    const sentence=term.includes(" ")&&/[.!?]$/.test(q.quoteOrig.trim());
    a.close();openWordCard({...wordSource(p),choices:q.quoteOrig},sentence?"":term);return;
  }
  if(id==="translate"){
    if(a.onTranslate){a.onTranslate();return;}
    a.close();engine.set(p.engine??defaultSelectionEngine());target.set(p.target||"zh-CN");
    current.set(p);void translate(p,true);return;
  }
  if(id==="analyze"){
    a.close();openSentenceAnalysis(p);return;
  }
  if(id==="poster"){
    a.close();openPosterForQuote({quoteOrig:q.quoteOrig,quoteZh:q.quoteZh||"",showTitle:q.sourceAuthor,
      episodeTitle:q.sourceKind==="book"?"《"+q.sourceTitle+"》":q.sourceTitle,timeLabel:q.timeLabel||"",shareUrl:q.sourceUrl});return;
  }
  if(id==="copy"){
    const text=q.sourceKind==="media"&&q.quoteZh?q.quoteZh+"\n"+q.quoteOrig:q.quoteOrig;
    void Clipboard.write({text}).then(()=>notify("已复制")).catch(()=>notify("复制失败","error"));a.close();
  }
}

export function SelectionBar(p:Actions&{prefix:string;canLookup:boolean;inline?:boolean;noteOpen?:()=>boolean;hold?:(v:boolean)=>void}){
  let alive=true;
  cleanup(()=>{alive=false;});
  const panel=signal<Panel>(p.noteOpen?.()?"note":null),draft=signal(""),busy=signal(false);
  effect(()=>{if(p.noteOpen?.())panel.set("note");});
  const visible=(id:Tool)=>id==="ask"?!!p.ask:id==="read"?!!p.read:id==="lookup"?p.canLookup:id==="analyze"?isAnalyzableEnglishSentence(p.passage().quote.quoteOrig):true;
  const group=(place:Place)=>tools.filter(id=>visible(id)&&prefs[id].place()===place);
  const primary=computed(()=>group("bar")),extra=computed(()=>group("more"));
  function show(v:Panel){panel.set(v);p.hold?.(v!==null);}
  async function save(kind:"color"|"quote"|"note",color="amber"){
    if(busy())return;
    const a=p.passage(),done=p.close,after=p.afterNote;
    busy.set(true);p.hold?.(true);
    try{
      if(await collect(a,kind,color,kind==="note"?draft().trim():"")&&alive){
        done();if(kind==="note")after?.();
      }
    }finally{if(alive){busy.set(false);p.hold?.(false);}}
  }
  function run(id:Tool){
    if(busy())return;
    if(id==="color"||id==="note"){show(panel()===id?null:id);return;}
    if(id==="quote"){void save("quote");return;}
    show(null);selectionAction(id,p);
  }
  function item(id:Tool,more=false){
    const active=()=>panel()===id;
    const tint=()=>id==="quote"||active()?accent:ink;
    return <View role="button" accessibilityLabel={toolLabel(id)} testID={p.prefix+"-"+id}
      style={{cursor:"pointer",minHeight:32,...(more?{width:134}:{})}}
      class={"flex-row items-center gap-1.5 px-2 "+hover+(active()?" bg-sip-dot/12":"")}
      onPress={()=>run(id)}>
      <Ico icon={icons[id]} size={15} class={tint()}/>
      <Text class={"font-medium text-[12.5px] "+tint()}>{toolLabel(id)}</Text>
    </View>;
  }
  return <View testID={p.prefix+"-bar"} class={surface+" rounded-xl p-1 "+(p.inline?"":"shadow-lg")} style={{maxWidth:p.inline?"100%":620}}>
    <View class="flex-row flex-wrap items-center">
      <Each of={primary()}>{t=><If when={t()}>{id=>item(id())}</If>}</Each>
      <If when={primary().length>0}><View class="w-px h-4 mx-1 bg-border"/></If>
      <View testID={p.prefix+"-more"} role="button" accessibilityLabel="更多选文工具" style={{cursor:"pointer"}}
        class={"h-8 flex-row items-center gap-1 justify-center px-2 "+hover} onPress={()=>show(panel()==="more"?null:"more")}>
        <Ico icon={Ellipsis} size={17} class={ink}/>
        <If when={!primary().length}><Text class={"text-[12px] "+ink}>更多</Text></If>
      </View>
    </View>
    <If when={panel()!==null}>
      <View class="border-t border-border mt-1 pt-1">
        <If when={panel()==="more"}>
          <View class="flex-row flex-wrap" style={{width:276,maxWidth:"100%"}}>
            <Each of={extra()}>{t=><If when={t()}>{id=>item(id(),true)}</If>}</Each>
          </View>
          <View class={"flex-row items-center gap-1.5 px-2 py-2 "+hover} role="button" testID={p.prefix+"-settings"}
            style={{cursor:"pointer"}} onPress={()=>{show(null);p.close();configuringTools.set(true);}}>
            <Ico icon={Settings} size={14} class={muted}/><Text class={muted}>自定义工具栏</Text>
          </View>
        </If>
        <If when={panel()==="color"}>
          <View class="flex-row items-center justify-around px-1">
            <Each of={HIGHLIGHT_PALETTE}>{c=>
              <View class={"items-center gap-1 px-2 py-1.5 "+hover} role="button" accessibilityLabel={c().label}
                style={{cursor:"pointer"}} testID={p.prefix+"-"+c().id} onPress={()=>void save("color",c().id)}>
                <View class="w-4 h-4 rounded-full border border-border" style={{backgroundColor:c().bg}}/>
                <Text class={muted}>{c().label}</Text>
              </View>}
            </Each>
          </View>
        </If>
        <If when={panel()==="note"}>
          <View class="flex-row gap-1 items-center p-1" style={{width:292,maxWidth:"100%"}}>
            <Input testID={p.prefix+"-draft"} class={"flex-1 px-2 py-1 text-[13px] "+ink} value={draft()} autoFocus placeholder="写下想法…"
              onChange={e=>draft.set(e.value)} onSubmit={()=>{if(draft().trim())void save("note");}}/>
            <SipButton label="保存" size="xs" testID={p.prefix+"-save"} loading={busy} disabled={()=>!draft().trim()} onPress={()=>save("note")}/>
          </View>
        </If>
      </View>
    </If>
  </View>;
}

function HeaderSegment<T extends string>(p:{
  options:{id:T;label:string}[];
  value:()=>T;
  onSelect:(v:T)=>void;
  prefix:string;
}){
  return <View class="flex-row items-center rounded-lg p-0.5 bg-[#F3F1ED] dark:bg-[#2B2926]">
    <Each of={p.options}>{opt=>{
      const active=()=>p.value()===opt().id;
      return <View role="button" testID={`${p.prefix}-${opt().id}`} style={{cursor:"pointer"}}
        class={`rounded-md px-2 py-0.5 ${active()?"bg-white dark:bg-[#46433E] shadow-xs":"hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-70"}`}
        onPress={()=>{if(!active())p.onSelect(opt().id);}}>
        <Text class={`text-[11.5px] leading-[16px] ${active()?"font-medium text-[#211E1A] dark:text-[#F4F1EC]":"text-[#767068] dark:text-[#A9A39A]"}`}>
          {opt().label}
        </Text>
      </View>;
    }}</Each>
  </View>;
}

export function SelectionTranslation(){
  const adding=signal(false),savingQuote=signal(false),savingNote=signal(false),copied=signal(false);
  let copyTimer:ReturnType<typeof setTimeout>|undefined;
  cleanup(()=>{if(copyTimer)clearTimeout(copyTimer);});
  const resetCopied=()=>{if(copyTimer){clearTimeout(copyTimer);copyTimer=undefined;}copied.set(false);};
  const known=(word:string)=>!!vocabBook()?.words.some(w=>w.word.toLowerCase()===word.toLowerCase());
  async function add(p:Passage,word:string){
    if(!word||!translation()||adding()||known(word))return;
    adding.set(true);
    try{
      const {local,...src}=wordSource(p,translation());
      const book=await sipApi.addVocabWord({...src,word,meaning:translation()});
      vocabBook.set(book);notify("已加入生词本");
    }catch{notify("未能加入生词本，请重试","error");}
    finally{adding.set(false);}
  }
  return <>
    <If when={configuringTools()}>
      <SipDialog
        size="sm"
        title="选文工具栏"
        titleIcon={Settings}
        testID="tools-dialog"
        closeTestID="tools-close"
        onClose={()=>configuringTools.set(false)}
        footerLeft={<SipButton label="恢复默认" size="sm" variant="ghost" testID="tools-reset" onPress={resetTools}/>}
        footerRight={<SipButton label="完成" size="sm" testID="tools-done" variant="primary" onPress={()=>configuringTools.set(false)}/>}
      >
        <Scroll style={{height:356}}><SelectionSettings embedded/></Scroll>
      </SipDialog>
    </If>
    <If when={current()}>{snapshot=>{
      const raw=()=>snapshot().quote.quoteOrig;
      const word=()=>englishTerm(raw());
      const single=()=>word()&&!word().includes(" ")&&target()==="zh-CN"&&!!translation();
      const sourceLine=()=>[snapshot().quote.sourceAuthor,snapshot().quote.sourceTitle,snapshot().quote.timeLabel].filter(Boolean).join(" · ");
      const close=()=>{resetCopied();closeTranslation();};
      return <SipDialog
        size="md"
        title={t("selection.translateDialogTitle")}
        titleIcon={Languages}
        testID="selection-translation"
        closeTestID="translation-close"
        backdropTestID="translation-backdrop"
        backdropTone="light"
        onClose={close}
        headerExtra={
          <>
            <HeaderSegment
              prefix="translation-engine"
              options={[{id:"auto",label:"智能"},{id:"bilibili",label:"B站"},{id:"microsoft",label:"微软"},{id:"google",label:"Google"},{id:"google2",label:"G2"},{id:"ai",label:"AI"}]}
              value={engine}
              onSelect={v=>{resetCopied();engine.set(v);void translate(snapshot());}}
            />
            <HeaderSegment
              prefix="translation-target"
              options={[{id:"zh-CN",label:"中"},{id:"en",label:"英"}]}
              value={target}
              onSelect={v=>{resetCopied();target.set(v);void translate(snapshot());}}
            />
          </>
        }
        footerLeft={
          <>
            <If when={!pending()&&(!translation()||prefs.copy.enabled())}>
              <SipButton
                size="sm"
                variant="ghost"
                testID="translation-copy"
                icon={translation()?Copy:RefreshCw}
                label={()=>translation()?t("selection.copyTranslation"):t("selection.retry")}
                done={copied}
                doneLabel={t("common.copied")}
                onPress={async()=>{
                  if(!translation())return translate(snapshot());
                  try{
                    await Clipboard.write({text:translation()});
                    resetCopied();copied.set(true);
                    copyTimer=setTimeout(()=>copied.set(false),1600);
                    notify("已复制译文");
                  }catch{notify("无法复制译文","error");}
                }}
              />
            </If>
            <If when={snapshot().quote.sourceKind==="book"&&prefs.note.enabled()&&!!translation()}>
              <SipButton
                size="sm"
                variant="ghost"
                icon={PenLine}
                label="存笔记"
                loading={savingNote}
                loadingLabel="保存中…"
                onPress={async()=>{
                  const p=snapshot();
                  savingNote.set(true);
                  try{if(await collect(p,"note","amber",translation())&&current()===p)close();}
                  finally{savingNote.set(false);}
                }}
              />
            </If>
          </>
        }
        footerRight={
          <>
            <If when={prefs.lookup.enabled() && /[a-zA-Z]/.test(raw())}>
              <SipButton
                size="sm"
                testID="translation-vocab"
                icon={BookOpen}
                variant={()=>prefs.quote.enabled()?"secondary":"primary"}
                label={()=>single()?"加入生词本":"选词收藏"}
                loading={adding}
                loadingLabel="加入中…"
                done={()=>Boolean(single()&&known(word()))}
                doneLabel="已加入生词本"
                disabled={()=>pending()||Boolean(single()&&known(word()))}
                onPress={()=>{
                  const p=snapshot();
                  if(single())return add(p,word());
                  const src=wordSource(p,target()==="zh-CN"?translation():undefined);
                  const selected=raw();
                  close();openWordCard({...src,choices:selected});
                }}
              />
            </If>
            <If when={prefs.quote.enabled()}>
              <SipButton
                size="sm"
                variant="primary"
                icon={Bookmark}
                label={t("selection.quote")}
                testID="translation-quote"
                loading={savingQuote}
                loadingLabel="收藏中…"
                disabled={pending}
                onPress={async()=>{
                  const p=snapshot();
                  savingQuote.set(true);
                  try{
                    if(await collect({...p,quote:{...p.quote,quoteZh:target()==="zh-CN"?translation():p.quote.quoteZh}},"quote")&&current()===p)close();
                  }finally{savingQuote.set(false);}
                }}
              />
            </If>
          </>
        }
      >
        <Scroll style={{height:Math.min(264,74+Math.ceil((raw().length+translation().length)/28)*24)}}>
          <View selectable class="gap-3">
            <View class="rounded-xl bg-muted px-3.5 py-2.5">
              <Text class="text-[13.5px] leading-[21px] text-[#6B665F] dark:text-[#AAA49B]">{raw()}</Text>
            </View>
            <If when={pending()} else={
              <Text class={"text-[16.5px] leading-[27px] px-0.5 "+(translation()?ink:"text-[14px] text-[#847E76] dark:text-[#9E988E]")}>
                {translation()||"暂时无法翻译，可切换引擎或点击重试。"}
              </Text>
            }>
              <View class="flex-row items-center gap-2 px-0.5 py-1">
                <SipSpinner size={14} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.22)"/>
                <Text class="text-[14px] text-[#7D776F] dark:text-muted-foreground">正在翻译…</Text>
              </View>
            </If>
          </View>
        </Scroll>
        <If when={Boolean(sourceLine())}>
          <Text class="text-[11.5px] leading-[17px] text-[#857F77] dark:text-[#9E988E] line-clamp-2">{sourceLine()}</Text>
        </If>
      </SipDialog>;
    }}</If>
  </>;
}
