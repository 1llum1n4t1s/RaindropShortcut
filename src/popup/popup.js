"use strict";

// <html lang> を同期で合わせる。Kagayoi のフッター (module) より先に classic script として実行する。
Localizer.applyDocumentLang();

// ========== ヘルパー ==========

/** Web フォントの取得で最初の描画を待たせないよう、HTML ではなくここから読み込む。 */
function loadWebFonts() {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+JP:wght@400;500&family=IBM+Plex+Mono:wght@400;500&display=swap";
  document.head.append(link);
}

function debounce(fn, ms) {
  let id;
  return (...args) => {
    clearTimeout(id);
    id = setTimeout(() => fn(...args), ms);
  };
}

const sendMessage = (msg) => chrome.runtime.sendMessage(msg);

/** 検索用の正規化キーを付与しておく (filter 時の toLowerCase を回避) */
function normalize(item) {
  return {
    ...item,
    _titleLower: (item.title || "").toLowerCase(),
    _domainLower: (item.domain || "").toLowerCase(),
  };
}

function isBookmarksCacheFresh(cache, now = Date.now()) {
  const age = now - cache?.savedAt;
  const ttlMs = SharedConfig.BOOKMARKS_REFRESH_INTERVAL_MINUTES * 60 * 1000;
  return Number.isFinite(age) && age >= 0 && age < ttlMs;
}

