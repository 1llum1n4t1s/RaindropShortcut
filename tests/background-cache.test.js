"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { webcrypto } = require("node:crypto");
const { resolve } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = resolve(__dirname, "..");
const actionsSource = readFileSync(resolve(root, "src/lib/actions.js"), "utf8");
const backgroundSource = readFileSync(
  resolve(root, "src/background/background.js"),
  "utf8",
);

function createEvent() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    },
  };
}

function createHarness({
  selectedCollection = { _id: 42, title: "対象" },
  failCacheWrite = false,
  tokenExpiry = Date.now() + 60 * 60 * 1000,
  bookmarksCache,
  fetchHandler,
  pages = async () => ({ count: 0, items: [] }),
}) {
  const storage = {
    accessToken: "access-token",
    refreshToken: "refresh-token",
    tokenExpiry,
    selectedCollection,
    themeMode: "dark",
  };
  if (bookmarksCache !== undefined) storage.bookmarksCache = bookmarksCache;
  const alarms = new Map();
  const fetchCalls = [];
  const timers = [];

  const onMessage = createEvent();
  const onInstalled = createEvent();
  const onStartup = createEvent();
  const onAlarm = createEvent();
  const onChanged = createEvent();

  const chrome = {
    runtime: {
      id: "test-extension",
      lastError: null,
      onMessage,
      onInstalled,
      onStartup,
      getPlatformInfo: async () => ({}),
    },
    identity: {
      getRedirectURL: () => "https://test.chromiumapp.org/",
    },
    storage: {
      local: {
        async get(keys) {
          const requested = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(
            requested
              .filter((key) => Object.hasOwn(storage, key))
              .map((key) => [key, storage[key]]),
          );
        },
        async set(values) {
          if (failCacheWrite && Object.hasOwn(values, "bookmarksCache")) {
            throw new Error("QUOTA_BYTES quota exceeded");
          }
          Object.assign(storage, values);
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            delete storage[key];
          }
        },
      },
      onChanged,
    },
    permissions: {
      contains: async () => false,
      onAdded: createEvent(),
      onRemoved: createEvent(),
    },
    scripting: { getRegisteredContentScripts: async () => [] },
    alarms: {
      async get(name) {
        return alarms.get(name);
      },
      create(name, info) {
        alarms.set(name, { name, ...info });
      },
      onAlarm,
    },
  };

  const context = vm.createContext({
    AbortSignal,
    Date,
    Error,
    Intl,
    Map,
    Math,
    Object,
    Promise,
    URL,
    Uint8Array,
    chrome,
    // 共通 i18n モジュールの代わり (文言の選択は別テストの対象外)。fallback の英語をそのまま返す。
    Localizer: { ready: Promise.resolve(), ensureFresh: async () => {}, t: (_key, _subs, fallback) => fallback },
    console,
    setTimeout: (run, ms) => {
      timers.push(ms);
      setImmediate(run);
    },
    crypto: webcrypto,
    fetch: async (url, options) => {
      if (fetchHandler) return fetchHandler(url, options);
      const page = Number(new URL(url).searchParams.get("page"));
      fetchCalls.push(page);
      const payload = await pages(page, options, url);
      return {
        ok: true,
        status: 200,
        async json() {
          return payload;
        },
      };
    },
  });

  vm.runInContext(actionsSource, context, { filename: "actions.js" });
  vm.runInContext(backgroundSource, context, { filename: "background.js" });

  return {
    alarms,
    fetchCalls,
    storage,
    timers,
    run(expression) {
      return vm.runInContext(expression, context);
    },
  };
}

test("選択中コレクションを全ページ取得して ID 付きでキャッシュする", async () => {
  const harness = createHarness({
    pages: async (page) =>
      page === 0
        ? {
            count: 51,
            items: [
              {
                _id: 1,
                title: "B",
                link: "https://b.example",
                domain: "b.example",
              },
              {
                _id: 2,
                title: "A",
                link: "https://a.example",
                domain: "a.example",
              },
            ],
          }
        : {
            count: 51,
            items: [
              {
                _id: 3,
                title: "C",
                link: "https://c.example",
                domain: "c.example",
              },
            ],
          },
  });

  const result = await harness.run("refreshSelectedBookmarksCache()");

  assert.deepEqual(harness.fetchCalls, [0, 1]);
  assert.deepEqual(
    Array.from(result.items, (item) => item.title),
    ["A", "B", "C"],
  );
  assert.equal(harness.storage.bookmarksCache.collectionId, 42);
  assert.deepEqual(
    Array.from(harness.storage.bookmarksCache.items, (item) => item._id),
    [2, 1, 3],
  );
  assert.equal(typeof harness.storage.bookmarksCache.savedAt, "number");
});

