"use strict";

const assert = require("node:assert/strict");
const { resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const puppeteer = require("puppeteer");

const POPUP_URL = pathToFileURL(resolve(__dirname, "../src/popup/popup.html")).href;
const BOOKMARKS = Array.from({ length: 40 }, (_, i) => ({
  _id: i + 1,
  title: i === 34 ? "Target guide" : `Bookmark ${String(i + 1).padStart(2, "0")}`,
  domain: "example.com",
  link: `https://example.com/${i + 1}`,
}));
const COLLECTIONS = [{ _id: 1, title: "Work", count: 3 }, { _id: 2, title: "Travel", count: 5 }];

/** 拡張 API の境界だけ差し替える。応答は window.replies で差し替え、呼び出しは window.calls に残す。 */
function installChrome({ bookmarks, collections, stored, refresh }) {
  window.calls = [];
  window.replies = {
    checkAuth: { authenticated: true },
    login: { ok: false, error: "Login failed" },
    logout: { ok: true },
    getCollections: { collections },
    getBookmarks: { items: bookmarks },
  };
  if (refresh === "pending") {
    window.replies.getBookmarks = new Promise((resolve) => { window.replies.finishRefresh = resolve; });
  }
  window.chrome = {
    runtime: {
      getManifest: () => ({ version: "1.0.0" }),
      sendMessage: async (message) => {
        window.calls.push(message);
        const reply = window.replies[message.action];
        // 実際の応答は別プロセスから届くので、同じタスクの中では返さない。
        await new Promise((resolve) => { setTimeout(resolve); });
        if (reply === "reject") throw new Error("disconnected");
        return reply;
      },
    },
    storage: { local: { get: async () => stored, set: async (values) => { Object.assign(stored, values); window.calls.push({ saved: values }); }, remove: async () => {} } },
    tabs: {
      create: async ({ url }) => { window.calls.push({ opened: url }); },
      update: async () => {},
    },
    permissions: { contains: async () => false, request: async () => false },
    i18n: { getMessage: () => "", getUILanguage: () => "en" },
  };
}

test("ポップアップの操作", { timeout: 60_000 }, async (t) => {
  // userDataDir 未指定の起動は Windows アカウントをロックしうる。理由は scripts/chrome-profile-seed.mjs を参照。
  const { createSeededProfile, removeSeededProfile } = await import("../scripts/chrome-profile-seed.mjs");
  const userDataDir = createSeededProfile("raindrop-popup-interaction");
  const browser = await puppeteer.launch({
    executablePath: await puppeteer.executablePath(),
    userDataDir,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--allow-file-access-from-files"],
  });

  const scenario = (name, run, stored = {}, refresh = "done") => t.test(name, async () => {
    const page = await browser.newPage();
    const errors = [];
    try {
      await page.setViewport({ width: 400, height: 600 });
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setRequestInterception(true);
      page.on("request", (request) => {
        void (/^(file|data):/.test(request.url()) ? request.continue() : request.abort());
      });
      await page.evaluateOnNewDocument(installChrome, { bookmarks: BOOKMARKS, collections: COLLECTIONS, stored, refresh });
      await page.goto(POPUP_URL);
      await page.waitForSelector(".bookmark-item");
      await run(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
  const focused = (page) => page.evaluate(() => document.activeElement.id || document.activeElement.textContent);
  const text = (page, selector) => page.$eval(selector, (el) => el.textContent.trim());
  const visible = (page, selector) => page.$eval(selector, (el) => el.checkVisibility());
  const opened = (page) => page.evaluate(() => window.calls.filter((c) => c.opened).map((c) => c.opened));

  try {
    await scenario("開いてすぐ入力でき、Enter で先頭の結果を開き、件数を通知する", async (page) => {
      assert.equal(await focused(page), "search-input");
      await page.keyboard.press("Enter");
      assert.deepEqual(await opened(page), []);
      await page.$eval(".list-container", (el) => { el.scrollTop = 1000; });
      await page.keyboard.type("target");
      await page.keyboard.press("Enter");
      assert.deepEqual(await opened(page), ["https://example.com/35"]);
      assert.equal(await text(page, "#live-status"), "Bookmarks: 1");
      assert.equal(await page.$eval(".list-container", (el) => el.scrollTop), 0);
    });

    await scenario("変換の確定の Enter では開かない", async (page) => {
      await page.keyboard.type("target");
      await page.$eval("#search-input", (el) => el.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      ));
      assert.deepEqual(await opened(page), []);
    });

    await scenario("矢印・Home・End・「/」で検索欄と一覧を行き来する", async (page) => {
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      assert.match(await focused(page), /^Bookmark 02/);
      await page.keyboard.press("End");
      assert.match(await focused(page), /^Bookmark 40/);
      assert.equal(await page.$$eval('.bookmark-item[tabindex="0"]', (els) => els.length), 1);
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowUp");
      assert.equal(await focused(page), "search-input");
      await page.focus("#btn-settings");
      await page.keyboard.press("/");
      assert.equal(await focused(page), "search-input");
      assert.equal(await page.$eval("#search-input", (el) => el.value), "");
    });

    await scenario("消去ボタンと Esc で検索を消す", async (page) => {
      assert.equal(await visible(page, "#btn-clear-search"), false);
      for (const clear of [() => page.click("#btn-clear-search"), () => page.keyboard.press("Escape")]) {
        await page.keyboard.type("target");
        await page.waitForFunction(() => document.querySelectorAll(".bookmark-item").length === 1);
        assert.equal(await visible(page, "#search-kbd"), false);
        await clear();
        assert.equal(await page.$$eval(".bookmark-item", (els) => els.length), BOOKMARKS.length);
        assert.equal(await focused(page), "search-input");
        assert.equal(await visible(page, "#btn-clear-search"), false);
      }
    });

    await scenario("見出しからコレクションを切り替える", async (page) => {
      await page.click("#btn-collection");
      await page.waitForFunction(() => document.activeElement.matches("#collection-popover [aria-current]"));
      assert.match(await focused(page), /^All/);
      await page.keyboard.press("Escape");
      assert.equal(await focused(page), "btn-collection");
      assert.equal(await visible(page, "#collection-popover"), false);

      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.activeElement.matches("#collection-popover [aria-current]"));
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.calls.some((c) => c.collectionId === 1));
      assert.equal(await text(page, "#collection-name"), "Work");
      assert.equal(await visible(page, "#collection-popover"), false);
      assert.equal(await focused(page), "search-input");
    });

    await scenario("取得の失敗は再試行でき、検索しても別の文言に化けない", async (page) => {
      for (const reply of [{ error: "network" }, "reject"]) {
        await page.evaluate((r) => { window.replies.getBookmarks = r; }, reply);
        await page.click("#btn-collection");
        await page.waitForSelector("#collection-popover .collection-item");
        await page.click("#collection-popover .collection-item");
        await page.waitForSelector("#btn-retry", { visible: true });
        const message = await text(page, "#empty-text");
        assert.notEqual(message, "No bookmarks");
        assert.equal(await text(page, "#live-alert"), message);
        await page.keyboard.type("target");
        await page.keyboard.press("Enter");
        assert.equal(await text(page, "#empty-text"), message);
        await page.evaluate((items) => { window.replies.getBookmarks = { items }; }, BOOKMARKS);
        await page.click("#btn-retry");
        await page.waitForSelector(".bookmark-item");
        assert.equal(await page.$$eval(".bookmark-item", (els) => els.length), 1);
        assert.equal(await visible(page, "#empty-message"), false);
        await page.keyboard.press("Escape");
      }
    });

    await scenario("コレクションの取得失敗も再試行できる", async (page) => {
      await page.evaluate(() => { window.replies.getCollections = { error: "network" }; });
      await page.click("#btn-collection");
      await page.waitForSelector("#collection-popover .btn-secondary");
      assert.equal(await text(page, "#live-alert"), "Failed to load collections");
      await page.evaluate((collections) => { window.replies.getCollections = { collections }; }, COLLECTIONS);
      await page.click("#collection-popover .btn-secondary");
      await page.waitForFunction(() => document.activeElement.matches("#collection-popover [aria-current]"));
    });

    await scenario("取得中にコレクションを開き直しても要求は1本で、閉じた後の失敗は通知しない", async (page) => {
      await page.evaluate(() => {
        window.replies.getCollections = new Promise((resolve) => { window.replies.finishCollections = resolve; });
      });
      for (let i = 0; i < 2; i++) {
        await page.click("#btn-collection");
        await page.waitForSelector("#collection-popover .loading", { visible: true });
        await page.keyboard.press("Escape");
      }
      await page.evaluate(() => window.replies.finishCollections({ error: "network" }));
      await page.waitForFunction(() => document.querySelector("#collection-popover .btn-secondary"));
      assert.equal(await page.evaluate(() => window.calls.filter((c) => c.action === "getCollections").length), 1);
      assert.equal(await text(page, "#live-alert"), "");
    });

    await scenario("画面を移ってもフォーカスを失わず、選択状態を伝える", async (page) => {
      await page.click("#btn-settings");
      assert.equal(await focused(page), "btn-back");
      await page.waitForSelector("#collection-tree [aria-current='true']");
      await page.click('[data-theme="dark"]');
      await page.click('[data-mode="current"]');
      assert.deepEqual(
        await page.$$eval('[aria-pressed="true"]', (els) => els.map((el) => el.dataset.mode ?? el.dataset.sidebar ?? el.dataset.theme)),
        ["current", "off", "dark"],
      );
      // 権限を断ると、アイコン列はオフのままにする。
      await page.click('[data-sidebar="on"]');
      await page.waitForFunction(() => window.calls.some((call) => call.saved?.sidebarEnabled === false));
      assert.equal(await page.$eval('[data-sidebar="off"]', (el) => el.ariaPressed), "true");
      await page.click("#btn-back");
      assert.equal(await focused(page), "btn-settings");
      await page.click("#btn-settings");
      await page.click("#btn-logout");
      await page.waitForFunction(() => document.activeElement.id === "btn-login");
      await page.click("#btn-login");
      await page.waitForSelector("#login-error", { visible: true });
      assert.equal(await text(page, "#live-alert"), "Login failed");
      assert.equal(await focused(page), "btn-login");
    });

    await scenario("コレクションの再試行を待つ間に移ったフォーカスを奪わない", async (page) => {
      await page.evaluate(() => { window.replies.getCollections = { error: "network" }; });
      await page.click("#btn-settings");
      await page.waitForSelector("#collection-tree .btn-secondary");
      await page.evaluate(() => {
        window.replies.getCollections = new Promise((resolve) => { window.replies.finishCollections = resolve; });
      });
      await page.click("#collection-tree .btn-secondary");
      await page.focus("#btn-back");
      await page.evaluate((collections) => window.replies.finishCollections({ collections }), COLLECTIONS);
      await page.waitForSelector("#collection-tree .collection-item");
      await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve); }));
      assert.equal(await focused(page), "btn-back");
    });

    await scenario("ログアウト前のコレクション取得が、ログインし直した画面を戻さない", async (page) => {
      await page.evaluate(() => {
        window.replies.getCollections = new Promise((resolve) => { window.replies.finishCollections = resolve; });
        window.replies.login = { ok: true };
      });
      await page.click("#btn-settings");
      await page.click("#btn-logout");
      await page.waitForSelector("#btn-login", { visible: true });
      await page.click("#btn-login");
      await page.waitForSelector("#screen-main", { visible: true });
      await page.evaluate(() => window.replies.finishCollections({ error: "unauthorized" }));
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
      assert.equal(await visible(page, "#screen-main"), true);
    });

    await scenario("裏の更新で描き直しても、行のフォーカスを保つ", async (page) => {
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.waitForFunction(() => document.querySelectorAll(".bookmark-item").length === 40);
      assert.match(await focused(page), /^Bookmark 02/);
    }, { bookmarksCache: { collectionId: 0, savedAt: 0, items: BOOKMARKS.slice(0, 5) } });

    await scenario("裏の更新が終わらなくても失敗しても、該当なしの文を出す", async (page) => {
      await page.keyboard.type("zzz");
      await page.waitForSelector("#empty-text", { visible: true });
      assert.equal(await text(page, "#live-status"), "No matching bookmarks");
      await page.evaluate(() => window.replies.finishRefresh({ error: "network" }));
      await page.waitForFunction(() => document.querySelector("#loading-indicator").hidden);
      assert.equal(await text(page, "#empty-text"), "No matching bookmarks");
      assert.equal(await visible(page, "#empty-text"), true);
    }, { bookmarksCache: { collectionId: 0, savedAt: 0, items: BOOKMARKS.slice(0, 5) } }, "pending");

    await scenario("空・該当なしの文は検索欄のすぐ下に出る", async (page) => {
      await page.keyboard.type("zzz");
      await page.waitForSelector("#empty-text", { visible: true });
      const gap = await page.evaluate(() => document.querySelector("#empty-text").getBoundingClientRect().top
        - document.querySelector(".search-bar").getBoundingClientRect().bottom);
      assert.ok(gap < 80, `gap: ${gap}`);
      assert.equal(await visible(page, "#btn-retry"), false);
      assert.equal(await text(page, "#live-status"), "No matching bookmarks");
    });
  } finally {
    await browser.close();
    removeSeededProfile(userDataDir);
  }
});