document.addEventListener("DOMContentLoaded", async () => {
  loadWebFonts();
  // 保存済みの UI 言語を読み込み、HTML の静的文言を置換して言語切替を組み立てる。
  await Localizer.ready;
  await Localizer.ensureFresh();
  Localizer.localizeDocument();
  Localizer.mountLanguageSelect(document.getElementById("uiLanguage"));
  const t = (key, fallback, substitutions) => Localizer.t(key, substitutions, fallback);
  // 画面の状態と DOM 参照は、この popup のイベント処理だけで共有する。
  const state = {
    bookmarks: [],
    loading: false,
    selectedCollection: null,
    linkOpenMode: null,
    collections: [],
    searchQuery: "",
    // 一覧を取得できなかったときの文言。解消するまで「ブックマークがありません」と区別する。
    errorText: null,
  };
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const screenLogin = $("#screen-login");
  const screenMain = $("#screen-main");
  const screenSettings = $("#screen-settings");

  const btnLogin = $("#btn-login");
  const loginError = $("#login-error");
  // バージョン表記は manifest を正本にする (ハードコードだと更新漏れでズレる)
  $("#login-foot").textContent =
    t("loginFoot", `v${chrome.runtime.getManifest().version} · OAuth 2.0 authentication`, [
      chrome.runtime.getManifest().version,
    ]);

  const collectionName = $("#collection-name");
  const btnSettings = $("#btn-settings");
  const btnCollection = $("#btn-collection");
  const collectionPopover = $("#collection-popover");
  const searchInput = $("#search-input");
  const searchKbd = $("#search-kbd");
  const btnClearSearch = $("#btn-clear-search");
  const listContainer = $(".list-container");
  const bookmarkList = $("#bookmark-list");
  const emptyMessage = $("#empty-message");
  const emptyText = $("#empty-text");
  const btnRetry = $("#btn-retry");
  const liveStatus = $("#live-status");
  const liveAlert = $("#live-alert");
  const loadingIndicator = $("#loading-indicator");

  const btnBack = $("#btn-back");
  const collectionTree = $("#collection-tree");
  const themeBtns = $$(".theme-btn");
  const linkModeBtns = $$(".link-mode-btn");
  const sidebarBtns = $$(".sidebar-btn");
  const btnLogout = $("#btn-logout");

  // ========== 読み上げ ==========

  /** 同じ文言が続いても変化として読み上げられるよう、末尾の空白を付け外しする。 */
  function announce(region, message) {
    region.textContent = region.textContent === message ? message + " " : message;
  }

  function announceResults(count) {
    announce(liveStatus, count === 0
      ? emptyText.textContent
      : t("mainResultCount", `Bookmarks: ${count}`, [String(count)]));
  }

  // ========== 画面遷移 ==========

  function closeCollectionPopover() {
    if (collectionPopover.matches(":popover-open")) collectionPopover.hidePopover();
  }

  function showScreen(name) {
    closeCollectionPopover();
    screenLogin.hidden = name !== Screens.LOGIN;
    screenMain.hidden = name !== Screens.MAIN;
    screenSettings.hidden = name !== Screens.SETTINGS;
  }

  function applyTheme(mode) {
    document.documentElement.classList.remove("light", "dark");
    if (mode === ThemeMode.LIGHT) {
      document.documentElement.classList.add("light");
    } else if (mode === ThemeMode.DARK) {
      document.documentElement.classList.add("dark");
    }
    themeBtns.forEach((btn) => {
      const selected = btn.dataset.theme === mode;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-pressed", String(selected));
    });
  }

  function applyLinkOpenMode(mode) {
    state.linkOpenMode = mode;
    linkModeBtns.forEach((btn) => {
      const selected = btn.dataset.mode === mode;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-pressed", String(selected));
    });
  }

  function applySidebarEnabled(enabled) {
    sidebarBtns.forEach((btn) => {
      const selected = (btn.dataset.sidebar === "on") === enabled;
      btn.classList.toggle("selected", selected);
      btn.setAttribute("aria-pressed", String(selected));
    });
  }

  /** 列を出す・消す処理は、設定と権限の変化を見て background が行う。 */
  async function setSidebarEnabled(enabled) {
    // 権限の確認画面で popup が閉じても有効になるよう、設定は先に保存しておく。
    // await を挟むとクリック操作とみなされず、権限を求められなくなる。
    const saved = chrome.storage.local.set({ [StorageKeys.SIDEBAR_ENABLED]: enabled });
    const granted = !enabled || await chrome.permissions
      .request({ origins: [...SidebarPermissions.origins] })
      .catch(() => false);
    await saved;
    if (!granted) await chrome.storage.local.set({ [StorageKeys.SIDEBAR_ENABLED]: false });
    // 確認画面を待つ間に選び直されていることがあるため、保存した値に合わせる。
    const stored = await chrome.storage.local.get(StorageKeys.SIDEBAR_ENABLED);
    applySidebarEnabled(stored[StorageKeys.SIDEBAR_ENABLED] === true);
  }

  // ========== ブックマーク一覧レンダリング ==========

  const bookmarkItems = new WeakMap();

  function createBookmarkItem(item) {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "bookmark-item";
    button.tabIndex = -1;
    button.title = item.title;
    const favicon = document.createElement("img");
    favicon.className = "bookmark-favicon";
    favicon.src = `https://www.google.com/s2/favicons?sz=${SharedConfig.FAVICON_SIZE}&domain=${encodeURIComponent(item.domain)}`;
    favicon.width = SharedConfig.FAVICON_SIZE;
    favicon.height = SharedConfig.FAVICON_SIZE;
    favicon.alt = "";
    favicon.loading = "lazy";

    const title = document.createElement("span");
    title.className = "bookmark-title";
    title.textContent = item.title;

    const domain = document.createElement("span");
    domain.className = "bookmark-domain";
    domain.textContent = item.domain;

    button.append(favicon, title, domain);
    bookmarkItems.set(button, item);
    li.appendChild(button);
    return li;
  }

  function openBookmark(button) {
    const item = bookmarkItems.get(button);
    if (!item) return;
    if (state.linkOpenMode === LinkOpenMode.CURRENT) {
      chrome.tabs.update({ url: item.link });
      window.close();
    } else {
      chrome.tabs.create({ url: item.link });
    }
  }

  bookmarkList.addEventListener("click", (event) => {
    openBookmark(event.target.closest(".bookmark-item"));
  });

  /** 一覧は Tab の停止点を1つにし、行の間は矢印キーで動く。 */
  function setTabStop(button) {
    bookmarkList.querySelector('.bookmark-item[tabindex="0"]')?.setAttribute("tabindex", "-1");
    button?.setAttribute("tabindex", "0");
  }

  bookmarkList.addEventListener("focusin", (event) => {
    setTabStop(event.target.closest(".bookmark-item"));
  });

  function showMessage(text, canRetry = false) {
    emptyText.textContent = text;
    btnRetry.hidden = !canRetry;
    emptyMessage.hidden = false;
  }

  /** まだ見せる一覧がなく、取得の結果を待っている。 */
  function isWaitingForList() {
    return state.loading && state.bookmarks.length === 0;
  }

  function renderBookmarks(items) {
    // 描き直しで行が消えるため、行にフォーカスがあれば同じブックマークへ戻す。
    const focusedItem = bookmarkItems.get(document.activeElement);
    bookmarkList.replaceChildren();

    if (items.length === 0 && !isWaitingForList()) {
      if (state.errorText) {
        showMessage(state.errorText, true);
      } else {
        showMessage(state.searchQuery
          ? t("mainNoMatch", "No matching bookmarks")
          : t("mainEmpty", "No bookmarks"));
      }
      if (focusedItem) searchInput.focus();
      return;
    }

    emptyMessage.hidden = true;
    const fragment = document.createDocumentFragment();
    items.forEach((item) => fragment.appendChild(createBookmarkItem(item)));
    bookmarkList.appendChild(fragment);

    const buttons = [...bookmarkList.querySelectorAll(".bookmark-item")];
    setTabStop(buttons[0]);
    if (state.searchQuery) buttons[0]?.classList.add("enter-target");
    if (focusedItem) {
      const index = items.findIndex((item) => item._id === focusedItem._id);
      (buttons[index] ?? searchInput).focus({ preventScroll: true });
    }
  }

  // ========== ローディング表示 ==========

  function showLoading() {
    loadingIndicator.hidden = false;
    if (isWaitingForList()) announce(liveStatus, t("mainLoading", "Loading"));
  }

  function hideLoading() {
    loadingIndicator.hidden = true;
  }

  function resetLoading() {
    state.loading = false;
    hideLoading();
  }

  // ========== ブックマーク読み込み ==========

  /**
   * loadGeneration: コレクション切り替え時に古い非同期ロードを無効化するキャンセラ。
   * 新しい loadBookmarks() 呼び出しで generation が進むと、古い await から復帰したロードは
   * currentGen !== loadGeneration で早期復帰し、stale な結果での DOM 汚染を防ぐ。
   */
  let loadGeneration = 0;

  async function loadBookmarks(reset = false) {
    if (reset) {
      state.bookmarks = [];
      state.searchQuery = "";
      searchInput.value = "";
      syncSearchControls();
      bookmarkList.replaceChildren();
    }

    const currentGen = ++loadGeneration;
    state.loading = true;
    state.errorText = null;
    const hadBookmarks = state.bookmarks.length > 0;
    showLoading();
    // 前回の一覧を出したままなら、「該当なし」の表示も残す。
    if (!hadBookmarks) emptyMessage.hidden = true;

    const collectionId = state.selectedCollection?._id || 0;

    // background 側で全ページ取得とキャッシュ更新を一元化する。
    const result = await sendMessage({
      action: Actions.GET_BOOKMARKS,
      collectionId,
    }).catch(() => null);

    if (currentGen !== loadGeneration) {
      return;
    }

    // 前回の一覧を出したままなら黙って続ける。見せるものがなければエラーを出す。
    if (!handleBookmarkError(result, hadBookmarks)) return;

    // ログアウトや 401 で generation が進んでいたら、state もキャッシュも書き戻さない
    if (currentGen !== loadGeneration) {
      return;
    }

    state.bookmarks = (result.items || []).map(normalize);

    resetLoading();
    applyFilter();
    if (!hadBookmarks) announceResults(bookmarkList.childElementCount);
  }

  /**
   * ブックマーク API レスポンスのエラーを扱う。続行可なら true。
   * silent=true の場合 (キャッシュ背景のリフレッシュ) はエラー UI を出さず黙って終了する。
   */
  function handleBookmarkError(res, silent = false) {
    if (res && !res.error) return true;
    if (res?.error === "unauthorized") {
      resetToLoginScreen();
      return false;
    }

    resetLoading();
    if (silent) return false;
    if (!res) showErrorMessage(t("errorCommunication", "Communication failed"));
    else if (res.error === "network") showErrorMessage(t("errorNetwork", "Could not connect to the network"));
    else showErrorMessage(t("errorLoadFailed", "Failed to load"));
    return false;
  }

  function showErrorMessage(msg) {
    state.errorText = msg;
    showMessage(msg, true);
    announce(liveAlert, msg);
  }

  /**
   * アカウント境界をまたいで持ち越してはいけないローカル状態を消す。
   * bookmarksCache はユーザー ID と紐付いていないため、残すと別アカウントで
   * ログインし直したときに前ユーザーの一覧が TTL 内で描画されてしまう。
   * selectedCollection も前ユーザーのコレクション ID なので取得先が狂う。
   */
  function clearUserScopedStorage() {
    return chrome.storage.local.remove([...UserDataStorageKeys]);
  }

  /**
   * ログイン画面へ戻す際の後始末。loadGeneration を進めることで、
   * 進行中ロードが復帰したあとに state やキャッシュを書き戻すのを無効化する。
   */
  function resetToLoginScreen() {
    loadGeneration++;
    loginSession++;
    collectionsRequest = null;
    resetLoading();
    state.bookmarks = [];
    state.collections = [];
    state.selectedCollection = null;
    state.searchQuery = "";
    state.errorText = null;
    searchInput.value = "";
    syncSearchControls();
    bookmarkList.replaceChildren();
    collectionName.textContent = t("collectionAll", "All");
    showScreen(Screens.LOGIN);
    btnLogin.focus();
    return clearUserScopedStorage();
  }

  // ========== 検索フィルタ ==========

  function applyFilter() {
    const q = state.searchQuery.toLowerCase();
    const filteredBookmarks = q
      ? state.bookmarks.filter(
        (b) => b._titleLower.includes(q) || b._domainLower.includes(q),
      )
      : state.bookmarks;
    renderBookmarks(filteredBookmarks);
  }

  /** 入力中は「/」の案内を消去ボタンに替える。 */
  function syncSearchControls() {
    const hasValue = searchInput.value !== "";
    searchKbd.hidden = hasValue;
    btnClearSearch.hidden = !hasValue;
  }

  function commitSearch() {
    const query = searchInput.value.trim();
    if (query === state.searchQuery) return;
    state.searchQuery = query;
    applyFilter();
    listContainer.scrollTop = 0;
    if (!isWaitingForList() && !state.errorText) announceResults(bookmarkList.childElementCount);
  }

  const onSearchInput = debounce(commitSearch, SharedConfig.SEARCH_DEBOUNCE_MS);

  function clearSearch() {
    searchInput.value = "";
    syncSearchControls();
    commitSearch();
    searchInput.focus();
  }

  // ========== コレクションツリー ==========

  function renderCollectionTree(container, collections) {
    container.replaceChildren();

    const allItem = createCollectionItem(
      { _id: 0, title: t("collectionAll", "All"), count: null },
      0,
    );
    container.appendChild(allItem);

    appendCollectionNodes(container, collections, 0);
  }

  /** 深さ優先で全世代を並べる (Raindrop は 3 階層以上のネストを許すため段数を固定しない) */
  function appendCollectionNodes(container, nodes, depth) {
    for (const col of nodes) {
      container.appendChild(createCollectionItem(col, depth));
      if (col.children?.length) {
        appendCollectionNodes(container, col.children, depth + 1);
      }
    }
  }

  function createCollectionItem(col, depth) {
    const div = document.createElement("button");
    div.type = "button";
    div.className = "collection-item";
    const selectedId = state.selectedCollection?._id ?? 0;
    if (col._id === selectedId) {
      div.classList.add("selected");
      div.setAttribute("aria-current", "true");
    }

    for (let i = 0; i < depth; i++) {
      const indent = document.createElement("span");
      indent.className = "indent";
      div.appendChild(indent);
    }

    const titleSpan = document.createElement("span");
    titleSpan.textContent = col.title;
    div.appendChild(titleSpan);

    if (col.count != null) {
      const countSpan = document.createElement("span");
      countSpan.className = "collection-count";
      countSpan.textContent = col.count;
      div.appendChild(countSpan);
    }

    div.addEventListener("click", async () => {
      const selected = col._id === 0 ? null : { _id: col._id, title: col.title };
      state.selectedCollection = selected;
      await chrome.storage.local.set({
        [StorageKeys.SELECTED_COLLECTION]: selected,
      });

      collectionName.textContent = selected?.title || t("collectionAll", "All");

      showScreen(Screens.MAIN);
      searchInput.focus();
      loadBookmarks(true);
    });

    return div;
  }

  let collectionsRequest = null;
  let loginSession = 0;

  /** 取得中に開き直しても、要求は1本にまとめる。 */
  function requestCollections() {
    if (collectionsRequest) return collectionsRequest;
    const request = sendMessage({ action: Actions.GET_COLLECTIONS })
      .catch(() => null)
      .finally(() => {
        if (collectionsRequest === request) collectionsRequest = null;
      });
    collectionsRequest = request;
    return request;
  }

  /** 設定画面と見出しの切替の両方で使う。取得済みならすぐ描き、なければ取得する。 */
  async function showCollections(container) {
    if (state.collections.length > 0) {
      renderCollectionTree(container, state.collections);
      return;
    }

    container.replaceChildren();
    const loader = document.createElement("div");
    loader.className = "loading";
    const dot = document.createElement("span");
    dot.className = "pulse-dot";
    const label = document.createElement("span");
    label.textContent = t("mainLoading", "Loading");
    loader.append(dot, label);
    container.appendChild(loader);
    announce(liveStatus, label.textContent);

    const session = loginSession;
    const res = await requestCollections();
    // ログイン画面へ戻った後に届いた応答で、次のセッションを書き換えない。
    if (session !== loginSession) return;
    if (res?.collections) {
      state.collections = res.collections;
      renderCollectionTree(container, res.collections);
    } else if (res?.error === "unauthorized") {
      await resetToLoginScreen();
    } else {
      showCollectionsError(container);
    }
  }

  function showCollectionsError(container) {
    const err = document.createElement("div");
    err.className = "empty-message";
    const text = document.createElement("p");
    text.textContent = t("errorCollectionsLoadFailed", "Failed to load collections");
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn-secondary";
    retry.textContent = t("retryButton", "Try again");
    retry.addEventListener("click", async () => {
      await showCollections(container);
      // 待つ間に別の場所へ移っていたら、フォーカスを奪わない。
      if (document.activeElement !== document.body) return;
      container.querySelector(".collection-item.selected, .btn-secondary")?.focus();
    });
    err.append(text, retry);
    container.replaceChildren(err);
    // 閉じた後に届いた失敗は読み上げない。
    if (container.checkVisibility()) announce(liveAlert, text.textContent);
  }

  // 前回の選択状態が一瞬見えないよう、表示の直前に描く。
  let collectionsShown = null;
  collectionPopover.addEventListener("beforetoggle", (event) => {
    if (event.newState === "open") collectionsShown = showCollections(collectionPopover);
  });

  collectionPopover.addEventListener("toggle", async (event) => {
    if (event.newState !== "open") return;
    await collectionsShown;
    // 取得を待つ間に閉じたり別の場所へ移ったりしていたら、フォーカスを奪わない。
    const active = document.activeElement;
    if (!collectionPopover.matches(":popover-open")) return;
    if (active !== btnCollection && active !== document.body) return;
    (collectionPopover.querySelector(".selected") ?? collectionPopover.querySelector("button"))?.focus();
  });

  // ========== キーボード操作 ==========

  /** 矢印・Home・End で container 内のボタンを移動する。動かしたら true。 */
  function moveFocus(container, selector, event) {
    const buttons = [...container.querySelectorAll(selector)];
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return false;
    const next = {
      ArrowDown: Math.min(index + 1, buttons.length - 1),
      ArrowUp: index - 1,
      Home: 0,
      End: buttons.length - 1,
    }[event.key];
    if (next === undefined) return false;
    if (next >= 0) buttons[next].focus();
    else if (container === bookmarkList) searchInput.focus();
    return true;
  }

  function onSearchKey(event) {
    if (event.key === "Escape" && searchInput.value) {
      clearSearch();
      return true;
    }
    if (event.key === "ArrowDown") {
      commitSearch();
      bookmarkList.querySelector(".bookmark-item")?.focus();
      return true;
    }
    if (event.key === "Enter") {
      commitSearch();
      if (state.searchQuery) openBookmark(bookmarkList.querySelector(".bookmark-item"));
      return true;
    }
    return false;
  }

  function onMainKey(event) {
    if (event.target === searchInput) return onSearchKey(event);
    if (event.key === "/") {
      closeCollectionPopover();
      searchInput.focus();
      searchInput.select();
      return true;
    }
    if (collectionPopover.matches(":popover-open")) {
      if (event.key === "Escape") {
        closeCollectionPopover();
        btnCollection.focus();
        return true;
      }
      return moveFocus(collectionPopover, ".collection-item", event);
    }
    return moveFocus(bookmarkList, ".bookmark-item", event);
  }

  document.addEventListener("keydown", (event) => {
    // 日本語変換の確定や、ブラウザ側のショートカットには反応しない。
    if (event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (screenMain.hidden) return;
    if (onMainKey(event)) event.preventDefault();
  });

  // ========== イベントハンドラ ==========

  btnLogin.addEventListener("click", async () => {
    btnLogin.disabled = true;
    loginError.hidden = true;

    try {
      const res = await sendMessage({ action: Actions.LOGIN });
      if (res?.ok) {
        // 別アカウントでログインし直した場合に前ユーザーの一覧・選択コレクションを持ち越さない
        await clearUserScopedStorage();
        state.selectedCollection = null;
        collectionName.textContent = t("collectionAll", "All");
        showScreen(Screens.MAIN);
        searchInput.focus();
        loadBookmarks(true);
      } else {
        loginError.textContent = res?.error || t("errorLoginFailed", "Login failed");
        loginError.hidden = false;
        announce(liveAlert, loginError.textContent);
      }
    } finally {
      btnLogin.disabled = false;
      // 無効にした間に外れたフォーカスを戻す。
      if (!screenLogin.hidden) btnLogin.focus();
    }
  });

  btnSettings.addEventListener("click", async () => {
    showScreen(Screens.SETTINGS);
    btnBack.focus();
    await showCollections(collectionTree);
  });

  btnRetry.addEventListener("click", () => {
    // 読み込み中はボタンが消えるため、先にフォーカスを移す。検索語は残す。
    searchInput.focus();
    loadBookmarks(false);
  });

  btnClearSearch.addEventListener("click", clearSearch);

  btnBack.addEventListener("click", () => {
    showScreen(Screens.MAIN);
    btnSettings.focus();
  });

  themeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.theme;
      applyTheme(mode);
      chrome.storage.local.set({ [StorageKeys.THEME_MODE]: mode });
    });
  });

  linkModeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.mode;
      applyLinkOpenMode(mode);
      chrome.storage.local.set({ [StorageKeys.LINK_OPEN_MODE]: mode });
    });
  });

  sidebarBtns.forEach((btn) => {
    btn.addEventListener("click", () => setSidebarEnabled(btn.dataset.sidebar === "on"));
  });

  searchInput.addEventListener("input", () => {
    syncSearchControls();
    onSearchInput();
  });

  btnLogout.addEventListener("click", async () => {
    await sendMessage({ action: Actions.LOGOUT });
    await resetToLoginScreen();
  });

  // ========== 初期化 ==========

  // ストレージと認証チェックを並列化して起動時間を短縮
  const [stored, authRes] = await Promise.all([
    chrome.storage.local.get([
      StorageKeys.THEME_MODE,
      StorageKeys.SELECTED_COLLECTION,
      StorageKeys.LINK_OPEN_MODE,
      StorageKeys.BOOKMARKS_CACHE,
      StorageKeys.SIDEBAR_ENABLED,
    ]),
    sendMessage({ action: Actions.CHECK_AUTH }).catch(() => null),
  ]);

  applyTheme(stored[StorageKeys.THEME_MODE] || ThemeMode.AUTO);
  applyLinkOpenMode(stored[StorageKeys.LINK_OPEN_MODE] || LinkOpenMode.NEW_TAB);

  if (stored[StorageKeys.SIDEBAR_ENABLED] === true) {
    // ブラウザ側で権限を外されていたら、オフとして見せる。
    chrome.permissions.contains({ origins: [...SidebarPermissions.origins] })
      .then(applySidebarEnabled, () => {});
  }

  state.selectedCollection = stored[StorageKeys.SELECTED_COLLECTION] || null;
  collectionName.textContent = state.selectedCollection?.title || t("collectionAll", "All");

  if (authRes?.authenticated) {
    showScreen(Screens.MAIN);
    searchInput.focus();

    // 選択中コレクションのキャッシュがあれば即座に表示する。
    // TTL 超過時も表示を維持しつつ、裏で最新データを取得する。
    const cache = stored[StorageKeys.BOOKMARKS_CACHE];
    const selectedCollectionId = state.selectedCollection?._id || 0;
    const cacheMatchesSelection =
      cache &&
      cache.collectionId === selectedCollectionId &&
      Array.isArray(cache.items);

    if (cacheMatchesSelection) {
      state.bookmarks = cache.items.map(normalize);
      renderBookmarks(state.bookmarks);
      if (!isBookmarksCacheFresh(cache)) {
        loadBookmarks(false);
      }
    } else {
      loadBookmarks(true);
    }
  } else {
    showScreen(Screens.LOGIN);
  }
});
