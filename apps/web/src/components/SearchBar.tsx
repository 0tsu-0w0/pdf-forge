import { useEffect, useMemo, useRef } from "react";
import { allHits, clearSearch, runSearch, stepHit, useSearch, type HitRef } from "../state/search";
import { useDoc } from "../state/store";

/** 本文の右上に出す検索欄（Ctrl+F） */
export function SearchBar() {
  const s = useSearch();
  const doc = useDoc();
  const timer = useRef<number>(0);
  // 結果・文書が変わったら数え直す
  const hits = useMemo(() => (s.searched ? allHits(doc) : []), [doc, s.results, s.searched, s.matchCase]); // eslint-disable-line react-hooks/exhaustive-deps
  const index = s.current ? hits.findIndex((h: HitRef) => h.pageId === s.current!.pageId && h.n === s.current!.n) : -1;

  // 入力が止まったら探す
  useEffect(() => () => clearTimeout(timer.current), []);
  const schedule = () => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void runSearch(), 350);
  };

  if (!s.open) return null;
  const status = !s.searched
    ? ""
    : hits.length
      ? `${index >= 0 ? index + 1 : "-"} / ${hits.length}件`
      : s.running
        ? "探しています…"
        : "見つかりません";

  return (
    <div className="search-bar" role="search" aria-label="文書内を検索">
      <input
        type="search"
        value={s.query}
        placeholder="文書内を検索"
        aria-label="検索する文字列"
        data-testid="search-input"
        onChange={(e) => {
          useSearch.setState({ query: e.target.value });
          schedule();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            clearTimeout(timer.current);
            if (s.searched !== s.query.trim()) void runSearch();
            else stepHit(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            clearSearch();
          }
        }}
      />
      <span className="search-status" aria-live="polite" data-testid="search-status">
        {status}
        {s.running && s.total > 0 && hits.length > 0 && <small>（{Math.round((s.done / s.total) * 100)}%）</small>}
      </span>
      <button onClick={() => stepHit(-1)} disabled={!hits.length} title="前へ（Shift+Enter）" aria-label="前へ">
        ↑
      </button>
      <button onClick={() => stepHit(1)} disabled={!hits.length} title="次へ（Enter）" aria-label="次へ" data-testid="search-next">
        ↓
      </button>
      <label className="search-case" title="大文字と小文字を区別する">
        <input
          type="checkbox"
          checked={s.matchCase}
          onChange={(e) => {
            useSearch.setState({ matchCase: e.target.checked });
            if (s.searched) void runSearch();
          }}
        />
        Aa
      </label>
      <button onClick={() => clearSearch()} title="閉じる（Esc）" aria-label="検索を閉じる">
        ×
      </button>
    </div>
  );
}