test("同じコレクションの並行更新を一本化し、5分間隔の alarm を作る", async () => {
  let releaseFetch;
  const waiting = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  const harness = createHarness({
    pages: async () => {
      await waiting;
      return { count: 1, items: [] };
    },
  });

  const first = harness.run("refreshBookmarksCache(42)");
  const second = harness.run("refreshBookmarksCache(42)");
  releaseFetch();
  await Promise.all([first, second]);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(harness.fetchCalls, [0]);
  assert.deepEqual(harness.alarms.get("bookmarks-cache-refresh"), {
    name: "bookmarks-cache-refresh",
    delayInMinutes: 5,
    periodInMinutes: 5,
  });
});

test("取得中に選択が変わった場合は古いコレクションをキャッシュしない", async () => {
  let releaseFetch;
  const waiting = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  const harness = createHarness({
    pages: async () => {
      await waiting;
      return {
        count: 1,
        items: [
          {
            _id: 1,
            title: "旧",
            link: "https://old.example",
            domain: "old.example",
          },
        ],
      };
    },
  });

  const refresh = harness.run("refreshBookmarksCache(42)");
  harness.storage.selectedCollection = { _id: 99, title: "新" };
  releaseFetch();
  await refresh;

  assert.equal(harness.storage.bookmarksCache, undefined);
});

test("取得中の追加でページの境目がずれても、同じブックマークを1件にまとめる", async () => {
  const item = (id) => ({ _id: id, title: `T${id}`, link: "https://a.example", domain: "a.example" });
  const harness = createHarness({
    pages: async (page) => ({ count: 51, items: page === 0 ? [item(3), item(2)] : [item(2), item(1)] }),
  });

  const result = await harness.run("refreshBookmarksCache(42)");

  assert.deepEqual(Array.from(result.items, (entry) => entry._id), [1, 2, 3]);
});

test("取得中の追加で末尾が次のページへ押し出されても、取り残さない", async () => {
  const item = (id) => ({ _id: id, title: `T${id}`, link: "https://a.example", domain: "a.example" });
  const harness = createHarness({
    pages: async (page) => [
      { count: 100, items: [item(3)] },
      { count: 101, items: [item(2)] },
      { count: 101, items: [item(1)] },
    ][page],
  });

  const result = await harness.run("refreshBookmarksCache(42)");

  assert.deepEqual(harness.fetchCalls, [0, 1, 2]);
  assert.deepEqual(Array.from(result.items, (entry) => entry._id), [1, 2, 3]);
});

for (const [name, resetHeader, expected] of [
  ["解除時刻まで待つ", () => String(Math.ceil(Date.now() / 1000) + 30), (total) => total > 28_000 && total <= 31_000],
  ["解除時刻が分からなければ60秒待つ", () => null, (total) => total === 60_000],
]) {
  test(`レート制限に当たったページを取り直す (${name})`, async () => {
    let requestCount = 0;
    const harness = createHarness({
      fetchHandler: async () => {
        requestCount += 1;
        if (requestCount === 1) return { ok: false, status: 429, headers: { get: resetHeader } };
        return {
          ok: true,
          status: 200,
          json: async () => ({ count: 1, items: [{ _id: 1, title: "A", link: "https://a.example", domain: "a.example" }] }),
        };
      },
    });

    const result = await harness.run("refreshBookmarksCache(42)");

    assert.equal(result.items.length, 1);
    const total = harness.timers.reduce((sum, ms) => sum + ms, 0);
    assert.ok(expected(total), `待ち時間: ${total}`);
    assert.ok(harness.timers.every((ms) => ms <= 20_000));
  });
}

