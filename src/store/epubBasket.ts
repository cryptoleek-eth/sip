/**
 * [INPUT]: depends on signal from "nsh"
 * [OUTPUT]: exports EpubBasketItem, epubSelectMode, epubBasketItems, epubDialogOpen, and cross-channel basket helpers (start/exit/toggle/add/remove/reorder/move/clear/open/close)
 * [POS]: Global cross-channel & cross-modality EPUB curation basket allowing users to pick articles and transcribed/deep-read audio/video episodes across any channels and compile one mixed EPUB 3 digest
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal } from "nsh";

export type EpubItemKind = "article" | "episode";

export interface EpubBasketItem {
  kind: EpubItemKind;
  id: string;
  title: string;
  sourceName: string;
  publishedTs: number;
  badge?: "文章" | "精读" | "字幕";
}

export const epubSelectMode = signal(false);
export const epubBasketItems = signal<EpubBasketItem[]>([]);
export const epubDialogOpen = signal(false);

function itemKey(kind: EpubItemKind, id: string): string {
  return `${kind}:${id}`;
}

export function isInEpubBasket(kind: EpubItemKind, id: string): boolean {
  const k = itemKey(kind, id);
  return epubBasketItems().some((it) => itemKey(it.kind, it.id) === k);
}

export function startEpubSelectMode(initialItem?: EpubBasketItem) {
  epubSelectMode.set(true);
  if (initialItem) {
    addEpubBasketItems([initialItem]);
  }
}

export function exitEpubSelectMode() {
  epubSelectMode.set(false);
}

export function toggleEpubBasketItem(item: EpubBasketItem) {
  const k = itemKey(item.kind, item.id);
  epubBasketItems.update((list) => {
    const idx = list.findIndex((it) => itemKey(it.kind, it.id) === k);
    if (idx >= 0) {
      return list.filter((_, i) => i !== idx);
    }
    return [...list, item];
  });
}

export function addEpubBasketItems(items: EpubBasketItem[]) {
  if (items.length === 0) return;
  epubBasketItems.update((list) => {
    const seen = new Set(list.map((it) => itemKey(it.kind, it.id)));
    const additions: EpubBasketItem[] = [];
    for (const it of items) {
      const k = itemKey(it.kind, it.id);
      if (!seen.has(k)) {
        seen.add(k);
        additions.push(it);
      }
    }
    return additions.length > 0 ? [...list, ...additions] : list;
  });
}

export function removeEpubBasketItem(kind: EpubItemKind, id: string) {
  const k = itemKey(kind, id);
  epubBasketItems.update((list) => list.filter((it) => itemKey(it.kind, it.id) !== k));
}

export function reorderEpubBasket(order: "oldest" | "newest" | "manual") {
  if (order === "manual") return;
  epubBasketItems.update((list) => {
    const copy = [...list];
    copy.sort((a, b) =>
      order === "oldest"
        ? (a.publishedTs || 0) - (b.publishedTs || 0)
        : (b.publishedTs || 0) - (a.publishedTs || 0)
    );
    return copy;
  });
}

export function moveEpubBasketItem(index: number, delta: -1 | 1) {
  epubBasketItems.update((list) => {
    const target = index + delta;
    if (index < 0 || index >= list.length || target < 0 || target >= list.length) {
      return list;
    }
    const copy = [...list];
    const tmp = copy[index];
    copy[index] = copy[target];
    copy[target] = tmp;
    return copy;
  });
}

export function clearEpubBasket() {
  epubBasketItems.set([]);
}

export function openEpubMakerDialog() {
  if (epubBasketItems().length === 0) return;
  epubDialogOpen.set(true);
}

export function closeEpubMakerDialog() {
  epubDialogOpen.set(false);
}
