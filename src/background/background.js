// Chrome (Service Worker) では importScripts でロード、Firefox (event page) では
// manifest.json の background.scripts に列挙して先にロード済みなので skip する。
if (typeof importScripts === "function") {
  importScripts("/src/shared/ui-localizer.js");
  importScripts("/src/lib/actions.js");
}

// ========== OAuth / API 設定 (background 専用) ==========
// クライアント認証情報は popup 側が参照しないよう background.js 内に分離。
// クライアントに置いている限り secret は配布 ZIP 経由で流出するため、ローテーション運用前提。
const OAuthConfig = Object.freeze({
  BASE_URL: "https://api.raindrop.io",
  AUTH_URL: "https://raindrop.io/oauth/authorize",
  TOKEN_URL: "https://raindrop.io/oauth/access_token",
  REFRESH_THRESHOLD_MS: 5 * 60 * 1000,
  FETCH_TIMEOUT_MS: 15_000,
  // Raindrop.io の上限は 1 分あたり 120 リクエスト。
  RATE_LIMIT_WINDOW_MS: 60_000,
  RATE_LIMIT_MAX_WAITS: 2,
});

// Chrome と Firefox では chrome.identity.getRedirectURL() の戻り値ドメインが異なり
// (Chrome: <id>.chromiumapp.org / Firefox: <sha1>.extensions.allizom.org)、Raindrop.io が
// 1 アプリ 1 redirect URI 仕様のため、それぞれ別の OAuth アプリを登録して使い分ける。
const OAuthClients = Object.freeze({
  chrome: {
    CLIENT_ID: "6a0c8f9f9a8b8816ae48158a",
    CLIENT_SECRET: "69a49702-ec6e-4f0e-8b76-0759968fc7d9",
  },
  firefox: {
    CLIENT_ID: "6a0c8e2ad7332457d8cfa30d",
    CLIENT_SECRET: "150f6fb4-10da-4100-a8b6-58ad4def3ec3",
  },
});

function getOAuthClient() {
  const redirectUri = chrome.identity.getRedirectURL();
  return redirectUri.endsWith(".chromiumapp.org/")
    ? OAuthClients.chrome
    : OAuthClients.firefox;
}

const collator = new Intl.Collator("ja");

// ========== トークン管理 ==========

async function getTokens() {
  return chrome.storage.local.get([...TokenStorageKeys]);
}

/**
 * 進行中の refresh を coalescing し、並行呼び出し時にトークンが二重発行されないようにする。
 * Raindrop の refresh token ローテーションで旧トークンが無効化されるのを防ぐ。
 */
let refreshPromise;
let sessionGeneration = 0;
/** @type {Promise<unknown>} */
let storageMutationPromise = Promise.resolve();

function invalidateSessionWork() {
  sessionGeneration += 1;
  refreshPromise = null;
  cacheRefreshPromises.clear();
  return sessionGeneration;
}

/**
 * @template T
 * @param {() => Promise<T>} mutation
 * @returns {Promise<T>}
 */
function queueStorageMutation(mutation) {
  const queued = storageMutationPromise.then(mutation, mutation);
  storageMutationPromise = queued.catch(() => {});
  return queued;
}

/**
 * @param {string} refreshToken
 * @param {number} generation
 * @returns {Promise<{ token: string | null, networkError?: boolean }>}
 */
function refreshTokenOnce(refreshToken, generation) {
  if (generation !== sessionGeneration) {
    return Promise.resolve({ token: null, networkError: false });
  }

  if (refreshPromise) return refreshPromise;

  const pending = refreshAccessToken(refreshToken, generation).finally(() => {
    if (refreshPromise === pending) refreshPromise = undefined;
  });
  refreshPromise = pending;
  return pending;
}

/**
 * @param {number} [expectedGeneration]
 * @returns {Promise<{ token: string | null, networkError?: boolean, generation?: number }>}
 */
async function getValidToken(expectedGeneration = sessionGeneration) {
  if (expectedGeneration !== sessionGeneration) {
    return { token: null, networkError: false, generation: expectedGeneration };
  }

  const data = await getTokens();
  if (expectedGeneration !== sessionGeneration) {
    return { token: null, networkError: false, generation: expectedGeneration };
  }

  const token = data[StorageKeys.ACCESS_TOKEN];
  const refreshToken = data[StorageKeys.REFRESH_TOKEN];
  const expiry = data[StorageKeys.TOKEN_EXPIRY] || 0;

  if (!token || !refreshToken) {
    return { token: null, networkError: false, generation: expectedGeneration };
  }

  if (Date.now() > expiry - OAuthConfig.REFRESH_THRESHOLD_MS) {
    const refreshed = await refreshTokenOnce(refreshToken, expectedGeneration);
    if (expectedGeneration !== sessionGeneration) {
      return { token: null, networkError: false, generation: expectedGeneration };
    }

    // 期限前の先行 refresh が一時的な通信障害で失敗した場合は、まだ有効な
    // access token を使う。失効後や OAuth 4xx ではフォールバックしない。
    if (!refreshed.token && refreshed.networkError && Date.now() < expiry) {
      return { token, generation: expectedGeneration };
    }

    return {
      token: refreshed.token,
      networkError: refreshed.networkError || false,
      generation: expectedGeneration,
    };
  }

  return { token, generation: expectedGeneration };
}

