/**
 * サムネイル一覧（サイドバー）と、ページ整理用の格子表示。
 * クリックで選択（Ctrl で追加、Shift で範囲）、ドラッグで並べ替え（選択中のページはまとめて動く）。
 */
import { memo } from "react";
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { pageGeometry, type PageRef } from "@pdf-forge/core";
import { movePagesTo, selectPage } from "../state/actions";
import { getDoc, requestScroll, useDoc, useEditor } from "../state/store";
import { PageFrame } from "./PageFrame";

function onDragEnd(e: DragEndEvent) {
  const activeId = String(e.active.id);
  const overId = e.over ? String(e.over.id) : null;
  if (!overId || overId === activeId) return;
  const pages = getDoc().pages;
  const sel = useEditor.getState().selection;
  const moving = sel.includes(activeId) ? pages.filter((p) => sel.includes(p.id)).map((p) => p.id) : [activeId];
  if (moving.includes(overId)) return;
  const from = pages.findIndex((p) => p.id === activeId);
  const to = pages.findIndex((p) => p.id === overId);
  const rest = pages.filter((p) => !moving.includes(p.id));
  const overInRest = rest.findIndex((p) => p.id === overId);
  // 下へ動かしたときは over の後ろ、上へ動かしたときは over の前に入れる
  const beforeId = to > from ? (rest[overInRest + 1]?.id ?? null) : overId;
  movePagesTo(moving, beforeId);
  if (!sel.includes(activeId)) useEditor.setState({ selection: [activeId], anchor: activeId, activePageId: activeId });
}

const Thumb = memo(function Thumb({ page, number, box, selected, active }: { page: PageRef; number: number; box: number; selected: boolean; active: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: page.id });
  const g = pageGeometry(page);
  const k = box / Math.max(g.size.width, g.size.height);
  return (
    <li
      ref={setNodeRef}
      className={`thumb ${selected ? "is-selected" : ""} ${active ? "is-active" : ""} ${isDragging ? "is-dragging" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...listeners}
      aria-label={`${number}ページ目${selected ? "（選択中）" : ""}`}
      aria-selected={selected}
      role="option"
      onClick={(e) => {
        selectPage(page.id, e.shiftKey ? "range" : e.ctrlKey || e.metaKey ? "toggle" : "single");
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey) requestScroll(page.id);
      }}
      data-testid="thumb"
    >
      <div className="thumb-box" style={{ width: box, height: box }}>
        <PageFrame page={page} pxPerPt={k} />
      </div>
      <span className="thumb-number">{number}</span>
    </li>
  );
});

export function PageList({ variant }: { variant: "sidebar" | "grid" }) {
  const doc = useDoc();
  const selection = useEditor((s) => s.selection);
  const activePageId = useEditor((s) => s.activePageId);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const sel = new Set(selection);
  const box = variant === "sidebar" ? 128 : 168;

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={doc.pages.map((p) => p.id)} strategy={variant === "sidebar" ? verticalListSortingStrategy : rectSortingStrategy}>
        <ul className={`page-list page-list-${variant}`} role="listbox" aria-multiselectable aria-label="ページ一覧">
          {doc.pages.map((p, i) => (
            <Thumb key={p.id} page={p} number={i + 1} box={box} selected={sel.has(p.id)} active={p.id === activePageId} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}
