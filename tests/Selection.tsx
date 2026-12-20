/**
 * [INPUT]: 静态引入 firstTouch 和 briefingVideo 供原生测试解包。选文工具栏和三类合成选文。内存替换翻译与写入。
 * [OUTPUT]: 原生浮条、翻译弹窗和可核对的入库结果。
 * [POS]: 隔离用户收藏，供 Selection.test.tsx 验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import {mount,Overlay,signal,Text,View} from "nsh";
import {Window} from "nsh/desktop";
import {sipApi} from "../src/api/client";
import {SelectionBar,SelectionTranslation} from "../src/components/SelectionTools";
import {articlePassage,bookPassage,mediaPassage,type Passage} from "../src/store/selection";
import {activeBookDetail} from "../src/store/bookStore";
import {HighlightsView} from "../src/components/HighlightsView";
import {activeChannel,activeEpisodeDetail,highlights,vocabBook} from "../src/store/appStore";
import type {BookDetailPayload,BookItem,EpisodeDetail,RssArticle,VocabBookResponse,BookLookupResponse} from "../src/types";

const sentence="Listen to the river.";
const article=articlePassage({id:"a",sourceName:"声音散步",link:"https://example.org/river"} as RssArticle,
  "河边的清晨","river",sentence,14);
const book=bookPassage({id:"b",title:"河流",author:"河岸"} as BookItem,
  {text:"river",sentence,cfi:"epubcfi(/6/4)",page:8},"春日");
const media=mediaPassage({episode:{id:"p",title:"沿河",videoId:"v"},show:{title:"散步"},
  transcript:{segments:[{text:sentence,start:18,end:21}]},study:{offset:2},zh:["听听河流。"]} as unknown as EpisodeDetail,0,sentence);

sipApi.bookLookup=async()=>({translation:"河流"} as BookLookupResponse);
sipApi.addHighlight=async payload=>({highlight:{timeLabel:"",quoteZh:"",note:"",...payload,id:payload.sourceId,createdAt:0}});
sipApi.addVocabWord=async item=>({words:[item]} as unknown as VocabBookResponse);
sipApi.getBookDetail=async id=>({book:{id,lastCfi:"old",lastPage:1},appearance:{},prompts:[]} as unknown as BookDetailPayload);
sipApi.getEpisodeDetail=async id=>({episode:{id,title:"沿河",progress:80},study:{offset:3}} as unknown as EpisodeDetail);
const selected=signal<Passage|null>(null);
const latest=()=>highlights()[0];
const word=()=>vocabBook()?.words[0];
mount(()=><Window id="main" title="选文" defaultSize={{width:900,height:650}}>
  <View class="flex-1 items-center justify-center gap-4 bg-[#FAF9F6]">
    <View class="flex-row gap-4">
      <View testID="article" onPress={()=>selected.set(article)}><Text>文章</Text></View>
      <View testID="book" onPress={()=>selected.set(book)}><Text>电子书</Text></View>
      <View testID="media" onPress={()=>selected.set(media)}><Text>播客</Text></View>
    </View>
    <Text class="text-[22px]">{sentence}</Text>
    <View testID="library" onPress={()=>{
      highlights.update(items=>items.map(h=>h.sourceKind==="media"?{...h,sourceUrl:""}:h));
      activeChannel.set({mode:"highlights",label:"金句"});
    }}><Text>金句</Text></View>
    <If when={activeChannel().mode==="highlights"}>
      <View style={{width:840,height:380}}><HighlightsView/></View>
    </If>
    <If when={activeBookDetail()}>{d=><Text>{d().book.lastCfi+"@"+d().book.lastPage}</Text>}</If>
    <If when={activeEpisodeDetail()}>{d=><Text>{d().episode.id+"@"+d().episode.progress}</Text>}</If>
    <If when={!!word()}><Text>{[word()?.word,word()?.meaning,word()?.episodeId,word()?.sentence].join("|")}</Text></If>
    <If when={!!latest()}>
    <Text>{[latest()?.sourceId,latest()?.sourceTitle,latest()?.sourceAuthor,latest()?.sourceUrl].join("|")}</Text>
    <Text>{[latest()?.quoteOrig,latest()?.quoteZh,latest()?.positionOrder,latest()?.timeLabel,latest()?.timestampSec].join("|")}</Text>
    <Text>{[latest()?.color,latest()?.note,latest()?.tags?.join(","),highlights().length].join("|")}</Text>
    </If>
    <If when={selected()}>{p=>
      <Overlay anchor={{origin:{x:420,y:265},size:{width:60,height:24}}} placement="top" offset={8}>
        <SelectionBar prefix="sample" passage={p} canLookup ask={()=>{}} close={()=>selected.set(null)}/>
      </Overlay>}
    </If>
    <SelectionTranslation/>
  </View>
</Window>);