/**
 * refresh 失敗を network 障害 vs トークン失効で分けて返す。
 * 地下鉄で一時的に圏外→強制ログイン画面という誤作動を防ぐ。
 * @param {string} refreshToken
 * @param {number} generation
 * @returns {Promise<{ token: string | null, networkError?: boolean }>}
 */
async function refreshAccessToken(refreshToken, generation) {
  try {
    const { CLIENT_ID, CLIENT_SECRET } = getOAuthClient();
    const res = await fetchWithTimeout(OAuthConfig.TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      }),
    });

    if (generation !== sessionGeneration) {
      return { token: null, networkError: false };
    }

    if (!res.ok) {
      // 4xx はトークン失効とみなしてクリア (OAuth 2.0 の invalid_grant は RFC 6749 §5.2 で
      // HTTP 400 なので、401/403 だけに絞ると本当の失効でトークンが残り続けてしまう)。
      // ただし 429 (レート制限) / 408 (タイムアウト) は一時障害なのでトークンを残し、
      // 再試行可能なネットワーク系エラーとして返す (強制ログイン画面を防ぐ)。
      const retryable = res.status === 429 || res.status === 408;
      if (res.status >= 400 && res.status < 500 && !retryable) {
        await clearTokens(generation);
      }
      return { token: null, networkError: res.status >= 500 || retryable };
    }

    const json = await res.json();
    const saved = await saveTokens(json, { generation });
    return { token: saved ? json.access_token : null };
  } catch {
    // ネットワーク断→トークンは消さず次回リトライに費やす
    return { token: null, networkError: true };
  }
}

/** @returns {Promise<boolean>} */
async function saveTokens(
  { access_token, refresh_token, expires_in },
  { generation = sessionGeneration, clearUserData = false } = {},
) {
  await queueStorageMutation(async () => {
    if (generation !== sessionGeneration) return;

    if (clearUserData) {
      await chrome.storage.local.remove([...UserDataStorageKeys]);
      if (generation !== sessionGeneration) return;
    }

    await chrome.storage.local.set({
      [StorageKeys.ACCESS_TOKEN]: access_token,
      [StorageKeys.REFRESH_TOKEN]: refresh_token,
      [StorageKeys.TOKEN_EXPIRY]: Date.now() + expires_in * 1000,
    });
  });
  return generation === sessionGeneration;
}

/** @returns {Promise<boolean>} */
async function establishSession(tokens) {
  const generation = invalidateSessionWork();
  return saveTokens(tokens, { generation, clearUserData: true });
}

async function clearTokens(expectedGeneration = sessionGeneration) {
  if (expectedGeneration !== sessionGeneration) return false;
  invalidateSessionWork();

  // 認証が失効した利用者のブックマークを端末上に残さない。
  await queueStorageMutation(() =>
    chrome.storage.local.remove([
      ...TokenStorageKeys,
      ...UserDataStorageKeys,
    ]),
  );
  return true;
}

// ========== fetch ヘルパー (タイムアウト付き) ==========

function fetchWithTimeout(url, opts = {}) {
  const signal = AbortSignal.timeout(OAuthConfig.FETCH_TIMEOUT_MS);
  return fetch(url, { ...opts, signal });
}

// ========== OAuth フロー ==========

function randomState() {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** UI に出るエラー文言を、利用者が選んだ言語で引く。fallback は英語。 */
function bgText(key, fallback, substitutions) {
  return Localizer.t(key, substitutions, fallback);
}

async function handleLogin() {
  // 保存済みの UI 言語の読み込み完了を待ってから文言を引く。
  await Localizer.ready;
  const redirectUri = chrome.identity.getRedirectURL();
  const { CLIENT_ID, CLIENT_SECRET } = getOAuthClient();
  const state = randomState();
  const authUrl =
    `${OAuthConfig.AUTH_URL}?client_id=${CLIENT_ID}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&response_type=code` +
    `&state=${state}`;

  // 認証ウィンドウを閉じた場合等の英語例外は選択中の UI 言語の文言へ正規化
  let responseUrl;
  try {
    responseUrl = await chrome.identity.launchWebAuthFlow({
      url: authUrl,
      interactive: true,
    });
  } catch {
    throw new Error(bgText("authWindowClosed", "The authentication window was closed, or authentication failed"));
  }

  if (!responseUrl) {
    throw new Error(bgText("authCancelled", "Authentication was cancelled"));
  }

  const url = new URL(responseUrl);
  const err = url.searchParams.get("error");
  if (err) {
    throw new Error(bgText("authError", `Authentication error: ${err}`, [err]));
  }
  if (url.searchParams.get("state") !== state) {
    throw new Error(bgText("authStateMismatch", "The state of the authentication response does not match"));
  }

  const code = url.searchParams.get("code");
  if (!code) {
    throw new Error(bgText("authCodeMissing", "Could not get the authorization code"));
  }

  // refreshAccessToken と同様、ネットワーク断・タイムアウトの英語例外は選択中の UI 言語の文言へ正規化
  let json;
  try {
    const res = await fetchWithTimeout(OAuthConfig.TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: redirectUri,
      }),
    });
    if (!res.ok) {
      throw new Error(bgText("tokenExchangeFailed", "Token exchange failed"));
    }
    json = await res.json();
  } catch (e) {
    if (e instanceof TypeError || e.name === "TimeoutError" || e.name === "AbortError") {
      throw new Error(bgText("errorNetwork", "Could not connect to the network"));
    }
    throw e;
  }
  if (!(await establishSession(json))) {
    throw new Error(bgText("authSessionChanged", "Your authentication state was updated. Please log in again."));
  }
}