test("端末の時計が進んでいても、2回目は窓の長さだけ待って取り直す", async () => {
  let requestCount = 0;
  const harness = createHarness({
    fetchHandler: async () => {
      requestCount += 1;
      return requestCount <= 2
        ? { ok: false, status: 429, headers: { get: () => String(Math.floor(Date.now() / 1000) - 5) } }
        : { ok: true, status: 200, json: async () => ({ count: 0, items: [] }) };
    },
  });

  const result = await harness.run("refreshBookmarksCache(42)");

  assert.equal(result.error, undefined);
  assert.equal(harness.timers.reduce((sum, ms) => sum + ms, 0), 61_000);
});

test("コレクション一覧もレート制限が解けるのを待って取り直す", async () => {
  let requestCount = 0;
  const harness = createHarness({
    fetchHandler: async () => {
      requestCount += 1;
      return requestCount <= 2
        ? { ok: false, status: 429, headers: { get: () => null } }
        : { ok: true, status: 200, json: async () => ({ items: [] }) };
    },
  });

  const result = await harness.run("fetchCollections()");

  assert.equal(result.collections.length, 0);
  assert.equal(requestCount, 4);
});

test("取得中や待機中に選択が変わったら、残りのページを取らない", async () => {
  const paged = createHarness({
    pages: async (page) => {
      if (page === 1) paged.storage.selectedCollection = { _id: 99, title: "新" };
      return { count: 1000, items: [] };
    },
  });
  assert.equal((await paged.run("refreshBookmarksCache(42)")).error, "superseded");
  assert.deepEqual(paged.fetchCalls, [0, 1, 2, 3, 4, 5, 6]);

  let requestCount = 0;
  const waiting = createHarness({
    fetchHandler: async () => {
      requestCount += 1;
      waiting.storage.selectedCollection = { _id: 99, title: "新" };
      return { ok: false, status: 429, headers: { get: () => null } };
    },
  });
  assert.equal((await waiting.run("refreshBookmarksCache(42)")).error, "superseded");
  assert.equal(requestCount, 1);
});

test("打ち切りの途中で元のコレクションへ選び直したら、取り直して一覧を返す", async () => {
  let releaseSlowPage;
  const slowPage = new Promise((resolve) => { releaseSlowPage = resolve; });
  let limited = true;
  const harness = createHarness({
    fetchHandler: async (url) => {
      const page = new URL(url).searchParams.get("page");
      if (page === "1" && limited) {
        limited = false;
        harness.storage.selectedCollection = { _id: 99, title: "新" };
        return { ok: false, status: 429, headers: { get: () => null } };
      }
      if (page === "2") await slowPage;
      return { ok: true, status: 200, json: async () => ({ count: 150, items: [{ _id: Number(page), title: page, link: "", domain: "" }] }) };
    },
  });

  const first = harness.run("refreshBookmarksCache(42)");
  while (harness.timers.length < 3) await new Promise(setImmediate);
  await new Promise(setImmediate);
  harness.storage.selectedCollection = { _id: 42, title: "対象" };
  const second = harness.run("refreshBookmarksCache(42)");
  releaseSlowPage();

  assert.equal((await first).items?.length, 3);
  assert.equal((await second).items?.length, 3);
});

test("待機中に認証が失効したら、選択の変更ではなく認証切れとして返す", async () => {
  const harness = createHarness({
    fetchHandler: async (url) => {
      const page = new URL(url).searchParams.get("page");
      if (page === "0") return { ok: true, status: 200, json: async () => ({ count: 150, items: [] }) };
      if (page === "1") return { ok: false, status: 429, headers: { get: () => null } };
      return { ok: false, status: page === "2" ? 401 : 400, json: async () => ({}) };
    },
  });

  assert.equal((await harness.run("refreshBookmarksCache(42)")).error, "unauthorized");
});

test("レート制限が続くときは、待ち続けずエラーを返す", async () => {
  let requestCount = 0;
  const harness = createHarness({
    fetchHandler: async () => {
      requestCount += 1;
      return { ok: false, status: 429, headers: { get: () => null } };
    },
  });

  const result = await harness.run("refreshBookmarksCache(42)");

  assert.equal(result.error, "API error: 429");
  assert.equal(requestCount, 3);
});

