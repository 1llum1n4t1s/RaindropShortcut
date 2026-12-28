"use strict";

Localizer.applyDocumentLang();

const sidebar = document.getElementById("sidebar");
// キーボードでは矢印キーで動けるので、上下のボタンはマウスとタッチのためだけに置く。
const scrollUp = document.getElementById("scroll-up");
const scrollDown = document.getElementById("scroll-down");
const sidebarItems = new WeakMap();
// frame.js が渡す、列を出しているページのホスト名。
const pageHost = decodeURIComponent(location.hash.slice(1));
const ItemSelector = ".sidebar-item";
const WatchedKeys = [
  StorageKeys.SIDEBAR_ENABLED,
  StorageKeys.SELECTED_COLLECTION,
  StorageKeys.BOOKMARKS_CACHE,
  StorageKeys.THEME_MODE,
];

let pending = [];
let itemsSignature = null;

function loadImage(src) {
  const image = new Image();
  image.alt = "";
  image.src = src;
  return image.decode().then(() => image);
}

/** Google の画像が小さい・無いサイトだけ、サイト本体のアイコンに替える。無ければ今の表示のままにする。 */
async function improveFavicon(button, domain, currentWidth) {
  if (currentWidth >= SharedConfig.SIDEBAR_FAVICON_MIN_SIZE) return;
  const result = await chrome.runtime
    .sendMessage({ action: Actions.GET_SITE_ICON, domain })
    .catch(() => null);
  if (result?.icon) await showIcon(button, result.icon, true);
}

/** Google ではなく、サイトから取ったアイコンか。 */
function isSiteIcon(favicon) {
  return favicon?.src.startsWith("data:") === true;
}

/** @param {boolean} ownIcon www の有無まで同じ、そのサイト自身のアイコンか */
async function showIcon(button, icon, ownIcon) {
  const image = await loadImage(icon).catch(() => null);
  if (!image) return;
  const current = button.querySelector("img");
  // サイトから取ったアイコンの取り直しなら、寸法によらず新しいほうにする。
  const currentWidth = ownIcon && isSiteIcon(current) ? 0 : current?.naturalWidth ?? 0;
  // SVG はどの大きさでも鮮明なので、寸法を比べない。
  if (icon.startsWith("data:image/svg") || image.naturalWidth >= currentWidth) button.replaceChildren(image);
}

function isSameSite(a, b) {
  const bare = (host) => host?.replace(/^www\./, "");
  return Boolean(a) && bare(a) === bare(b);
}

function isCurrentSite(domain) {
  return isSameSite(pageHost, domain);
}

function createItem(item) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "sidebar-item";
  button.tabIndex = -1;
  button.title = item.title || item.domain || "";
  button.setAttribute("aria-label", button.title);
  const favicon = document.createElement("img");
  favicon.alt = "";
  // 開いているサイトのアイコンは、列の見えない位置にあっても今のうちに覚える。
  favicon.loading = isCurrentSite(item.domain) ? "eager" : "lazy";
  favicon.addEventListener("load", () => improveFavicon(button, item.domain, favicon.naturalWidth));
  // 取得できないときは、どのサイトか分かるよう頭文字を出す。
  favicon.addEventListener("error", () => {
    favicon.replaceWith((button.title.trim()[0] ?? "?").toUpperCase());
    improveFavicon(button, item.domain, 0);
  });
  favicon.src = `https://www.google.com/s2/favicons?sz=${SharedConfig.SIDEBAR_FAVICON_SIZE}&domain=${encodeURIComponent(item.domain)}`;
  button.append(favicon);
  sidebarItems.set(button, item);
  return button;
}

/** ページを開くたびに描くため、件数が多くても見える分から少しずつ並べる。 */
function renderNextChunk() {
  sidebar.append(...pending.splice(0, SharedConfig.SIDEBAR_RENDER_CHUNK).map(createItem));
}

function updateScrollButtons() {
  const overflowing = sidebar.scrollHeight > document.body.clientHeight;
  scrollUp.hidden = !overflowing;
  scrollDown.hidden = !overflowing;
  const rest = sidebar.scrollHeight - sidebar.clientHeight - sidebar.scrollTop;
  // 拡大表示では位置が端数になるため、1px までは端とみなす。
  scrollUp.disabled = sidebar.scrollTop <= 1;
  scrollDown.disabled = rest <= 1;
}

/** 前後のつながりが分かるよう、1画面より少し短く動かす。 */
function scrollPage(direction) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  sidebar.scrollBy({ top: direction * sidebar.clientHeight * 0.8, behavior: reduced ? "auto" : "smooth" });
}

function renderMoreIfNeeded() {
  while (
    pending.length > 0 &&
    sidebar.scrollTop + sidebar.clientHeight * 2 > sidebar.scrollHeight
  ) {
    renderNextChunk();
  }
  updateScrollButtons();
}