// ========== API レイヤー ==========

/**
 * レート制限が解けるまでの時間。X-RateLimit-Reset は epoch 秒で、無ければ窓の長さだけ待つ。
 * @param {string | null} resetHeader
 */
function rateLimitDelay(resetHeader, now = Date.now()) {
  const delay = Number(resetHeader) * 1000 - now;
  return resetHeader && Number.isFinite(delay)
    ? Math.min(Math.max(delay, 1_000), OAuthConfig.RATE_LIMIT_WINDOW_MS)
    : OAuthConfig.RATE_LIMIT_WINDOW_MS;
}

/** 待つ間に background が 30 秒の無活動で止められないよう、拡張 API を挟みながら待つ。 */
async function waitKeepingAlive(ms) {
  for (let rest = ms; rest > 0; rest -= 20_000) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(rest, 20_000)));
    await chrome.runtime.getPlatformInfo();
  }
}

/**
 * レート制限に当たったら、解けるのを待って取り直す apiFetch。
 * 端末の時計が進んでいると解除時刻より早く取り直すので、2回目は時計に頼らず窓の長さだけ待つ。
 * @param {() => Promise<boolean>} [isStillNeeded] 待った後も結果が要るか
 */
async function apiFetchWithinLimit(path, expectedGeneration, isStillNeeded) {
  let result = await apiFetch(path, expectedGeneration);
  for (let i = 0; result.retryAfterMs && i < OAuthConfig.RATE_LIMIT_MAX_WAITS; i++) {
    await waitKeepingAlive(i === 0 ? result.retryAfterMs : OAuthConfig.RATE_LIMIT_WINDOW_MS);
    // セッションが終わっていれば、次の apiFetch が unauthorized を返す。
    if (isStillNeeded && !(await isStillNeeded()) && expectedGeneration === sessionGeneration) {
      return { error: "superseded" };
    }
    result = await apiFetch(path, expectedGeneration);
  }
  return result;
}

/**
 * 認証付きの GET。
 * @param {string} path
 * @param {number} [expectedGeneration]
 */
