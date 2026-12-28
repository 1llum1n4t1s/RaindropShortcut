// Web ページの左端に、ブックマークのアイコン列 (sidebar.html) を置く content script。
// 一覧の中身はページから読めないよう iframe 側だけで扱い、ここではページの内容を読まない。
(() => {
  "use strict";

  const INSTANCE = "raindropShortcutSidebar";
  const FRAME_ID = "raindrop-shortcut-sidebar";
  // <html> に付ける data 属性。ページ本来の余白と、今それを預かっているスクリプトを記す。
  const BACKUP = "raindropShortcutSidebar";
  const owner = crypto.getRandomValues(new Uint32Array(2)).join("-");
  const WIDTH = "48px";
  // ページ側が消し続ける場合に、付け直しの応酬を打ち切る回数 (1秒あたり)。
  const MAX_REPAIRS_PER_SECOND = 20;
  // 読み込みの終わらないページでも、DOM の完成からこの時間が過ぎたら列を出す。
  const LOAD_WAIT_MS = 2000;
  const pageStyles = { "margin-left": WIDTH, "max-width": `calc(100% - ${WIDTH})` };

  // PDF や画像・XML の表示画面は対象にしない。
  if (!(document.documentElement instanceof HTMLHtmlElement) || !/html/.test(document.contentType)) return;

  // 二重に注入されたときや拡張の更新後は、前のものを片付けて作り直す。
  globalThis[INSTANCE]?.dispose();
  // 更新前のスクリプトには触れないため、ページ本来の余白は <html> に残した控えから引き継ぐ。
  document.getElementById(FRAME_ID)?.remove();
  const backup = readBackup(document.documentElement);
  if (backup) restoreStyles(document.documentElement, backup.styles);

  function readBackup(element) {
    try {
      const saved = JSON.parse(element.dataset[BACKUP]);
      return Array.isArray(saved?.styles) ? saved : null;
    } catch {
      // 控えが無い・壊れているときは、今の余白を元の値とみなす。
      return null;
    }
  }

  function readStyles(element) {
    return Object.keys(pageStyles).map((name) => [
      name,
      element.style.getPropertyValue(name),
      element.style.getPropertyPriority(name),
    ]);
  }

  function restoreStyles(element, styles) {
    for (const [name, value, priority] of styles) element.style.setProperty(name, value, priority);
  }

  const frame = document.createElement("iframe");
  frame.id = FRAME_ID;
  frame.src = `${chrome.runtime.getURL("src/sidebar/sidebar.html")}#${location.hostname}`;
  frame.title = chrome.i18n.getMessage("appName");
  for (const [name, value] of Object.entries({
    all: "initial",
    position: "fixed",
    top: "0",
    left: "0",
    width: WIDTH,
    height: "100%",
    border: "0",
    "z-index": "2147483647",
  })) {
    frame.style.setProperty(name, value, "important");
  }

  let root;
  let originalStyles;
  let shown = false;
  let pageReady = document.readyState === "complete";
  let readyTimer;
  let repairs = 0;
  let repairWindowStart = 0;

  /** <html> ごと作り直すサイトがあるため、対象の要素は差し替えられるようにする。 */
  function attachTo(element) {
    root = element;
    originalStyles = readStyles(root);
    root.dataset[BACKUP] = JSON.stringify({ owner, styles: originalStyles });
    observer.disconnect();
    observer.observe(document, { childList: true });
    observer.observe(root, { childList: true, attributes: true, attributeFilter: ["style"] });
  }

  function show() {
    if (stopIfOrphaned()) return;
    shown = true;
    if (pageReady && !frame.isConnected) root.append(frame);
    for (const [name, value] of Object.entries(pageStyles)) {
      root.style.setProperty(name, value, "important");
    }
    observer.takeRecords();
  }

  function hide() {
    shown = false;
    frame.remove();
    restoreStyles(root, originalStyles);
    observer.takeRecords();
  }

  /** 余白は最初から付け、列は読み込み後に足す (先に足すと、React が <html> 全体を描き直すサイトがある)。 */
  function onPageReady() {
    clearTimeout(readyTimer);
    if (pageReady) return;
    pageReady = true;
    if (shown) show();
  }

  function onDomReady() {
    readyTimer = setTimeout(onPageReady, LOAD_WAIT_MS);
  }

  /** 拡張が更新・無効化された後の古いスクリプトなら、後始末だけして true を返す。 */
  function stopIfOrphaned() {
    if (chrome.runtime?.id) return false;
    // 新しい版が余白を引き継いでいたら触らない。
    dispose(readBackup(root)?.owner === owner);
    return true;
  }

  // ページ側の描き直しで列や余白が消えたら戻す。
  const observer = new MutationObserver(() => {
    if (stopIfOrphaned() || !shown) return;
    const current = document.documentElement;
    if (!(current instanceof HTMLHtmlElement)) return;
    if (current !== root) attachTo(current);
    if (
      (frame.isConnected || !pageReady) &&
      root.style.getPropertyValue("margin-left") === WIDTH
    ) return;
    const now = Date.now();
    if (now - repairWindowStart > 1000) {
      repairWindowStart = now;
      repairs = 0;
    }
    if (++repairs > MAX_REPAIRS_PER_SECOND) return dispose();
    show();
  });

  // ページ全体の全画面表示では、列を隠す (要素だけの全画面はブラウザが列より前に出す)。
  function onFullscreenChange() {
    if (stopIfOrphaned()) return;
    if (document.fullscreenElement === root) hide();
    else if (!shown) show();
  }

  function onBeforePrint() {
    if (!stopIfOrphaned()) hide();
  }

  // 戻る操作で復元されたページは、その間に列が無効にされていることがある。
  async function onPageShow(event) {
    if (!event.persisted) return;
    try {
      const state = await chrome.runtime.sendMessage({ action: "getSidebarState" });
      if (state?.visible === false) dispose();
    } catch {
      dispose();
    }
  }

  function onMessage(message) {
    if (message?.action === "removeSidebar") dispose();
  }

  function dispose(cleanPage = true) {
    observer.disconnect();
    clearTimeout(readyTimer);
    if (cleanPage) {
      hide();
      delete root.dataset[BACKUP];
    }
    document.removeEventListener("DOMContentLoaded", onDomReady);
    window.removeEventListener("load", onPageReady);
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    window.removeEventListener("beforeprint", onBeforePrint);
    window.removeEventListener("afterprint", show);
    window.removeEventListener("pageshow", onPageShow);
    try {
      chrome.runtime.onMessage.removeListener(onMessage);
    } catch {
      // 拡張の更新後は API が使えない。
    }
    if (globalThis[INSTANCE] === instance) delete globalThis[INSTANCE];
  }

  const instance = { dispose: () => dispose() };
  globalThis[INSTANCE] = instance;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onDomReady);
  else if (!pageReady) onDomReady();
  window.addEventListener("load", onPageReady);
  document.addEventListener("fullscreenchange", onFullscreenChange);
  window.addEventListener("beforeprint", onBeforePrint);
  window.addEventListener("afterprint", show);
  window.addEventListener("pageshow", onPageShow);
  chrome.runtime.onMessage.addListener(onMessage);
  attachTo(document.documentElement);
  show();
})();
