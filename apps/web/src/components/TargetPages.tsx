import { useMemo, useState } from "react";
import { formatPageRange, parsePageRange } from "@pdf-forge/core";
import { targetPageIds } from "../state/actions";
import { getDoc } from "../state/store";

/** 「すべて／選択中／範囲」の対象ページ。indices は 0 始まり */
export function useTargetPages() {
  const pageCount = getDoc().pages.length;
  const initial = useMemo(() => {
    const ids = new Set(targetPageIds());
    return getDoc()
      .pages.map((p, i) => (ids.has(p.id) ? i : -1))
      .filter((i) => i >= 0);
  }, []);
  const [scope, setScope] = useState<"selected" | "all" | "range">(initial.length && initial.length < pageCount ? "selected" : "all");
  const [rangeText, setRangeText] = useState(formatPageRange(initial));

  let indices: number[] = [];
  let error = "";
  try {
    indices =
      scope === "all" ? Array.from({ length: pageCount }, (_, i) => i) : scope === "selected" ? initial : parsePageRange(rangeText, pageCount);
  } catch (e) {
    error = (e as Error).message;
  }
  const pages = getDoc().pages;
  const ids = indices.map((i) => pages[i].id);
  return { pageCount, initial, scope, setScope, rangeText, setRangeText, indices, ids, error };
}

export function TargetFieldset({ t }: { t: ReturnType<typeof useTargetPages> }) {
  return (
    <fieldset>
      <legend>対象</legend>
      <label>
        <input type="radio" checked={t.scope === "all"} onChange={() => t.setScope("all")} /> すべてのページ（{t.pageCount}）
      </label>
      <label>
        <input type="radio" checked={t.scope === "selected"} disabled={!t.initial.length} onChange={() => t.setScope("selected")} /> 選択中のページ（
        {t.initial.length}）
      </label>
      <label className="inline">
        <input type="radio" checked={t.scope === "range"} onChange={() => t.setScope("range")} /> 範囲
        <input
          type="text"
          value={t.rangeText}
          placeholder="例：1-3, 5"
          onFocus={() => t.setScope("range")}
          onChange={(e) => t.setRangeText(e.target.value)}
          aria-label="ページ範囲"
          aria-invalid={!!t.error}
          data-testid="target-range"
        />
      </label>
      {t.error && <p className="error-text">{t.error}</p>}
    </fieldset>
  );
}
