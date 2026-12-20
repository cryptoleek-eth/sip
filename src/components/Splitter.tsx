/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on nsh primitives (PanResponder, signal, View)
 * [OUTPUT]: exports Splitter draggable vertical pane divider with col-resize cursor and double-click reset
 * [POS]: Reusable column resizer used across SipShell (Sidebar/StreamList), ArticleReader (Inspector), and MediaWorkspace (Video/Companion Panel)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { colorScheme, PanResponder, signal, View } from "nsh";

export interface SplitterProps {
  /** Current width accessor of the target column */
  value: () => number;
  min: number;
  max: number | (() => number);
  defaultValue: number;
  /** "right" = splitter sits on right edge of column (drag right grows); "left" = sits on left edge (drag left grows) */
  edge: "left" | "right";
  /** Live update while dragging */
  onChange: (next: number) => void;
  /** Persisted commit on drag end or double-click reset */
  onCommit?: (next: number) => void;
  testID?: string;
}

export function Splitter(props: SplitterProps) {
  const dragging = signal(false);
  const hovered = signal(false);
  let startWidth = props.defaultValue;
  let lastWidth = props.defaultValue;

  const resolveMax = () => (typeof props.max === "function" ? props.max() : props.max);
  const clamp = (w: number) => Math.round(Math.min(resolveMax(), Math.max(props.min, w)));

  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      startWidth = props.value();
      lastWidth = startWidth;
      dragging.set(true);
    },
    onPanResponderMove: (_e, g) => {
      const next = clamp(props.edge === "right" ? startWidth + g.dx : startWidth - g.dx);
      if (next !== lastWidth) {
        lastWidth = next;
        props.onChange(next);
      }
    },
    onPanResponderRelease: () => {
      dragging.set(false);
      props.onCommit?.(lastWidth);
    },
    onPanResponderTerminate: () => {
      dragging.set(false);
      props.onCommit?.(lastWidth);
    },
  });

  return (
    <View
      testID={props.testID}
      {...pan.panHandlers}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onPress={(e) => {
        if (e.clickCount >= 2) {
          props.onChange(props.defaultValue);
          props.onCommit?.(props.defaultValue);
        }
      }}
      style={{
        width: 7,
        marginLeft: -3,
        marginRight: -3,
        zIndex: 15,
        cursor: "col-resize",
      }}
      class="items-center justify-center"
    >
      <View
        style={{
          width: 1,
          backgroundColor: dragging()
            ? SIP_ACCENT.mark
            : activeThemePalette(colorScheme()).border,
          opacity: dragging() ? 0.9 : hovered() ? 1 : 0.72,
        }}
        class="h-full"
      />
    </View>
  );
}
