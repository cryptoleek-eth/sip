/**
 * [INPUT]: 读取播放器时间、音量与速率。Popup 挂在窗口根层。
 * [OUTPUT]: 进度不可用时禁用定位。RateMenu、VolumeMenu 和 SeekBar。拖动只在松开时定位一次。
 * [POS]: 节目和精读共用速率菜单。调用方分别保存播放倍速和朗读语速。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { platform } from "os";
import { cleanup, PanResponder, signal, Text, View } from "nsh";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, Ico, Volume2, VolumeX } from "./Icons";
import { Popup, popupAnchor, SipPopoverCard } from "./Popup";
import { SipTooltip } from "./SipTooltip";

export const MEDIA_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
export const READ_RATES = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, ...(platform() === "windows" ? [2.25, 2.5] : [])];

export function RateMenu(p:{
  rate:()=>number; change:(rate:number)=>void; reading?:boolean; cinema?:boolean;
  onOpen?:(value:boolean)=>void;
}){
  const anchor=popupAnchor();
  const open=signal(false);
  const id=p.reading?"read-rate":"media-rate";
  const rates=[...(p.reading?READ_RATES:MEDIA_RATES)].reverse();
  function show(next:boolean){open.set(next);p.onOpen?.(next);}
  cleanup(()=>{if(open())p.onOpen?.(false);});
  return <>
    <View testID={id} ref={anchor.ref} role="button"
      accessibilityLabel={p.reading ? "朗读语速" : "播放速度"}
      tooltip={<SipTooltip label={p.reading ? "朗读语速" : "播放速度"} placement="top" disabled={open} />}
      style={{ cursor: "pointer", height: 26 }}
      onPress={()=>show(!open())}
      class={p.cinema?"flex-row items-center justify-center rounded-md border border-white/20 px-2 hover:bg-white/10 active:opacity-75":"flex-row items-center justify-center rounded-md border border-border bg-card px-2 hover:bg-accent active:opacity-75"}>
      <Text class={p.cinema?"text-[11px] font-mono text-white":"text-[11px] font-mono text-muted-foreground"} style={{ fontVariant: ["tabular-nums"] }}>{p.rate()}×</Text>
    </View>
    <If when={open()}>
      <Popup anchor={anchor} above={!p.reading} align="end" close={()=>show(false)}>
        <SipPopoverCard class="w-[114px] p-1">
          <Each of={rates}>{r=>
            <View testID={id+"-"+r()} role="button" style={{ cursor: "pointer" }} onPress={()=>{show(false);p.change(r());}}
              class={p.rate()===r()?"rounded-lg h-8 flex-row items-center px-3 justify-between bg-sip-dot/12":"rounded-lg h-8 flex-row items-center px-3 justify-between hover:bg-accent active:opacity-75"}>
              <Text class={p.rate()===r()?"text-[13px] text-sip-accent font-semibold":"text-[13px] text-foreground"} style={{ fontVariant: ["tabular-nums"] }}>{r()===1?"正常":r()+"×"}</Text>
              <If when={p.rate()===r()}><Ico icon={Check} size={13} class={SIP_ACCENT.icon}/></If>
            </View>
          }</Each>
        </SipPopoverCard>
      </Popup>
    </If>
  </>;
}

export function VolumeMenu(p:{level:()=>number; toggle:()=>void; cinema?:boolean}){
  return <View testID="media-mute" role="button"
    accessibilityLabel={p.level() ? "静音" : "取消静音"}
    tooltip={<SipTooltip label={() => (p.level() ? "静音" : "取消静音")} shortcut="M" placement="top" />}
    style={{ cursor: "pointer", width: 26, height: 26 }}
    onPress={p.toggle} class={p.cinema ? "items-center justify-center rounded-md hover:bg-white/10 active:opacity-75" : "items-center justify-center rounded-md hover:bg-accent active:opacity-75"}>
    <Ico icon={p.level()?Volume2:VolumeX} size={14} class={p.cinema?"text-white":"text-muted-foreground"}/>
  </View>;
}

export function SeekBar(p:{fraction:()=>number;seek:(fraction:number)=>void;cinema?:boolean;resize:(width:number)=>void;drag:(fraction:number|null)=>void;disabled?:()=>boolean}){
  const drag=signal<number|null>(null);
  let width=0, start=0;
  const isDisabled = () => Boolean(p.disabled?.());
  const preview=(x:number|null)=>{
    if (isDisabled()) { drag.set(null); p.drag(null); return; }
    const pos=x===null || !width ? null : Math.min(1,Math.max(0,x/width));
    drag.set(pos);
    p.drag(pos);
  };
  const pan=PanResponder.create({
    onStartShouldSetPanResponder:()=>!isDisabled(),
    onPanResponderGrant:e=>{start=e.nativeEvent.locationX;preview(start);},
    onPanResponderMove:(_,g)=>preview(start+g.dx),
    onPanResponderRelease:()=>{const pos=drag();preview(null);if(pos!==null && !isDisabled())p.seek(pos);},
    onPanResponderTerminate:()=>preview(null),
  });
  cleanup(()=>{if(drag()!==null)preview(null);});
  const pct = () => Math.min(100, Math.max(0, 100 * (drag() ?? p.fraction())));
  return <View testID="media-seek" accessibilityLabel="播放进度条" style={{ cursor: isDisabled() ? "default" : "pointer" }} {...pan.panHandlers}
    onLayout={e=>{width=e.bounds.size.width;if(width>0)p.resize(width);}} class="py-2 px-1.5 justify-center relative">
    <View class={p.cinema?"h-1.5 rounded-full bg-white/20 overflow-hidden":"h-1.5 rounded-full bg-border overflow-hidden"}>
      <View class="h-full rounded-full bg-sip-dot" style={{width:`${pct()}%`}}/>
    </View>
    <View class="absolute left-1.5 right-1.5 justify-center" style={{ pointerEvents: "none" }}>
      <View
        class="rounded-full bg-sip-dot border-2 border-background shadow-sm"
        style={{
          width: drag() !== null ? 13 : 10,
          height: drag() !== null ? 13 : 10,
          left: `${pct()}%`,
          marginLeft: drag() !== null ? -6.5 : -5,
        }}
      />
    </View>
  </View>;
}
