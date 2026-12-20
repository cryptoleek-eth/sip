import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
const read = f => readFileSync('src/'+f, 'utf8');
function signal(x) {const f=()=>x; f.set=n=>{x=n};return f}
function evaluate(src,ctx) {
  return runInNewContext(stripTypeScriptTypes(src.replace(/^import .*$/gm,'').replace(/^export /gm,'')),ctx);
}
test('Windows voice selection preserves local choices and rejects legacy Mac voices',()=>{
 const settings={subcast:{}};
 const ctx={signal,platform:()=>'windows',unifiedSettings:()=>settings};
 const api=evaluate(read('utils/ttsCatalog.ts')+'\n;({resolveActiveTtsProfile,systemVoices,speechUrl,systemVoiceOptions})',ctx);
 const voice='Microsoft Huihui Desktop';
 api.systemVoices.set([{id:voice,name:voice,lang:'zh-CN'}]);
 assert.equal(api.resolveActiveTtsProfile().engine,'system');
 settings.subcast={ttsEngine:'macos',ttsServices:{system:{voice:'Tingting'}}};
 assert.equal(api.resolveActiveTtsProfile().voice,'');
 settings.subcast.ttsServices.system.voice=voice;
 assert.equal(api.resolveActiveTtsProfile().voice,voice);
 assert.equal(api.systemVoiceOptions()[1].id,voice);
 assert.equal(api.speechUrl('G:\\Book file.wav'),'file:///G:/Book%20file.wav');
 settings.subcast.ttsEngine='edge';
 assert.equal(api.resolveActiveTtsProfile().engine,'edge');
});
test('2.5x read rate survives startup',()=>{
 const fn=read('utils/ttsController.ts').match(/function initialRate\(\)[^]*?\n}/)[0];
 assert.equal(evaluate(fn+'\ninitialRate()', {sipSettings:()=>({readRate:2.5})}),2.5);
});
test('adding a folder is idle until manual scan, preserves saved folder and reloads imported books',async()=>{
 const shell=read('components/SipShell.tsx');
 const src=read('components/WatchFolders.tsx');
 assert.doesNotMatch(shell,/useFolderScan|scanWatchFolder/);
 assert.doesNotMatch(src,/setTimeout|setInterval/);
 assert.match(src,/onPress=\{\(\)=>scan\(\)\}/);
 let calls=0,reloads=0;
 const cfg={watchFolder:'G:\\Books\\Downloads'};
 const sipApi={pickLocalFolder:async()=>({path:'D:\\another'}),scanWatchFolder:async()=>{calls++;return {scanned:1,imported:1}}};
 const ui=evaluate(src.slice(0,src.indexOf('  return <View'))+'\nreturn {add,scan};}\nWatchFolders()', {signal,bookAppearance:()=>cfg,sipApi,updateBookAppearance:async v=>Object.assign(cfg,v),reloadBooks:async()=>reloads++,notify:()=>{}});
 await ui.add();
 assert.equal(cfg.watchFolders[0],'G:\\Books\\Downloads');
 assert.equal(cfg.watchFolders.length,2);
 assert.equal(calls,0);
 await ui.scan();
 assert.equal(calls,1);
 assert.equal(reloads,1);
});

test('article follows the current sentence, ignores stale updates and resumes after manual scrolling',()=>{
 const src=read('components/ArticleReader.tsx');
 const ctr=read('utils/ttsController.ts');
 const region=src.slice(src.indexOf('const ARTICLE_TTS_OWNER'),src.indexOf('const ttsLoading',src.indexOf('const ARTICLE_TTS_OWNER')));
 const methods=['markManualScroll','setFollow'].map(name=>ctr.match(new RegExp('  '+name+'\\([^]*?\\n  }'))[0]).join('\n');
 const tasks=[], hits=[];
 let effect;
 const api=evaluate('class Controller {\n'+methods+'\n}\n'+
  'const sipTts=Object.assign(new Controller(),{isOwner:()=>true,index:signal(0),items:()=>[1,2,3],follow:signal(true),awayFromReader:signal(false)});\n'+
  region+'\nttsOpen.set(true); sentenceList={scrollToIndex:record}; sipTts',
  {signal,computed:fn=>fn,effect:fn=>{effect=fn},cleanup:()=>{},setTimeout:fn=>tasks.push(fn),record:v=>hits.push(v.index)});
 effect(); api.index.set(1); tasks.shift()();
 effect(); tasks.shift()();
 api.markManualScroll(); api.index.set(2); effect();
 assert.deepEqual(hits,[1]); assert.equal(tasks.length,0);
 api.setFollow(true); effect(); tasks.shift()();
 assert.deepEqual(hits,[1,2]);
});
