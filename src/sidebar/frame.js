// Web ページの左端に、ブックマークのアイコン列 (sidebar.html) を置く content script。
// 一覧の中身はページから読めないよう iframe 側だけで扱い、ここではページの本文を読まず、要素の配置だけを見る。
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
  // 列と重なる要素を探す縦の間隔と、ページの変化を受けて探し直す最短の間隔。
  const SCAN_STEP_PX = 24;
  const SCAN_INTERVAL_MS = 250;
  const LAYOUT_CHANGES = {
    subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open"],
  };
  const pageStyles = { "margin-left": WIDTH, "max-width": `calc(100% - ${WIDTH})` };

  // PDF や画像・XML の表示画面は対象にしない。
  if (!(document.documentElement instanceof HTMLHtmlElement) || !/html/.test(document.contentType)) return;

  // 二重に注入されたときや拡張の更新後は、前のものを片付けて作り直す。
  globalThis[INSTANCE]?.dispose();
  // 更新前のスクリプトには触れないため、ページ本来の余白は <html> に残した控えから引き継ぐ。
  document.getElementById(FRAME_ID)?.remove();
  const backup = readBackup(document.documentElement);
  if (backup) restoreStyles(document.documentElement, backup.styles);
  for (const animation of document.getAnimations()) if (animation.id === FRAME_ID) animation.cancel();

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

  // <html> の余白は、画面を基準に置かれた要素 (YouTube の全体やメニューなど) には効かないので、個別にずらす。
  // style 属性を書き換えるとページ側の処理と衝突するため、アニメーションの重ね合わせで動かす (取り消せば元へ戻る)。
  /** @type {Map<HTMLElement, { animations: Animation[], shrunk: boolean }>} */
  const shiftedElements = new Map();
  let fittedWidth = 0;
  let scanTimer;
  let scanCost = 0;

  /** 画面を基準に置かれた要素か。position: absolute は、基準になる祖先が無いものだけ。 */
  function isPlacedOnViewport(element, style) {
    if (style.position === "fixed") return true;
    return style.position === "absolute" &&
      element.offsetParent === document.body &&
      getComputedStyle(document.body).position === "static";
  }

  /** その位置にある要素。Web Components の中 (open な shadow root) も含む。 */
  function elementsAt(tree, x, y) {
    // document の監視は shadow root の中へ届かない。
    layoutObserver.observe(tree, LAYOUT_CHANGES);
    return tree.elementsFromPoint(x, y)
      .filter((element) => element.getRootNode() === tree)
      .flatMap((element) => element.shadowRoot ? [element, ...elementsAt(element.shadowRoot, x, y)] : [element]);
  }

  /** 画面の幅。互換モードの <html> は、余白を引いた自分の幅を返す。 */
  function getScreenWidth() {
    return document.compatMode === "BackCompat" ? document.body.clientWidth : root.clientWidth;
  }

  function leftEdge(style) {
    return parseFloat(style.left) + parseFloat(style.marginLeft);
  }

  /** 開閉などでページが値を変えても追従するよう、余白は今の値に足す。 */
  function override(element, keyframe, composite) {
    const animation = element.animate(keyframe, { duration: 0, fill: "forwards", composite });
    animation.id = FRAME_ID;
    return animation;
  }

  /** 列の幅だけ右へずらす。画面に収まっていた要素が右へはみ出すときは、その分だけ縮める。 */
  function fit(element, style) {
    const width = parseInt(WIDTH, 10);
    const box = element.getBoundingClientRect();
    const screenWidth = getScreenWidth();
    const covered = leftEdge(style) < width && box.left < width;
    // transform で中央に寄せた全幅の要素。
    const centered = !covered && box.left < width && box.right > screenWidth - width;
    // 余白の分だけ動いて、右へはみ出した全幅の要素。
    const pushedOut = box.left >= width && box.left < width * 2 && box.right > screenWidth + 1;
    if (!covered && !centered && !pushedOut) return;
    const left = covered ? box.left + width : Math.max(box.left, width);
    const fitted = pushedOut ? element.offsetWidth <= screenWidth + 1 : box.right <= screenWidth + 1;
    const shrunk = fitted && left + element.offsetWidth > screenWidth + 1;
    const animations = [];
    if (shrunk) {
      const inner = style.boxSizing === "border-box"
        ? 0
        : ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((sum, name) => sum + parseFloat(style[name]), 0);
      animations.push(override(element, { maxWidth: `${Math.max(0, screenWidth - left - inner)}px` }, "replace"));
    }
    const distance = covered ? width : width - element.getBoundingClientRect().left;
    // left を変えると、left の変更で開閉するメニューが閉じなくなるため、余白で動かす。
    if (distance > 0) animations.push(override(element, { marginLeft: `${distance}px` }, "add"));
    const isMoved = () => element.getBoundingClientRect().left >= Math.min(left, width) - 1;
    // 右端を基準に置かれた要素。
    if (!isMoved()) animations.push(override(element, { marginRight: `${-distance}px` }, "add"));
    // 余白が !important なら動かせないので、幅だけが縮まないよう戻す。
    if (isMoved()) shiftedElements.set(element, { animations, shrunk });
    else for (const animation of animations) animation.cancel();
  }

  function unshift(element) {
    for (const animation of shiftedElements.get(element).animations) animation.cancel();
    shiftedElements.delete(element);
  }

  /** 列の下に入り込んだ要素をずらし、ずらす必要のなくなった要素を戻す。 */
  function scanOverlaps() {
    scanTimer = undefined;
    if (stopIfOrphaned() || !shown || !pageReady || !document.body || document.fullscreenElement) return;
    const startedAt = performance.now();
    const width = parseInt(WIDTH, 10);
    const screenWidth = getScreenWidth();
    const resized = fittedWidth !== screenWidth;
    fittedWidth = screenWidth;
    for (const [element, { animations, shrunk }] of shiftedElements) {
      const box = element.getBoundingClientRect();
      // 広がってはみ出したものは、下で縮め直す。
      const grown = !shrunk && box.right > fittedWidth + 1 && element.offsetWidth <= fittedWidth + 1;
      if (
        // ページがアニメーションをまとめて取り消すことがある。
        animations.some(({ playState }) => playState === "idle") ||
        resized || grown || !element.isConnected || box.left >= width * 2 ||
        !isPlacedOnViewport(element, getComputedStyle(element))
      ) unshift(element);
    }
    if (window.scrollX === 0) {
      const checked = new Set([frame, root]);
      // 列の下と、そのすぐ右 (余白の分だけ動いて、右へはみ出した全幅の要素) を調べる。
      for (const x of [width / 2, width * 1.5]) {
        for (let y = 1; y < window.innerHeight; y += SCAN_STEP_PX) {
          for (const hit of elementsAt(document, x, y)) {
            const path = [];
            for (let element = hit; element && !checked.has(element); element = element.parentElement ?? element.getRootNode().host) {
              checked.add(element);
              path.push(element);
            }
            // 外側をずらせば、その中の要素も一緒に動く。
            for (const element of path.reverse()) {
              if (!(element instanceof HTMLElement) || shiftedElements.has(element)) continue;
              const style = getComputedStyle(element);
              if (isPlacedOnViewport(element, style)) fit(element, style);
            }
          }
        }
      }
    }
    layoutObserver.takeRecords();
    observer.takeRecords();
    scanCost = performance.now() - startedAt;
  }

  function scheduleScan() {
    startScanTimer(SCAN_INTERVAL_MS);
  }

  /** 配置の計算が重いページでは、ページの動きを妨げないよう間隔を空ける。 */
  function startScanTimer(delay) {
    if (shown && pageReady && !document.fullscreenElement) scanTimer ??= setTimeout(scanOverlaps, Math.max(delay, scanCost * 20));
  }

  function stopScanning() {
    clearTimeout(scanTimer);
    scanTimer = undefined;
    for (const element of [...shiftedElements.keys()]) unshift(element);
    layoutObserver.disconnect();
  }

  const layoutObserver = new MutationObserver(scheduleScan);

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
    if (!pageReady) return;
    layoutObserver.observe(document, LAYOUT_CHANGES);
    startScanTimer(0);
  }

  function hide() {
    shown = false;
    stopScanning();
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
    else if (document.fullscreenElement) stopScanning();
    else show();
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
    stopScanning();
    window.removeEventListener("scroll", scheduleScan);
    window.removeEventListener("resize", scheduleScan);
    document.removeEventListener("transitionend", scheduleScan);
    document.removeEventListener("animationend", scheduleScan);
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
  window.addEventListener("scroll", scheduleScan, { passive: true });
  window.addEventListener("resize", scheduleScan);
  document.addEventListener("transitionend", scheduleScan);
  document.addEventListener("animationend", scheduleScan);
  document.addEventListener("fullscreenchange", onFullscreenChange);
  window.addEventListener("beforeprint", onBeforePrint);
  window.addEventListener("afterprint", show);
  window.addEventListener("pageshow", onPageShow);
  chrome.runtime.onMessage.addListener(onMessage);
  attachTo(document.documentElement);
  show();
})();
