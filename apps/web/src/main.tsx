import { createRoot } from "react-dom/client";
import { TEXT_FONT_FAMILY } from "@pdf-forge/core";
import fontUrl from "@expo-google-fonts/noto-sans-jp/400Regular/NotoSansJP_400Regular.ttf?url";
import { App } from "./App";
import { isTauri } from "./platform";
import { confirmDialog, useEditor } from "./state/store";
import { checkPendingSession, flushAutosave, startAutosave } from "./state/autosave";
import { loadRecent } from "./state/recent";
import "./styles.css";

// 追加テキストは PDF に埋め込むのと同じ書体で表示する（使うまで読み込まれない）
const style = document.createElement("style");
style.textContent = `@font-face { font-family: "${TEXT_FONT_FAMILY}"; src: url("${fontUrl}") format("truetype"); font-display: block; }`;
document.head.appendChild(style);

if (isTauri) {
  // デスクトップ版：未保存のまま閉じようとしたら確認し、タイトルバーにファイル名を出す
  void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => {
    const win = getCurrentWindow();
    void win.onCloseRequested(async (event) => {
      const s = useEditor.getState();
      const dirty = s.history.present !== s.savedState && s.history.present.pages.length > 0;
      if (!dirty) return;
      event.preventDefault();
      if (await confirmDialog("保存していない変更があります", "変更を破棄して終了しますか？", "破棄して終了")) await win.destroy();
    });
    new MutationObserver(() => void win.setTitle(document.title)).observe(document.querySelector("title")!, { childList: true });
  });
}

// 作業の自動退避と最近使ったファイル（ブラウザ内に保存）
startAutosave();
void checkPendingSession();
void loadRecent();

// 自動テスト用：?debug を付けて開いたときだけ状態を覗けるようにする
if (new URLSearchParams(location.search).has("debug")) {
  (window as unknown as { __pdfForge: unknown }).__pdfForge = { useEditor, flushAutosave };
}

createRoot(document.getElementById("root")!).render(<App />);