async function apiFetch(path, expectedGeneration = sessionGeneration) {
  const auth = await getValidToken(expectedGeneration);
  const { token, networkError } = auth;
  if (!token) {
    return { error: networkError ? "network" : "unauthorized" };
  }

  const fetchAuthorized = (accessToken) =>
    fetchWithTimeout(`${OAuthConfig.BASE_URL}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

  let res;
  try {
    res = await fetchAuthorized(token);
  } catch {
    return { error: "network" };
  }

  if (res.status === 401) {
    if (auth.generation === sessionGeneration) {
      const data = await getTokens();
      if (auth.generation !== sessionGeneration) {
        return { error: "unauthorized" };
      }

      const refreshToken = data[StorageKeys.REFRESH_TOKEN];
      if (refreshToken) {
        const refreshed = await refreshTokenOnce(refreshToken, auth.generation);
        if (!refreshed.token) {
          return { error: refreshed.networkError ? "network" : "unauthorized" };
        }

        try {
          res = await fetchAuthorized(refreshed.token);
        } catch {
          return { error: "network" };
        }
      }
    }

    if (res.status === 401) {
      await clearTokens(auth.generation);
      return { error: "unauthorized" };
    }
  }

  if (auth.generation !== sessionGeneration) {
    return { error: "unauthorized" };
  }

  if (!res.ok) {
    const error = `API error: ${res.status}`;
    return res.status === 429
      ? { error, retryAfterMs: rateLimitDelay(res.headers.get("X-RateLimit-Reset")) }
      : { error };
  }

  let json;
  try {
    json = await res.json();
  } catch (error) {
    // 本文の受信中の切断・タイムアウトも通信の失敗とする。壊れた JSON は呼び出し元へ伝える。
    if (error.name === "SyntaxError") throw error;
    return { error: "network" };
  }
  if (auth.generation !== sessionGeneration) {
    return { error: "unauthorized" };
  }
  return json;
}

async function fetchCollections() {
  const generation = sessionGeneration;
  const [rootRes, childRes] = await Promise.all([
    apiFetchWithinLimit("/rest/v1/collections", generation),
    apiFetchWithinLimit("/rest/v1/collections/childrens", generation),
  ]);

  if (rootRes.error || childRes.error) {
    return { error: rootRes.error || childRes.error };
  }

  const roots = rootRes.items || [];
  const children = childRes.items || [];

  // 親 ID ごとに子をバケット化して O(R+C) で突合。
  // /collections/childrens は孫以降も含む全世代を返すため、childMap も全世代を保持する。
  const nodeMap = new Map();
  const childMap = new Map();
  for (const c of children) {
    const pid = c.parent?.$id;
    if (pid == null) continue;
    const node = { _id: c._id, title: c.title, count: c.count, children: [] };
    nodeMap.set(c._id, node);
    if (!childMap.has(pid)) childMap.set(pid, []);
    childMap.get(pid).push(node);
  }

  const sortByTitle = (list) =>
    list.sort((a, b) => collator.compare(a.title, b.title));

  // 各ノードへ自分の子を接続する。childMap は全世代を持つので 1 パスで多段の木が完成し、
  // 3 階層以上のコレクションもルート配下から到達できる (再帰は不要)。
  for (const node of nodeMap.values()) {
    node.children = sortByTitle(childMap.get(node._id) || []);
  }

  const tree = sortByTitle(
    roots.map((col) => ({
      _id: col._id,
      title: col.title,
      count: col.count,
      children: sortByTitle(childMap.get(col._id) || []),
    })),
  );

  return { collections: tree };
}

/** ページ指定のブックマーク取得。 */
async function fetchBookmarks(
  collectionId,
  page = 0,
  expectedGeneration = sessionGeneration,
) {
  const id = collectionId || 0;
  const res = await apiFetchWithinLimit(
    `/rest/v1/raindrops/${id}?perpage=${SharedConfig.PER_PAGE}&page=${page}&sort=-created`,
    expectedGeneration,
    () => isSelectedCollection(id),
  );

  if (res.error) return res;

  return {
    items: (res.items || []).map((item) => ({
      _id: item._id,
      title: item.title,
      link: item.link,
      domain: item.domain,
    })),
    count: typeof res.count === "number" ? res.count : null,
  };
}

/**
 * 指定コレクションの全ページを取得する。
 * Raindrop.io への同時リクエスト数を抑えるため、並列度 6 で処理する。
 */
async function fetchAllBookmarks(
  collectionId,
  expectedGeneration = sessionGeneration,
) {
  const first = await fetchBookmarks(collectionId, 0, expectedGeneration);
  if (first.error) return first;

  // 取得中に追加があるとページの境目がずれ、同じブックマークが隣のページにも現れる。
  const byId = new Map(first.items.map((item) => [item._id, item]));
  // 追加で末尾が次のページへ押し出されることもあるので、ページ数は後の応答の件数でも広げる。
  let totalPages = 1;
  const widenTo = (count) => {
    totalPages = Math.max(totalPages, Math.ceil((count ?? 0) / SharedConfig.PER_PAGE));
  };
  widenTo(first.count);

  let start = 1;
  while (start < totalPages) {
    // 別のコレクションへ切り替わったら、残りを取り続けて通信回数の上限を使い切らない。
    if (!(await isSelectedCollection(collectionId)) && expectedGeneration === sessionGeneration) {
      return { error: "superseded" };
    }
    const end = Math.min(
      start + SharedConfig.BOOKMARKS_FETCH_CONCURRENCY,
      totalPages,
    );
    const pages = [];
    for (let page = start; page < end; page++) {
      pages.push(fetchBookmarks(collectionId, page, expectedGeneration));
    }

    const results = await Promise.all(pages);
    for (const result of results) {
      if (result.error) return result;
      widenTo(result.count);
      for (const item of result.items) byId.set(item._id, item);
    }
    start = end;
  }

  const items = [...byId.values()].sort((a, b) => collator.compare(a.title, b.title));
  return { items };
}

// ========== 左端のアイコン列 ==========

const SIDEBAR_SCRIPT_ID = "sidebar-frame";
const SIDEBAR_SCRIPT_FILE = "src/sidebar/frame.js";

// 任意のサイトで content script を動かすため、トークンの入った storage を content script から読めなくする。
// (Firefox の古い版には無い API)
chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })?.catch(() => {});

/** 設定が有効で、ログイン中で、権限もあるときだけ出す。 */
async function isSidebarWanted() {
  const stored = await chrome.storage.local.get([
    StorageKeys.SIDEBAR_ENABLED,
    StorageKeys.ACCESS_TOKEN,
  ]);
  if (stored[StorageKeys.SIDEBAR_ENABLED] !== true || !stored[StorageKeys.ACCESS_TOKEN]) return false;
  return chrome.permissions.contains({ origins: [...SidebarPermissions.origins] });
}

/** 応答しないタブがあっても全体を止めないよう、各タブの完了は待たない。 */
async function forEachOpenTab(run) {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id == null || tab.discarded) continue;
    // ブラウザの内部ページなど、触れないタブの失敗は無視する。
    Promise.resolve(run(tab.id)).catch(() => {});
  }
}

/** 列がまだ無いページと、更新前の拡張の列が残ったページにだけ入れる。 */
function injectMissingSidebars() {
  return forEachOpenTab(async (tabId) => {
    try {
      await chrome.tabs.sendMessage(tabId, { action: Actions.PING_SIDEBAR }, { frameId: 0 });
    } catch {
      // 重いページの返事を待つ間に、オフやログアウトで列が要らなくなっていることがある。
      if (!(await isSidebarWanted())) return;
      await chrome.scripting.executeScript({ target: { tabId }, files: [SIDEBAR_SCRIPT_FILE] });
      // 注入もページの応答を待つので、その間に要らなくなっていたら片付ける。
      if (!(await isSidebarWanted())) await chrome.tabs.sendMessage(tabId, { action: Actions.REMOVE_SIDEBAR });
    }
  });
}

async function applySidebar(checkOpenTabs) {
  const wanted = await isSidebarWanted();
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [SIDEBAR_SCRIPT_ID] });
  const registered = scripts.length > 0;

  if (wanted) {
    if (!registered) {
      await chrome.scripting.registerContentScripts([{
        id: SIDEBAR_SCRIPT_ID,
        matches: [...SidebarPermissions.origins],
        js: [SIDEBAR_SCRIPT_FILE],
        runAt: "document_start",
      }]);
    }
    if (!registered || checkOpenTabs) await injectMissingSidebars();
    return;
  }

  if (registered) {
    await chrome.scripting.unregisterContentScripts({ ids: [SIDEBAR_SCRIPT_ID] });
    await forEachOpenTab((tabId) =>
      chrome.tabs.sendMessage(tabId, { action: Actions.REMOVE_SIDEBAR }));
  }

  // どのサイトを保存しているかが分かるため、列を使わない間は残さない。
  await caches.delete(SITE_ICON_CACHE).catch(() => {});

  // 使わなくなった全サイトの権限は手放す。待つ間に有効へ戻されていたら残す。
  const stored = await chrome.storage.local.get(StorageKeys.SIDEBAR_ENABLED);
  if (stored[StorageKeys.SIDEBAR_ENABLED] === false) {
    await chrome.permissions.remove({ origins: [...SidebarPermissions.origins] });
  }
}

/** Firefox では Web ページ内の iframe から tabs API を使えないため、列で押されたリンクはここで開く。 */
async function openFromSidebar({ url, inBackground }, tab) {
  const stored = await chrome.storage.local.get(StorageKeys.LINK_OPEN_MODE);
  if (!inBackground && stored[StorageKeys.LINK_OPEN_MODE] === LinkOpenMode.CURRENT) {
    await chrome.tabs.update(tab.id, { url });
  } else {
    await chrome.tabs.create({ url, windowId: tab.windowId, active: !inBackground });
  }
}

let sidebarSync = Promise.resolve();

/** 設定・ログイン・権限の変化が重なっても、登録と解除が前後しないよう順に処理する。 */
function syncSidebar(checkOpenTabs = false) {
  sidebarSync = sidebarSync.then(() => applySidebar(checkOpenTabs)).catch(() => {});
  return sidebarSync;
}

/**
 * ブラウザの起動時に復元されるページは、列のスクリプトが登録されるより先に読み込まれることがある。
 * 起動や拡張の再有効化の後、background が最初に動いたときに、開いているページを確かめる。
 */
async function fillSidebarsAtSessionStart() {
  const key = "sidebarsFilled";
  if ((await chrome.storage.session.get(key))[key]) return;
  await chrome.storage.session.set({ [key]: true });
  await syncSidebar(true);
  // 確かめた瞬間に読み込みの途中だったページを拾い直す。
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  await syncSidebar(true);
}

fillSidebarsAtSessionStart().catch(() => {});

// ---------- サイト本体の高解像度アイコン ----------

const SITE_ICON_CACHE = "site-icons";
const DAY_MS = 24 * 60 * 60 * 1000;
const siteIconPromises = new Map();
/** ページのアイコンを待っている処理。別のタブで見つかったら、待つのをやめさせる。 */
const pageIconWaiters = new Set();
const refreshingIcons = new Set();

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** 公開サイトか。IP アドレスや社内のホスト名には、こちらから通信しない。 */
function isPublicHost(host) {
  return /\.[a-z][a-z0-9-]*$/.test(host) &&
    !/\.(local|localhost|localdomain|internal|intranet|lan|home|corp|arpa|test)$/.test(host);
}

function requestIcon(url) {
  return fetchWithTimeout(url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    // HTTP キャッシュに残すと、消したつもりのアイコンが端末に残る。
    cache: "no-store",
    // 転送を追うと、サイト側の指定で社内のホストへも通信してしまう。
    redirect: "error",
  });
}

/** 表示に足りる大きさまで縮めた data URL。拡大はしない。 */
async function shrinkIcon(bitmap) {
  const size = Math.min(SharedConfig.SIDEBAR_FAVICON_SIZE, Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext("2d");
  context.imageSmoothingQuality = "high";
  const scale = size / Math.max(bitmap.width, bitmap.height);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  context.drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height);
  bitmap.close();
  const png = await canvas.convertToBlob({ type: "image/png" });
  const binary = Array.from(new Uint8Array(await png.arrayBuffer()), (byte) => String.fromCharCode(byte)).join("");
  return `data:image/png;base64,${btoa(binary)}`;
}

/** サイト本体の大きいアイコン。無ければ空文字。 */
async function fetchSiteIcon(url) {
  // www の有無を揃えるだけの転送は多いので、付けて一度だけ試す。
  const response = await requestIcon(url).catch((error) => {
    if (url.startsWith("https://www.")) throw error;
    return requestIcon(url.replace("https://", "https://www."));
  });
  if (!response.ok) return "";
  const bitmap = await createImageBitmap(await response.blob());
  const large = Math.min(bitmap.width, bitmap.height) >= SharedConfig.SIDEBAR_FAVICON_MIN_SIZE;
  if (large) return shrinkIcon(bitmap);
  bitmap.close();
  return "";
}

function isSameSite(a, b) {
  const bare = (host) => host.replace(/^www\./, "");
  return a !== "" && bare(a) === bare(b);
}

const SVG_ELEMENTS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "defs", "linearGradient", "radialGradient", "stop", "title", "desc",
]);
const SVG_ATTRIBUTES = new Set([
  "xmlns", "viewBox", "preserveAspectRatio", "width", "height", "id", "transform", "d", "points",
  "color", "display", "visibility",
  "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy",
  "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-opacity",
  "stroke-linecap", "stroke-linejoin", "stroke-miterlimit",
  "offset", "stop-color", "stop-opacity", "gradientUnits", "gradientTransform", "spreadMethod",
]);
// 捨てると見た目が変わるうえ、残すと描画が終わらなくなることがある指定。
const SVG_REFUSED_ATTRIBUTE = /^(style|filter|mask|clip-path|opacity|stroke-dasharray|(.*:)?href)$/i;
const SVG_MAX_DEPTH = 10;

/**
 * 重ねがけや参照の入れ子で描画が終わらなくなる SVG を避けるため、
 * 単純な図形だけのものに限り、許した要素と属性だけで組み立て直す。
 */
function toSafeSvgDataUrl(text) {
  if (text.length > SharedConfig.SIDEBAR_SVG_MAX_LENGTH) return "";
  const source = text.replace(/^\s*<\?xml[^>]*\?>/, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<!DOCTYPE[^>[]*>/i, "");
  let depth = 0;
  let safe = "";
  let end = 0;
  for (const tag of source.matchAll(/<(\/?)([A-Za-z]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/g)) {
    // 要素の間の文字は表示に要らないので捨てる。読めない記述が混ざっていれば使わない。
    if (source.slice(end, tag.index).includes("<")) return "";
    end = tag.index + tag[0].length;
    const [, closing, name, attributes, selfClosing] = tag;
    if (!SVG_ELEMENTS.has(name)) return "";
    if (closing) {
      depth--;
      safe += `</${name}>`;
      continue;
    }
    if (!selfClosing && ++depth > SVG_MAX_DEPTH) return "";
    safe += `<${name}`;
    for (const [, key, quoted] of attributes.matchAll(/([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g)) {
      if (SVG_REFUSED_ATTRIBUTE.test(key)) return "";
      if (!SVG_ATTRIBUTES.has(key)) continue;
      if (/[&\\]|url\((?!#)/i.test(quoted)) return "";
      safe += ` ${key}=${quoted}`;
    }
    safe += selfClosing ? "/>" : ">";
  }
  if (depth !== 0 || !safe.startsWith("<svg") || source.slice(end).includes("<")) return "";
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(safe)}`;
}

/** タブのアイコンの URL は、ページの読み込みが終わってから分かるので、決まるまで待つ。 */
function waitForPageIconUrl(tabId, host) {
  return new Promise((resolve) => {
    const finish = (url) => {
      clearTimeout(timer);
      pageIconWaiters.delete(waiter);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(url);
    };
    const check = (tab) => {
      if (!isSameSite(hostOf(tab?.url), host)) finish("");
      else if (tab.favIconUrl) finish(tab.favIconUrl);
    };
    const onUpdated = (id, _changes, tab) => {
      if (id === tabId) check(tab);
    };
    const waiter = { host, stop: () => finish("") };
    pageIconWaiters.add(waiter);
    // 無活動の background が止められる30秒より前に諦める。
    const timer = setTimeout(() => finish(""), 25_000);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.get(tabId).then(check, () => finish(""));
  });
}

/** そのサイトを開いているタブが、今使っているアイコン。無ければ空文字。 */
async function fetchPageIcon(tabId, host) {
  const iconUrl = await waitForPageIconUrl(tabId, host);
  if (!/^(https?|data):/.test(iconUrl)) return "";
  const iconHost = hostOf(iconUrl);
  // 公開サイトの指定で、社内のホストへ通信しない。
  if (iconHost && !isPublicHost(iconHost) && !isSameSite(iconHost, host)) return "";
  const response = await requestIcon(iconUrl);
  if (!response.ok) return "";
  const blob = await response.blob();
  // background では SVG を描けないので、そのまま渡して列の側で描く。
  if (blob.type.startsWith("image/svg+xml")) return toSafeSvgDataUrl(await blob.text());
  return shrinkIcon(await createImageBitmap(blob));
}

/**
 * 保存した結果。icon が空文字なら、探して見つからなかった記録。
 * @typedef {{ icon: string, source: "site" | "page" | "", savedDay: number, checkedDay: number }} SavedIcon
 */

/** サイトを開いた時刻までは残さないよう、日付 (1970年からの日数) だけを記録する。 */
function today() {
  return Math.floor(Date.now() / DAY_MS);
}

/** 期限内の結果。無ければ null。 */
async function readSavedIcon(url) {
  // open すると、列をオフにして消した後の読み取りで、空の保存先を作り直してしまう。
  const response = await caches.match(url, { cacheName: SITE_ICON_CACHE });
  const saved = /** @type {SavedIcon | null | undefined} */ (await response?.json().catch(() => null));
  if (!saved) return null;
  return today() - saved.savedDay < (saved.icon ? 30 : 7) ? saved : null;
}

/** @param {SavedIcon} entry */
function saveIcon(host, url, entry, generation) {
  sidebarSync = sidebarSync.then(async () => {
    // 取得中に列が無効になったり、別のアカウントに替わったりしたら、消した後に書き戻さない。
    if (!(await isSidebarWanted()) || generation !== sessionGeneration) return;
    const latest = await readSavedIcon(url);
    // 別のタブが先に見つけたアイコンを、「無かった」という記録や古いアイコンで上書きしない。
    if (latest?.icon && (!entry.icon || latest.savedDay > entry.savedDay)) return;
    const cache = await caches.open(SITE_ICON_CACHE);
    await cache.put(url, Response.json(entry));
    if (!entry.icon || entry.icon === latest?.icon) return;
    for (const waiter of pageIconWaiters) if (isSameSite(waiter.host, host)) waiter.stop();
    // すでに開いている他のタブの列にも反映する。
    chrome.runtime.sendMessage({ action: Actions.SITE_ICON_FOUND, host, icon: entry.icon }).catch(() => {});
  }).catch(() => {});
  return sidebarSync;
}

/** サイトがアイコンを替えていることがあるため、開かれたときに1日1回まで取り直す。 */
async function refreshSavedIcon(host, tabId, url, saved, generation) {
  let source = "site";
  let icon = isPublicHost(host) ? await fetchSiteIcon(url).catch(() => "") : "";
  // サイト本体の大きいアイコンを、一時的な失敗でページの小さいアイコンに替えない。
  if (!icon && saved.source === "page") {
    source = "page";
    icon = await fetchPageIcon(tabId, host).catch(() => "");
  }
  if (!icon && !navigator.onLine) return;
  const now = today();
  // 取れなければ今のアイコンを残し、確かめた時刻だけを進める。
  const entry = icon ? { icon, source, savedDay: now, checkedDay: now } : { ...saved, checkedDay: now };
  await saveIcon(host, url, entry, generation);
}

async function loadSiteIcon(host, tabId, readOnly) {
  const generation = sessionGeneration;
  if (!(await isSidebarWanted())) return "";
  const url = `https://${host}/apple-touch-icon.png`;
  const saved = await readSavedIcon(url);
  if (saved?.icon) {
    const due = tabId != null && !readOnly && today() > saved.checkedDay;
    if (due && !refreshingIcons.has(host)) {
      refreshingIcons.add(host);
      // 今のアイコンをすぐ見せるため、取り直しは待たない。
      refreshSavedIcon(host, tabId, url, saved, generation)
        .catch(() => {})
        .finally(() => refreshingIcons.delete(host));
    }
    return saved.icon;
  }
  if (readOnly) return "";
  if (saved === null) {
    // 保存できない環境では、ページを開くたびに通信することになるため、ここで失敗させて取得しない。
    // 列をオフにして消した後に作り直さないよう、消去と同じ順番待ちに入れる。
    const ready = sidebarSync.then(async () => (await isSidebarWanted()) && Boolean(await caches.open(SITE_ICON_CACHE)));
    sidebarSync = ready.catch(() => {});
    if (!(await ready)) return "";
  }

  const canFetch = saved === null && isPublicHost(host);
  let source = "site";
  let icon = canFetch ? await fetchSiteIcon(url).catch(() => "") : "";
  if (!icon && tabId != null) {
    source = "page";
    icon = await fetchPageIcon(tabId, host).catch(() => "");
  }
  if (!icon) {
    // 待つ間に、別のタブがアイコンを見つけていることがある。
    const found = (await readSavedIcon(url))?.icon;
    if (found) return found;
    // 圏外での失敗は、アイコンが無いこととして覚えない。
    if (!canFetch || !navigator.onLine) return "";
    source = "";
  }
  const now = today();
  await saveIcon(host, url, { icon, source, savedDay: now, checkedDay: now }, generation);
  return icon;
}

/**
 * 同じサイトへの並行取得は1本にまとめる。
 * @param {{ id?: number, url?: string, incognito?: boolean }} [tab] 列を出しているタブ。そのサイト自身なら、ページのアイコンも使う
 */
function getSiteIcon(domain, tab) {
  const host = hostOf(`https://${domain}/`);
  if (!host) return Promise.resolve("");
  const tabId = isSameSite(hostOf(tab?.url), host) ? tab.id : undefined;
  // シークレットで開いたサイトの痕跡を残さないよう、保存済みのものを読むだけにする。
  const readOnly = tab?.incognito === true;
  const key = `${host} ${tabId ?? ""} ${readOnly}`;
  if (!siteIconPromises.has(key)) {
    siteIconPromises.set(key, loadSiteIcon(host, tabId, readOnly).finally(() => siteIconPromises.delete(key)));
  }
  return siteIconPromises.get(key);
}

chrome.permissions.onAdded.addListener(() => syncSidebar());
chrome.permissions.onRemoved.addListener(() => syncSidebar());

// ========== ブックマークの事前取得・定期更新 ==========

const BOOKMARKS_REFRESH_ALARM = "bookmarks-cache-refresh";
const cacheRefreshPromises = new Map();

function getSelectedCollectionId(selectedCollection) {
  return selectedCollection?._id || 0;
}

async function isSelectedCollection(collectionId) {
  const stored = await chrome.storage.local.get(StorageKeys.SELECTED_COLLECTION);
  return getSelectedCollectionId(stored[StorageKeys.SELECTED_COLLECTION]) === (collectionId || 0);
}

/**
 * 同じコレクションへの並行取得を 1 本へまとめ、取得対象が現在も選択中ならキャッシュする。
 * 選択変更中に古い取得が完了しても、新しいコレクションのキャッシュを上書きしない。
 */
function refreshBookmarksCache(
  collectionId,
  expectedGeneration = sessionGeneration,
) {
  if (expectedGeneration !== sessionGeneration) {
    return Promise.resolve({ error: "unauthorized" });
  }

  const id = collectionId || 0;
  const cacheKey = `${expectedGeneration}:${id}`;
  const inFlight = cacheRefreshPromises.get(cacheKey);
  if (inFlight) return inFlight;

  const refresh = (async () => {
    // 打ち切りが決まった後に選び直されると、この取得に相乗りした要求が残る。選択中なら取り直す。
    let result;
    do {
      result = await fetchAllBookmarks(id, expectedGeneration);
      if (expectedGeneration !== sessionGeneration) {
        return { error: "unauthorized" };
      }
    } while (result.error === "superseded" && (await isSelectedCollection(id)));
    if (result.error) return result;

    const isSelected = await isSelectedCollection(id);
    if (expectedGeneration !== sessionGeneration) {
      return { error: "unauthorized" };
    }

    if (isSelected) {
      try {
        await queueStorageMutation(async () => {
          if (expectedGeneration !== sessionGeneration) return;
          await chrome.storage.local.set({
            [StorageKeys.BOOKMARKS_CACHE]: {
              collectionId: id,
              savedAt: Date.now(),
              items: result.items,
            },
          });
        });
        if (expectedGeneration !== sessionGeneration) {
          return { error: "unauthorized" };
        }
      } catch {
        // 容量上限などでキャッシュできなくても、取得済み一覧は popup へ返す。
      }
    }

    return result;
  })().finally(() => {
    cacheRefreshPromises.delete(cacheKey);
  });

  cacheRefreshPromises.set(cacheKey, refresh);
  return refresh;
}

async function refreshSelectedBookmarksCache() {
  const generation = sessionGeneration;
  const stored = await chrome.storage.local.get(StorageKeys.SELECTED_COLLECTION);
  if (generation !== sessionGeneration) return { error: "unauthorized" };
  return refreshBookmarksCache(
    getSelectedCollectionId(stored[StorageKeys.SELECTED_COLLECTION]),
    generation,
  );
}

async function ensureBookmarksRefreshAlarm() {
  const existing = await chrome.alarms.get(BOOKMARKS_REFRESH_ALARM);
  if (
    !existing ||
    existing.periodInMinutes !== SharedConfig.BOOKMARKS_REFRESH_INTERVAL_MINUTES
  ) {
    chrome.alarms.create(BOOKMARKS_REFRESH_ALARM, {
      delayInMinutes: SharedConfig.BOOKMARKS_REFRESH_INTERVAL_MINUTES,
      periodInMinutes: SharedConfig.BOOKMARKS_REFRESH_INTERVAL_MINUTES,
    });
  }
}

function runBackgroundRefresh() {
  refreshSelectedBookmarksCache().catch(() => {
    // ネットワーク断などでは既存キャッシュを維持し、次回の定期更新に任せる。
  });
}

chrome.runtime.onInstalled.addListener(() => {
  // 拡張の更新後に UI 言語の辞書が古ければ作り直す (失敗しても本来の処理は止めない)。
  Localizer.ready.then(() => Localizer.ensureFresh()).catch(() => {});
  ensureBookmarksRefreshAlarm().catch(() => {});
  runBackgroundRefresh();
  // 更新で登録が消え、開いているページの列も古い拡張のものになるため、出し直す。
  syncSidebar(true);
});

chrome.runtime.onStartup.addListener(() => {
  ensureBookmarksRefreshAlarm().catch(() => {});
  runBackgroundRefresh();
  syncSidebar();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BOOKMARKS_REFRESH_ALARM) {
    runBackgroundRefresh();
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (
    areaName === "local" &&
    Object.hasOwn(changes, StorageKeys.SELECTED_COLLECTION)
  ) {
    runBackgroundRefresh();
  }
  if (
    areaName === "local" &&
    (Object.hasOwn(changes, StorageKeys.SIDEBAR_ENABLED) ||
      Object.hasOwn(changes, StorageKeys.ACCESS_TOKEN))
  ) {
    syncSidebar();
  }
});

// Firefox の alarm はブラウザ再起動で消えるため、background 起動ごとに存在を確認する。
ensureBookmarksRefreshAlarm().catch(() => {});

// ========== メッセージハンドラ ==========

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // 自拡張 (popup / background) 外からのメッセージは完全無視
  if (sender.id !== chrome.runtime.id) return false;
  // Web ページ内の content script に許すのは、アイコン列を出すかどうかの確認だけ
  const fromContentScript = sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(""));
  if (fromContentScript && request.action !== Actions.GET_SIDEBAR_STATE) return false;

  const handler = async () => {
    switch (request.action) {
      case Actions.CHECK_AUTH: {
        const data = await getTokens();
        return { authenticated: !!data[StorageKeys.ACCESS_TOKEN] };
      }

      case Actions.LOGIN: {
        try {
          await handleLogin();
          return { ok: true };
        } catch (e) {
          return { error: e.message };
        }
      }

      case Actions.LOGOUT: {
        await clearTokens();
        return { ok: true };
      }

      case Actions.GET_COLLECTIONS: {
        return fetchCollections();
      }

      case Actions.GET_BOOKMARKS: {
        return refreshBookmarksCache(request.collectionId);
      }

      case Actions.OPEN_FROM_SIDEBAR: {
        await openFromSidebar(request, sender.tab);
        return { ok: true };
      }

      case Actions.GET_SITE_ICON: {
        return { icon: await getSiteIcon(request.domain, sender.tab) };
      }

      case Actions.GET_SIDEBAR_STATE: {
        return { visible: await isSidebarWanted() };
      }

      default:
        return { error: "unknown action" };
    }
  };

  handler()
    .then(sendResponse)
    .catch((e) => sendResponse({ error: e?.message || "internal error" }));
  return true;
});