test("容量上限でキャッシュできなくても取得結果は popup へ返す", async () => {
  const harness = createHarness({
    failCacheWrite: true,
    pages: async () => ({
      count: 1,
      items: [
        {
          _id: 1,
          title: "表示可能",
          link: "https://shown.example",
          domain: "shown.example",
        },
      ],
    }),
  });

  const result = await harness.run("refreshBookmarksCache(42)");

  assert.equal(result.items[0].title, "表示可能");
  assert.equal(harness.storage.bookmarksCache, undefined);
});

test("期限前の先行 refresh が通信失敗した場合は既存トークンを使う", async () => {
  const harness = createHarness({
    tokenExpiry: Date.now() + 60 * 1000,
    fetchHandler: async () => {
      throw new Error("offline");
    },
  });

  const result = await harness.run("getValidToken()");

  assert.equal(result.token, "access-token");
  assert.equal(harness.storage.accessToken, "access-token");
});

test("期限切れ後の refresh 通信失敗では既存トークンを使わない", async () => {
  const harness = createHarness({
    tokenExpiry: Date.now() - 1,
    fetchHandler: async () => {
      throw new Error("offline");
    },
  });

  const result = await harness.run("getValidToken()");

  assert.equal(result.token, null);
  assert.equal(result.networkError, true);
});

test("API の 401 は refresh 成功後に GET を一度だけ再試行する", async () => {
  let apiRequestCount = 0;
  const authorizations = [];
  const harness = createHarness({
    bookmarksCache: { collectionId: 42, savedAt: Date.now(), items: [] },
    fetchHandler: async (url, options) => {
      if (url === "https://raindrop.io/oauth/access_token") {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              access_token: "refreshed-access-token",
              refresh_token: "refreshed-refresh-token",
              expires_in: 1200,
            };
          },
        };
      }

      apiRequestCount += 1;
      authorizations.push(options?.headers?.Authorization);
      if (apiRequestCount === 1) return { ok: false, status: 401 };
      return {
        ok: true,
        status: 200,
        async json() {
          return { items: [] };
        },
      };
    },
  });

  const result = await harness.run('apiFetch("/rest/v1/raindrops/42")');

  assert.deepEqual(Array.from(result.items), []);
  assert.equal(apiRequestCount, 2);
  assert.deepEqual(authorizations, [
    "Bearer access-token",
    "Bearer refreshed-access-token",
  ]);
  assert.equal(harness.storage.accessToken, "refreshed-access-token");
  assert.equal(harness.storage.refreshToken, "refreshed-refresh-token");
  assert.equal(harness.storage.selectedCollection._id, 42);
  assert.equal(harness.storage.bookmarksCache.collectionId, 42);
});

test("API の 401 後に refresh も拒否された場合は利用者データを破棄する", async () => {
  let requestCount = 0;
  const harness = createHarness({
    bookmarksCache: { collectionId: 42, savedAt: Date.now(), items: [] },
    fetchHandler: async () => {
      requestCount += 1;
      return {
        ok: false,
        status: requestCount === 1 ? 401 : 400,
      };
    },
  });

  const result = await harness.run('apiFetch("/rest/v1/raindrops/42")');

  assert.equal(result.error, "unauthorized");
  assert.equal(requestCount, 2);
  assert.equal(harness.storage.accessToken, undefined);
  assert.equal(harness.storage.refreshToken, undefined);
  assert.equal(harness.storage.tokenExpiry, undefined);
  assert.equal(harness.storage.selectedCollection, undefined);
  assert.equal(harness.storage.bookmarksCache, undefined);
  assert.equal(harness.storage.themeMode, "dark");
});

