"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const test = require("node:test");
const puppeteer = require("puppeteer");

const root = resolve(__dirname, "..");
const FRAME = "#raindrop-shortcut-sidebar";
const cacheOf = (collectionId, titles) => ({
  collectionId,
  savedAt: Date.now(),
  items: titles.map((title, index) => ({
    _id: index + 1, title, link: `${origin}/opened-${index + 1}`, domain: "example.com",
  })),
});
let origin;

/** 権限の確認画面は自動操作できないため、任意の権限を最初から許可した写しを読み込む。 */
function stageExtension(directory) {
  const result = spawnSync(process.execPath, [join(root, "scripts/stage-extension.js"), directory, "chrome"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const manifestPath = join(directory, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.host_permissions.push(...manifest.optional_host_permissions);
  delete manifest.optional_host_permissions;
  writeFileSync(manifestPath, JSON.stringify(manifest));
}

test("左端のアイコン列を実際の拡張機能で出し入れできる", { timeout: 90_000 }, async (t) => {
  const { createSeededProfile, removeSeededProfile } = await import("../scripts/chrome-profile-seed.mjs");
  const extension = mkdtempSync(join(tmpdir(), "raindrop-sidebar-ext-"));
  const userDataDir = createSeededProfile("raindrop-sidebar-test");
  const requested = [];
  const server = createServer((request, response) => {
    const headers = { "Content-Type": "text/html; charset=utf-8" };
    if (request.url === "/csp") headers["Content-Security-Policy"] = "default-src 'none'";
    if (request.url === "/coep") {
      headers["Cross-Origin-Embedder-Policy"] = "require-corp";
      headers["Cross-Origin-Opener-Policy"] = "same-origin";
    }
    // /slow は画像が終わらず、load まで進まない。
    if (request.url === "/pending.png") return;
    requested.push(request.url);
    if (request.url === "/redirect") return response.writeHead(302, { Location: "/internal" }).end();
    if (request.url === "/unsafe.svg") {
      return response.writeHead(200, { "Content-Type": "image/svg+xml" }).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path id="a" d="M0 0h8v8H0z"/><use href="#a"/></svg>');
    }
    if (request.url === "/icon.svg") {
      return response.writeHead(200, { "Content-Type": "image/svg+xml" }).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>');
    }
    const slow = request.url === "/slow" ? "<img src='/pending.png'>" : "";
    response.writeHead(200, headers).end((request.url === "/quirks" ? "" : "<!DOCTYPE html>") + "<html style='margin-left: 7px'><title>page</title>" + ({ "/with-icon": "<link rel=icon href=/icon.svg>", "/broken-icon": "<link rel=icon href=/unsafe.svg>" }[request.url] ?? "") + "<body>page" + slow + "</body></html>");
  });
  let browser;
  try {
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${server.address().port}`;
    stageExtension(extension);
    browser = await puppeteer.launch({
      executablePath: await puppeteer.executablePath(),
      userDataDir,
      headless: true,
      enableExtensions: [extension],
      // 偽のトークンを実サービスへ送らない。
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    });
    const target = await browser.waitForTarget((item) => item.type() === "service_worker" && item.url().endsWith("background.js"));
    const worker = await target.worker();
    const setStorage = (values) => worker.evaluate((data) => chrome.storage.local.set(data), values);
    const open = async (path) => {
      const page = await browser.newPage();
      await page.goto(origin + path);
      return page;
    };
    const sidebarOf = async (page) => {
      const handle = await page.waitForSelector(FRAME, { timeout: 5_000 });
      return handle.contentFrame();
    };
    const titlesIn = async (frame, count) => {
      await frame.waitForFunction((n) => document.querySelectorAll(".sidebar-item").length === n, { timeout: 5_000 }, count);
      return frame.$$eval(".sidebar-item", (buttons) => buttons.map((button) => button.title));
    };
    const marginOf = (page) => page.evaluate(() => document.documentElement.style.marginLeft);

    await setStorage({
      accessToken: "test", refreshToken: "test", tokenExpiry: Date.now() + 3_600_000,
      selectedCollection: { _id: 1, title: "一" }, bookmarksCache: cacheOf(1, ["あ", "い"]),
    });
    const page = await open("/");

    await t.test("無効の間は、サイトが埋め込んでも一覧を出さない", async () => {
      const embedding = await open("/");
      await embedding.evaluate((src) => {
        document.body.append(Object.assign(document.createElement("iframe"), { id: "embedded", src }));
      }, target.url().replace("background/background.js", "sidebar/sidebar.html"));
      const frame = await (await embedding.waitForSelector("#embedded")).contentFrame();
      await frame.waitForSelector("nav[aria-label]");
      assert.equal((await frame.$$(".sidebar-item")).length, 0);
      await embedding.close();
    });

    await t.test("設定で有効にすると、開いているページにも並ぶ", async () => {
      assert.equal(await page.$(FRAME), null);
      const popup = await browser.newPage();
      await popup.goto(target.url().replace("background/background.js", "popup/popup.html"));
      await popup.waitForSelector("#screen-main:not([hidden])");
      await popup.click("#btn-settings");
      await popup.click('[data-sidebar="on"]');
      await popup.waitForSelector('[data-sidebar="on"][aria-pressed="true"]');
      await popup.close();
      assert.deepEqual(await titlesIn(await sidebarOf(page), 2), ["あ", "い"]);
      assert.equal(await marginOf(page), "48px");
    });

    for (const path of ["/csp", "/coep"]) {
      await t.test(`制限の強いページにも並ぶ (${path})`, async () => {
        const strict = await open(path);
        assert.deepEqual(await titlesIn(await sidebarOf(strict), 2), ["あ", "い"]);
        await strict.close();
      });
    }

    await t.test("選んだコレクションが変わると並びも変わる", async () => {
      await setStorage({ selectedCollection: { _id: 2, title: "二" }, bookmarksCache: cacheOf(2, ["う"]) });
      assert.deepEqual(await titlesIn(await sidebarOf(page), 1), ["う"]);
    });

    await t.test("ページ側に消されても戻る", async () => {
      await page.evaluate((selector) => {
        document.querySelector(selector).remove();
        document.documentElement.removeAttribute("style");
      }, FRAME);
      assert.equal((await titlesIn(await sidebarOf(page), 1)).length, 1);
      assert.equal(await marginOf(page), "48px");
    });

    await t.test("ページが <html> ごと作り直されても戻る", async () => {
      await page.evaluate(() => {
        const html = document.createElement("html");
        html.style.marginLeft = "7px";
        html.append(document.createElement("body"));
        document.replaceChild(html, document.documentElement);
      });
      assert.equal((await titlesIn(await sidebarOf(page), 1)).length, 1);
      assert.equal(await marginOf(page), "48px");
    });

    await t.test("間を空けて何度も余白を消されても、列は残る", async () => {
      const kept = await page.evaluate(async (selector) => {
        for (let i = 0; i < 25; i++) {
          document.documentElement.setAttribute("style", "margin-left: 7px");
          await new Promise((done) => setTimeout(done, 100));
        }
        return document.querySelectorAll(selector).length;
      }, FRAME);
      assert.equal(kept, 1);
      await page.reload();
    });

    await t.test("画面を基準に置かれたメニューやヘッダーも、列に重ねない", async () => {
      const fixed = await open("/");
      await sidebarOf(fixed);
      await fixed.evaluate(() => {
        document.body.insertAdjacentHTML("beforeend", `<style>
          #app { position: absolute; top: 0; left: 0; right: 0; height: 100px }
          #bar { position: fixed; top: 0; left: 0; width: 100%; height: 40px; padding: 0 5px; box-sizing: border-box }
          #menu { position: fixed; top: 40px; bottom: 0; left: 0; width: 200px }
          #menu.closed { left: -200px }
          #wide { position: fixed; top: 100px; width: 100%; height: 30px }
          #far { position: fixed; top: 60px; left: 300px; width: 50px; height: 50px }
        </style><div id="app"><div id="bar">bar</div><div id="menu" style="margin-left: 0px">menu</div><div id="wide">wide</div></div><div id="far">far</div><div id="widget"></div>`);
        // Web Components の中に固定された要素。
        document.getElementById("widget").attachShadow({ mode: "open" }).innerHTML =
          '<div style="position: fixed; bottom: 0; left: 0; width: 100px; height: 60px">widget</div>';
      });
      const boxes = () => fixed.evaluate(() => ["app", "bar", "menu", "far"].map((id) => {
        const { left, right } = document.getElementById(id).getBoundingClientRect();
        return [left, right];
      }));
      await fixed.waitForFunction(() => document.getElementById("menu").getBoundingClientRect().left === 48, { timeout: 5_000 });
      const width = await fixed.evaluate(() => document.documentElement.clientWidth);
      const { right } = await fixed.$eval("#bar", (el) => el.getBoundingClientRect().toJSON());
      assert.equal(right, width);
      assert.deepEqual(await boxes(), [[48, width], [48, width], [48, 248], [300, 350]]);
      assert.equal(await fixed.$eval("#wide", (el) => el.getBoundingClientRect().right), width);
      const widgetLeft = () => fixed.$eval("#widget", (el) => el.shadowRoot.firstElementChild.getBoundingClientRect().left);
      assert.equal(await widgetLeft(), 48);
      // 閉じたメニューは、列の後ろに収まる。
      await fixed.$eval("#menu", (el) => el.classList.add("closed"));
      assert.deepEqual((await boxes())[2], [-152, 48]);
      await fixed.$eval("#menu", (el) => el.classList.remove("closed"));
      await setStorage({ sidebarEnabled: false });
      await fixed.waitForSelector(FRAME, { hidden: true, timeout: 5_000 });
      assert.deepEqual(await boxes(), [[0, width], [0, width], [0, 200], [300, 350]]);
      assert.equal(await fixed.$eval("#menu", (el) => el.style.cssText), "margin-left: 0px;");
      assert.equal(await widgetLeft(), 0);
      await setStorage({ sidebarEnabled: true });
      await sidebarOf(fixed);
      await fixed.waitForFunction(() => document.getElementById("menu").getBoundingClientRect().left === 48, { timeout: 5_000 });

      // ページ側が余白や幅を変えても追従する。
      await fixed.evaluate(() => document.body.insertAdjacentHTML("beforeend", `<style>
        #drawer { position: fixed; top: 200px; left: 0; width: 200px; height: 60px; margin-left: 0; transition: margin-left 600ms }
        #drawer.closed { margin-left: -200px }
        #centered { position: fixed; top: 280px; left: 0; right: 0; width: 100%; max-width: 700px; margin: 0 auto; height: 30px }
        #translated { position: fixed; top: 320px; left: 50%; width: 100%; transform: translateX(-50%); height: 30px }
        #tip { position: fixed; top: 360px; left: 0; width: 50px; height: 30px }
      </style><div id="drawer" class="closed"></div><div id="centered"></div><div id="translated"></div><div id="tip"></div>`));
      const leftIs = (id, left) => fixed.waitForFunction((name, expected) =>
        Math.abs(document.getElementById(name).getBoundingClientRect().left - expected) < 0.6, { timeout: 5_000 }, id, left);
      await fixed.$eval("#drawer", (el) => el.classList.remove("closed"));
      await leftIs("drawer", 48);
      await fixed.$eval("#drawer", (el) => el.classList.add("closed"));
      await leftIs("drawer", -152);
      await fixed.$eval("#drawer", (el) => el.classList.remove("closed"));
      await leftIs("drawer", 48);
      await leftIs("translated", 48);
      assert.equal(await fixed.$eval("#translated", (el) => el.getBoundingClientRect().right), width);
      await leftIs("tip", 48);
      await fixed.$eval("#tip", (el) => { el.style.transform = "translateX(300px)"; });
      await leftIs("tip", 300);
      await fixed.setViewport({ width: 720, height: 600 });
      await leftIs("centered", 48);
      await fixed.setViewport({ width: 1200, height: 600 });
      await leftIs("centered", 250);
      await fixed.setViewport({ width: 800, height: 600 });
      await leftIs("bar", 48);

      // ページがアニメーションを取り消しても、ずらし直す。
      await fixed.$eval("#menu", (el) => { for (const animation of el.getAnimations()) animation.cancel(); el.classList.add("again"); });
      await leftIs("menu", 48);
      // 右端を基準に置いた要素も動かし、動かせない要素は幅を縮めずそのままにする。
      await fixed.evaluate(() => document.body.insertAdjacentHTML("beforeend", `<style>@keyframes late { from { visibility: hidden } to { visibility: visible } }</style>
        <div id="right" style="position: fixed; top: 400px; right: 580px; width: 200px; height: 30px"></div>
        <div id="locked" style="position: fixed; top: 440px; left: 0; width: 100%; height: 30px; margin: 0 !important"></div>
        <div id="late" style="position: fixed; top: 480px; left: 0; width: 50px; height: 30px; animation: late 700ms step-end both"></div>`));
      await leftIs("right", 68);
      await leftIs("late", 48);
      assert.deepEqual(await fixed.$eval("#locked", (el) => [el.getBoundingClientRect().left, el.getBoundingClientRect().right]), [0, 800]);

      // 印刷・要素の全画面・拡張の更新でも、ずれを残さない。
      assert.equal(await fixed.evaluate(() => {
        window.dispatchEvent(new Event("beforeprint"));
        const { left } = document.getElementById("menu").getBoundingClientRect();
        window.dispatchEvent(new Event("afterprint"));
        return left;
      }), 0);
      await leftIs("menu", 48);
      await fixed.bringToFront();
      await fixed.$eval("#app", (el) => el.requestFullscreen());
      await leftIs("menu", 0);
      await fixed.evaluate(() => document.exitFullscreen());
      await leftIs("menu", 48);
      await fixed.evaluate(() => { document.body.style.cssText = "position: fixed; left: 0; width: 100%; margin: 0"; });
      await fixed.waitForFunction(() => document.body.getBoundingClientRect().left === 48, { timeout: 5_000 });
      await setStorage({ sidebarEnabled: false });
      await fixed.waitForSelector(FRAME, { hidden: true, timeout: 5_000 });
      assert.deepEqual(await fixed.evaluate(() => [document.body.getBoundingClientRect().left, document.getAnimations().filter(({ id }) => id !== "").length]), [0, 0]);
      await setStorage({ sidebarEnabled: true });
      await sidebarOf(fixed);
      await fixed.close();

      // 互換モードのページでも、全幅のヘッダーが右へはみ出さない。
      const quirks = await open("/quirks");
      await sidebarOf(quirks);
      assert.equal(await quirks.evaluate(() => document.compatMode), "BackCompat");
      await quirks.evaluate(() => document.body.insertAdjacentHTML("beforeend", '<div id="bar" style="position: fixed; top: 0; left: 0; width: 100%; height: 40px"></div>'));
      await quirks.waitForFunction(() => {
        const { left, right } = document.getElementById("bar").getBoundingClientRect();
        return left === 48 && right === document.body.clientWidth;
      }, { timeout: 5_000 });
      await quirks.close();
      await page.bringToFront();
      await sidebarOf(page);
    });

    await t.test("件数が多いときは少しずつ並べ、End で末尾まで届く", async () => {
      await setStorage({ bookmarksCache: cacheOf(2, Array.from({ length: 450 }, (_, i) => `項目${i}`)) });
      const frame = await sidebarOf(page);
      const hints = (up, down) => frame.waitForFunction((expected) => expected === ["up", "down"]
        .map((side) => document.querySelector(`#scroll-${side}`)).map((button) => !button.hidden && !button.disabled).join(), { timeout: 5_000 }, `${up},${down}`);
      await titlesIn(frame, 100);
      await hints(false, true);
      await frame.click("#scroll-down");
      await hints(true, true);
      await frame.click("#scroll-up");
      await hints(false, true);
      await frame.focus(".sidebar-item");
      await page.keyboard.press("End");
      assert.equal(await frame.evaluate(() => document.activeElement.title), "項目449");
      await hints(true, false);
      await setStorage({ bookmarksCache: cacheOf(2, ["一件"]) });
      await hints(false, false);
    });

    await t.test("Google の画像が小さいサイトだけ、本体の大きいアイコンに替え、結果を覚える", async () => {
      // 転送先が社内のホストでも通信しないよう、転送は追わない。
      assert.equal(await worker.evaluate((url) => fetchSiteIcon(url).catch(() => "failed"), `${origin}/redirect`), "failed");
      assert.ok(requested.includes("/redirect") && !requested.includes("/internal"));
      await worker.evaluate(() => {
        self.iconRequests = [];
        self.realFetch = self.fetch;
        self.fetch = async (url) => {
          self.iconRequests.push(url);
          if (!url.includes("sharp")) return new Response("", { status: 404 });
          const canvas = new OffscreenCanvas(120, 120);
          canvas.getContext("2d").fillRect(0, 0, 120, 120);
          return new Response(await canvas.convertToBlob());
        };
      });
      const domains = ["sharp.example.com", "none.example.com", "large.example.com", "192.168.0.1", "nas.local"];
      const cache = cacheOf(2, domains);
      cache.items.forEach((item, index) => { item.domain = domains[index]; });
      const iconPage = await browser.newPage();
      await iconPage.setRequestInterception(true);
      iconPage.on("request", (request) => {
        if (!request.url().includes("/s2/favicons")) return request.continue();
        const size = request.url().includes("large") ? 64 : 16;
        return request.respond({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"/>` });
      });
      await setStorage({ bookmarksCache: cache });
      for (let visit = 0; visit < 2; visit++) {
        await iconPage.goto(`${origin}/`);
        const frame = await sidebarOf(iconPage);
        await frame.waitForFunction(() => document.querySelector("img")?.src.startsWith("data:") && document.querySelector("img").naturalWidth === 64, { timeout: 5_000 });
        await iconPage.waitForNetworkIdle();
        assert.deepEqual(await frame.$$eval("img", (images) => images.map((image) => image.src.startsWith("data:"))), [true, false, false, false, false]);
      }
      assert.deepEqual(await worker.evaluate(() => self.iconRequests.sort()), [
        "https://none.example.com/apple-touch-icon.png", "https://sharp.example.com/apple-touch-icon.png",
      ]);
      await iconPage.close();
    });

    await t.test("アイコンを取れなかったサイトは、そのサイトを開いたときのアイコンに替わる", async () => {
      await setStorage({ bookmarksCache: { ...cacheOf(2, [...Array.from({ length: 150 }, (_, i) => `${i}`), "社内"]) } });
      await worker.evaluate(async () => {
        const { bookmarksCache } = await chrome.storage.local.get("bookmarksCache");
        bookmarksCache.items.forEach((item, index) => { item.domain = index < 150 ? `none${index}.example.com` : "127.0.0.1"; });
        await chrome.storage.local.set({ bookmarksCache });
        self.fetch = self.realFetch;
      });
      const visited = await open("/with-icon");
      await sidebarOf(visited);
      const saved = await worker.evaluate(async () => {
        for (let i = 0; i < 100; i++) {
          const response = await caches.match("https://127.0.0.1/apple-touch-icon.png");
          if (response) return (await response.json()).icon;
          await new Promise((done) => setTimeout(done, 50));
        }
        return "";
      });
      assert.match(saved, /^data:image\/svg/);
      // 描画が終わらなくなる SVG は受け取らず、横長の画像は縦横比を保つ。
      const checked = await worker.evaluate(async () => {
        const wide = new OffscreenCanvas(64, 16);
        wide.getContext("2d").fillRect(0, 0, 64, 16);
        const shrunk = await createImageBitmap(await (await fetch(await shrinkIcon(await createImageBitmap(wide)))).blob());
        const canvas = new OffscreenCanvas(64, 64);
        const context = canvas.getContext("2d");
        context.drawImage(shrunk, 0, 0);
        const incognito = await getSiteIcon("private.example.com", { id: 1, url: "https://private.example.com/", incognito: true });
        const accepted = [
          '<use href="#a"/>',
          '<rect style="background:url(data:image/svg+xml;base64,AAAA)"/>',
          '<rect style="background:url(&#100;ata:x)"/>',
          "<style>svg{background:url(//a.test/a.svg)}</style>",
          `<rect style="filter:${"drop-shadow(0 0 9px red) ".repeat(50)}"/>`,
          `${"<g>".repeat(400)}${"</g>".repeat(400)}`,
          '<g opacity=".9"/>',
          '<rect width="1" <use/>',
          '<linearGradient id="a"/><path fill="url(#a)"/>',
        ].map((body) => toSafeSvgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`) !== "");
        return [
          accepted.join(),
          context.getImageData(32, 2, 1, 1).data[3], context.getImageData(32, 32, 1, 1).data[3],
          incognito, Boolean(await caches.match("https://private.example.com/apple-touch-icon.png")),
        ];
      });
      assert.deepEqual(checked, ["false,false,false,false,false,false,false,false,true", 0, 255, "", false]);
      await visited.close();
      await worker.evaluate(async () => {
        const { bookmarksCache } = await chrome.storage.local.get("bookmarksCache");
        await chrome.storage.local.set({ bookmarksCache: { ...bookmarksCache, items: bookmarksCache.items.slice(-1) } });
      });
      const frame = await sidebarOf(page);
      await frame.waitForFunction(() => document.querySelectorAll(".sidebar-item").length === 1 && document.querySelector("img")?.src.startsWith("data:image/svg"), { timeout: 10_000 });
    });

    await t.test("保存済みのアイコンは、サイトを開いたときに1日1回まで取り直す", async () => {
      const key = "https://127.0.0.1/apple-touch-icon.png";
      const old = "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>');
      const seed = (daysAgo) => worker.evaluate(async (url, icon, day) => {
        const cache = await caches.open("site-icons");
        await cache.put(url, Response.json({ icon, source: "page", savedDay: day, checkedDay: day }));
      }, key, old, Math.floor(Date.now() / 86_400_000) - daysAgo);
      const read = () => worker.evaluate(async (url) => (await caches.match(url)).json(), key);
      const showsOld = (icon) => document.querySelector("img")?.src === icon;

      // 前の形式の記録が残っていても、読み飛ばして取り直す。
      await worker.evaluate(async (url) => (await caches.open("site-icons")).put(url, new Response("data:old")), key);
      assert.equal(await worker.evaluate((url) => readSavedIcon(url), key), null);

      await seed(0);
      let visited = await open("/with-icon");
      await (await sidebarOf(visited)).waitForFunction(showsOld, { timeout: 5_000 }, old);
      await new Promise((done) => setTimeout(done, 500));
      assert.equal((await read()).icon, old);
      await visited.close();

      await seed(1);
      visited = await open("/with-icon");
      await (await sidebarOf(visited)).waitForFunction((icon) => {
        const src = document.querySelector("img")?.src;
        return src?.startsWith("data:image/svg") && src !== icon;
      }, { timeout: 5_000 }, old);
      assert.notEqual((await read()).icon, old);
      await visited.close();

      // 取れなければ今のアイコンを残し、その日はもう取りに行かない。
      await seed(1);
      visited = await open("/broken-icon");
      await (await sidebarOf(visited)).waitForFunction(showsOld, { timeout: 5_000 }, old);
      const kept = await worker.evaluate(async (url) => {
        for (let i = 0; i < 100; i++) {
          const saved = await (await caches.match(url)).json();
          if (saved.checkedDay > saved.savedDay) return saved.icon;
          await new Promise((done) => setTimeout(done, 50));
        }
        return null;
      }, key);
      assert.equal(kept, old);
      await visited.close();
    });

    await t.test("起動時に、スクリプトの登録より先に読み込まれていたページにも並ぶ", async () => {
      await worker.evaluate(() => chrome.scripting.unregisterContentScripts());
      const restored = await open("/");
      assert.equal(await restored.$(FRAME), null);
      await page.$eval(FRAME, (frame) => { frame.dataset.kept = "true"; });
      await worker.evaluate(async () => {
        await chrome.storage.session.clear();
        await fillSidebarsAtSessionStart();
      });
      await sidebarOf(restored);
      assert.ok(await page.$(`${FRAME}[data-kept]`));
      await restored.close();

      // 返事の遅いページを待つ間にログアウトしたら、列を入れない。
      await worker.evaluate(() => chrome.scripting.unregisterContentScripts());
      const busy = await open("/");
      const blocked = busy.evaluate(() => { const end = Date.now() + 1_500; while (Date.now() < end); });
      await worker.evaluate(async () => {
        await syncSidebar(true);
        await chrome.storage.local.remove("accessToken");
      });
      await blocked;
      await new Promise((done) => setTimeout(done, 500));
      assert.equal(await busy.$(FRAME), null);
      assert.equal(await marginOf(busy), "7px");
      await busy.close();
      await setStorage({ accessToken: "test" });
      await sidebarOf(page);
    });

    await t.test("アイコンを押すと、開き方の設定に従って開く", async () => {
      await setStorage({ bookmarksCache: cacheOf(2, ["え"]) });
      const frame = await sidebarOf(page);
      await titlesIn(frame, 1);
      const opened = browser.waitForTarget((item) => item.type() === "page" && item.url() === `${origin}/opened-1`, { timeout: 5_000 });
      await frame.click(".sidebar-item");
      await (await (await opened).page()).close();

      await setStorage({ linkOpenMode: "current" });
      await page.bringToFront();
      await Promise.all([page.waitForNavigation({ timeout: 5_000 }), frame.click(".sidebar-item")]);
      assert.equal(page.url(), `${origin}/opened-1`);
    });

    await t.test("content script からはトークンを読めない", async () => {
      const readable = await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: async () => {
            try {
              return Object.keys(await chrome.storage.local.get("accessToken"));
            } catch {
              return [];
            }
          },
        });
        return result;
      });
      assert.deepEqual(readable, []);
    });

    await t.test("無効にすると開いているページから消え、余白も元に戻る", async () => {
      await sidebarOf(page);
      await setStorage({ sidebarEnabled: false });
      await page.waitForSelector(FRAME, { hidden: true, timeout: 5_000 });
      assert.equal(await marginOf(page), "7px");
      await worker.evaluate(async () => {
        while (await caches.has("site-icons")) await new Promise((done) => setTimeout(done, 20));
      });
      assert.deepEqual(await worker.evaluate(async () => [await getSiteIcon("sharp.example.com"), await caches.has("site-icons")]), ["", false]);
      await page.reload();
      assert.equal(await page.$(FRAME), null);
    });

    await t.test("ログアウトすると消え、ログインし直すと戻る", async () => {
      await setStorage({ sidebarEnabled: true });
      await sidebarOf(page);
      await worker.evaluate(() => chrome.storage.local.remove("accessToken"));
      await page.waitForSelector(FRAME, { hidden: true, timeout: 5_000 });
      await setStorage({ accessToken: "test" });
      await sidebarOf(page);
    });

    await t.test("拡張の更新後も列は1つで、無効にすると余白まで元に戻る", async () => {
      await page.$eval(FRAME, (frame) => { frame.dataset.old = "true"; });
      await page.evaluate(() => document.body.insertAdjacentHTML("beforeend",
        '<div id="fixed-bar" style="position: fixed; top: 0; left: 0; width: 100px; height: 60px"></div>'));
      const barAt = (left) => page.waitForFunction((expected) =>
        document.getElementById("fixed-bar").getBoundingClientRect().left === expected, { timeout: 5_000, polling: 100 }, left);
      await barAt(48);
      // 余白だけ付いて列がまだ無い、読み込み中のページも引き継ぐ。
      const loading = await browser.newPage();
      await loading.goto(`${origin}/slow`, { waitUntil: "domcontentloaded" });
      assert.equal(await marginOf(loading), "48px");
      assert.equal(await loading.$(FRAME), null);
      await page.bringToFront();
      const manifestPath = join(extension, "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: "99.0.0" }));
      await browser.installExtension(extension);
      await page.waitForSelector(`${FRAME}:not([data-old])`, { timeout: 10_000 });
      const printed = await page.evaluate((selector) => {
        window.dispatchEvent(new Event("beforeprint"));
        const during = document.querySelectorAll(selector).length;
        window.dispatchEvent(new Event("afterprint"));
        return [during, document.querySelectorAll(selector).length];
      }, FRAME);
      assert.deepEqual(printed, [0, 1]);
      await barAt(48);
      const popup = await browser.newPage();
      await popup.goto(target.url().replace("background/background.js", "popup/popup.html"));
      await popup.evaluate(() => chrome.storage.local.set({ sidebarEnabled: false }));
      for (const target of [page, loading]) {
        // 裏に回ったタブは描画されず、描画のたびに確かめる既定の待ち方では気付けない。
        await target.waitForFunction(() => document.documentElement.style.marginLeft === "7px", { timeout: 5_000, polling: 100 });
        assert.equal(await target.$(FRAME), null);
      }
      await barAt(0);
    });
  } finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
    removeSeededProfile(userDataDir);
    rmSync(extension, { recursive: true, force: true });
  }
});
