/** @readonly メッセージアクション定義 */
const Actions = Object.freeze({
  CHECK_AUTH: "checkAuth",
  LOGIN: "login",
  LOGOUT: "logout",
  GET_COLLECTIONS: "getCollections",
  GET_BOOKMARKS: "getBookmarks",
});

/** @readonly ストレージキー */
const StorageKeys = Object.freeze({
  ACCESS_TOKEN: "accessToken",
  REFRESH_TOKEN: "refreshToken",
  TOKEN_EXPIRY: "tokenExpiry",
  SELECTED_COLLECTION: "selectedCollection",
  THEME_MODE: "themeMode",
  LINK_OPEN_MODE: "linkOpenMode",
  BOOKMARKS_CACHE: "bookmarksCache",
});

/** @readonly popup / background 共用設定 (OAuth 系は background 内部で個別保持) */
const SharedConfig = Object.freeze({
  PER_PAGE: 50,
  FAVICON_SIZE: 16,
  SEARCH_DEBOUNCE_MS: 200,
  BOOKMARKS_FETCH_CONCURRENCY: 6,
  BOOKMARKS_REFRESH_INTERVAL_MINUTES: 5,
});

/** @readonly トークン関連の StorageKey 群 (save/clear で共通) */
const TokenStorageKeys = Object.freeze([
  StorageKeys.ACCESS_TOKEN,
  StorageKeys.REFRESH_TOKEN,
  StorageKeys.TOKEN_EXPIRY,
]);

/** @readonly アカウントが変わるときに消す、利用者ごとのデータの StorageKey 群 */
const UserDataStorageKeys = Object.freeze([
  StorageKeys.SELECTED_COLLECTION,
  StorageKeys.BOOKMARKS_CACHE,
]);

/** @readonly リンクの開き方 */
const LinkOpenMode = Object.freeze({
  CURRENT: "current",
  NEW_TAB: "newTab",
});

/** @readonly テーマモード */
const ThemeMode = Object.freeze({
  AUTO: "auto",
  LIGHT: "light",
  DARK: "dark",
});

/** @readonly 画面状態 */
const Screens = Object.freeze({
  LOGIN: "login",
  MAIN: "main",
  SETTINGS: "settings",
});