/** 一覧は Tab の停止点を1つにし、アイコンの間は矢印キーで動く。 */
function setTabStop(button) {
  sidebar.querySelector('.sidebar-item[tabindex="0"]')?.setAttribute("tabindex", "-1");
  button?.setAttribute("tabindex", "0");
}

function renderItems(items) {
  // 5分ごとの更新で中身が同じなら、スクロール位置とフォーカスを保つため描き直さない。
  const signature = JSON.stringify(items);
  if (signature === itemsSignature) return;
  itemsSignature = signature;
  const { scrollTop } = sidebar;
  sidebar.replaceChildren();
  pending = [...items];
  renderNextChunk();
  while (pending.length > 0 && sidebar.scrollHeight < scrollTop + sidebar.clientHeight) {
    renderNextChunk();
  }
  // まだ並べていない分は、画像の読み込みだけを始める。
  const currentSite = pending.find((item) => isCurrentSite(item.domain));
  if (currentSite) createItem(currentSite);
  sidebar.scrollTop = scrollTop;
  setTabStop(sidebar.querySelector(ItemSelector));
  renderMoreIfNeeded();
}

async function refresh() {
  const stored = await chrome.storage.local.get(WatchedKeys);
  const theme = stored[StorageKeys.THEME_MODE];
  document.documentElement.classList.toggle("light", theme === ThemeMode.LIGHT);
  document.documentElement.classList.toggle("dark", theme === ThemeMode.DARK);

  const collection = stored[StorageKeys.SELECTED_COLLECTION];
  sidebar.setAttribute("aria-label", collection?.title || Localizer.t("collectionAll", undefined, "All"));
  const cache = stored[StorageKeys.BOOKMARKS_CACHE];
  // 機能がオフの間に、他サイトがこのページを埋め込んでも何も出さない。
  const enabled = stored[StorageKeys.SIDEBAR_ENABLED] === true;
  // コレクションを切り替えた直後は、前の一覧ではなく空にして取得を待つ。
  const matches = cache?.collectionId === (collection?._id || 0) && Array.isArray(cache.items);
  renderItems(enabled && matches ? cache.items : []);
}

function openItem(button, inBackground) {
  const item = sidebarItems.get(button);
  if (!item) return;
  chrome.runtime.sendMessage({ action: Actions.OPEN_FROM_SIDEBAR, url: item.link, inBackground });
}

sidebar.addEventListener("click", (event) => {
  openItem(event.target.closest(ItemSelector), event.ctrlKey || event.metaKey);
});

sidebar.addEventListener("auxclick", (event) => {
  if (event.button === 1) openItem(event.target.closest(ItemSelector), true);
});

// 中クリックの自動スクロールを始めない。
sidebar.addEventListener("mousedown", (event) => {
  if (event.button === 1) event.preventDefault();
});

scrollUp.addEventListener("click", () => scrollPage(-1));
scrollDown.addEventListener("click", () => scrollPage(1));
sidebar.addEventListener("scroll", renderMoreIfNeeded, { passive: true });
window.addEventListener("resize", renderMoreIfNeeded);

sidebar.addEventListener("focusin", (event) => {
  setTabStop(event.target.closest(ItemSelector));
});

sidebar.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const current = event.target.closest(ItemSelector);
  if (event.key === "End") while (pending.length > 0) renderNextChunk();
  const next = {
    ArrowDown: current?.nextElementSibling,
    ArrowUp: current?.previousElementSibling,
    Home: sidebar.firstElementChild,
    End: sidebar.lastElementChild,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  next?.focus();
});

// 別のタブで見つかったアイコンを反映する。
chrome.runtime.onMessage.addListener((message) => {
  if (message?.action !== Actions.SITE_ICON_FOUND) return;
  for (const button of sidebar.querySelectorAll(ItemSelector)) {
    const favicon = button.querySelector("img");
    const loading = favicon && !favicon.complete;
    const sharp = !isSiteIcon(favicon) && favicon?.naturalWidth >= SharedConfig.SIDEBAR_FAVICON_MIN_SIZE;
    const domain = sidebarItems.get(button)?.domain;
    if (!loading && !sharp && isSameSite(message.host, domain)) showIcon(button, message.icon, message.host === domain);
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && WatchedKeys.some((key) => Object.hasOwn(changes, key))) refresh();
});

// 画像の応答が遅くても、ページの読み込み表示を長引かせないよう、この枠の読み込みが済んでから並べる。
const loaded = new Promise((resolve) => {
  if (document.readyState === "complete") resolve();
  else window.addEventListener("load", resolve, { once: true });
});
Promise.all([Localizer.ready, loaded]).then(refresh);
