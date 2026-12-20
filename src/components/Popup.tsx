/**
 * [INPUT]: 触发按钮的原生 ViewRef、关闭动作、内容与 SIP_BACKDROP.popover。
 * [OUTPUT]: popupAnchor 记录按钮，Popup 在根层按指定边缘对齐菜单和拦截层，SipPopoverCard 提供统一毛玻璃浮层容器，并导出 openPopupCount 与 closeTopPopup。
 * [POS]: 工具栏、侧栏和滚动列表共用。弹层脱离父级裁剪和列表的绘制顺序。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Overlay, signal, View, type ViewRef, type ViewStyle } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import { SIP_BACKDROP } from "../utils/tokens";

const popupClosers: (() => void)[] = [];
export const openPopupCount = signal(0);

export function closeTopPopup(): boolean {
  const top = popupClosers[popupClosers.length - 1];
  if (!top) return false;
  top();
  return true;
}

export function popupAnchor(){
  let node:ViewRef|null=null;
  return {ref:(r:ViewRef)=>{node=r;},current:()=>node};
}

export function SipPopoverCard(p: {
  class?: string;
  style?: ViewStyle;
  testID?: string;
  children?: JSX.Element;
}) {
  return (
    <View
      testID={p.testID}
      macos={SIP_BACKDROP.popover}
      class={`rounded-xl border border-border bg-popover shadow-lg ${p.class ?? "p-1.5"}`}
      style={p.style}
    >
      {p.children}
    </View>
  );
}

export function Popup(p:{anchor:ReturnType<typeof popupAnchor>;close:()=>void;above?:boolean;align?:"start"|"end";children?:JSX.Element}){
  const closer = () => p.close();
  popupClosers.push(closer);
  openPopupCount.set(popupClosers.length);
  cleanup(() => {
    const idx = popupClosers.lastIndexOf(closer);
    if (idx >= 0) popupClosers.splice(idx, 1);
    openPopupCount.set(popupClosers.length);
  });
  return <>
    <Overlay class="absolute inset-0">
      <View testID="popup-dismiss" accessibilityLabel="关闭菜单" class="flex-1" role="button" focusable={false} onPress={p.close}/>
    </Overlay>
    <Overlay anchor={p.anchor.current()} placement={p.above?"top":"bottom"} align={p.align??(p.above?"start":"end")}
      margin={10} offset={7} onCancel={p.close}>
      <View testID="popup-content" focusable={false} onPress={()=>{}}>{p.children}</View>
    </Overlay>
  </>;
}