test("ログアウト前の refresh は新しいセッションを上書きしない", async () => {
  let releaseRefresh;
  let markRefreshStarted;
  const refreshStarted = new Promise((resolve) => {
    markRefreshStarted = resolve;
  });
  const waitForRelease = new Promise((resolve) => {
    releaseRefresh = resolve;
  });
  const harness = createHarness({
    tokenExpiry: Date.now() + 60 * 1000,
    fetchHandler: async () => {
      markRefreshStarted();
      await waitForRelease;
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            access_token: "late-access-token",
            refresh_token: "late-refresh-token",
            expires_in: 1200,
          };
        },
      };
    },
  });

  const pending = harness.run("getValidToken()");
  await refreshStarted;
  await harness.run("clearTokens()");
  assert.equal(harness.storage.accessToken, undefined);
  await harness.run(`establishSession({
    access_token: "new-access-token",
    refresh_token: "new-refresh-token",
    expires_in: 1200
  })`);
  releaseRefresh();
  const result = await pending;

  assert.equal(result.token, null);
  assert.equal(harness.storage.accessToken, "new-access-token");
  assert.equal(harness.storage.refreshToken, "new-refresh-token");
  assert.equal(typeof harness.storage.tokenExpiry, "number");
});

test("ログアウト前のブックマーク取得を新しいセッションと共有しない", async () => {
  let releaseOldFetch;
  let markOldFetchStarted;
  const oldFetchStarted = new Promise((resolve) => {
    markOldFetchStarted = resolve;
  });
  const waitForOldRelease = new Promise((resolve) => {
    releaseOldFetch = resolve;
  });
  const harness = createHarness({
    selectedCollection: null,
    pages: async (_page, options) => {
      const authorization = options?.headers?.Authorization;
      if (authorization === "Bearer access-token") {
        markOldFetchStarted();
        await waitForOldRelease;
        return {
          count: 1,
          items: [
            {
              _id: 1,
              title: "旧アカウント",
              link: "https://old.example",
              domain: "old.example",
            },
          ],
        };
      }

      return {
        count: 1,
        items: [
          {
            _id: 2,
            title: "新アカウント",
            link: "https://new.example",
            domain: "new.example",
          },
        ],
      };
    },
  });

  const oldRefresh = harness.run("refreshBookmarksCache(0)");
  await oldFetchStarted;
  await harness.run("clearTokens()");
  await harness.run(`establishSession({
    access_token: "new-access-token",
    refresh_token: "new-refresh-token",
    expires_in: 1200
  })`);

  const latest = await harness.run("refreshBookmarksCache(0)");
  releaseOldFetch();
  const stale = await oldRefresh;

  assert.equal(latest.items[0].title, "新アカウント");
  assert.equal(stale.error, "unauthorized");
  assert.equal(harness.storage.bookmarksCache.items[0].title, "新アカウント");
});

for (const pendingStage of ["fetch", "json"]) {
  test(`ログアウト前に開始した API 応答をセッション変更後に返さない (${pendingStage})`, async () => {
    let releaseResponse;
    let markResponsePending;
    const responsePending = new Promise((resolve) => {
      markResponsePending = resolve;
    });
    const waitForRelease = new Promise((resolve) => {
      releaseResponse = resolve;
    });
    const harness = createHarness({
      fetchHandler: async () => {
        if (pendingStage === "fetch") {
          markResponsePending();
          await waitForRelease;
        }
        return {
          ok: true,
          status: 200,
          async json() {
            if (pendingStage === "json") {
              markResponsePending();
              await waitForRelease;
            }
            return { items: [{ _id: 1, title: "旧アカウント" }] };
          },
        };
      },
    });

    const pending = harness.run('apiFetch("/rest/v1/collections")');
    await responsePending;
    await harness.run("clearTokens()");
    releaseResponse();
    const result = await pending;

    assert.equal(result.error, "unauthorized");
  });
}

test("API 応答の本文を受信中の切断やタイムアウトは、通信の失敗として返す", async () => {
  for (const failure of [new TypeError("network error"), new DOMException("timed out", "TimeoutError")]) {
    const harness = createHarness({
      fetchHandler: async () => ({ ok: true, status: 200, json: async () => { throw failure; } }),
    });
    const result = await harness.run("refreshSelectedBookmarksCache()");
    assert.equal(result.error, "network");
  }
});

test("API 応答の JSON 解析失敗は呼び出し元へ伝える", async () => {
  const parseError = new SyntaxError("ダミー応答の解析失敗");
  const harness = createHarness({
    fetchHandler: async () => ({
      ok: true,
      status: 200,
      async json() {
        throw parseError;
      },
    }),
  });

  await assert.rejects(
    harness.run('apiFetch("/rest/v1/collections")'),
    (error) => error === parseError,
  );
});
