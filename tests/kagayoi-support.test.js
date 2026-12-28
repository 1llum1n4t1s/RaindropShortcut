"use strict";

/**
 * お問い合わせ / 評価ボタンの組み込み確認。
 *
 * 部品の正本は Kagayoi.Support（public/assets/contact-form.js と
 * clients/chrome-extension/support-footer.js）で、この拡張には逐語コピーを同梱している。
 * ここでは「同梱漏れ」「読み込み順の崩れ」「product-id の書き間違い」を止める。
 * 部品そのものの挙動は Kagayoi.Support 側のテストが見る。
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const SETTINGS_HTML = "src/popup/popup.html";
const PRODUCT_ID = "raindrop-shortcut";

const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

test("設定画面へ共通のサポートフッターを組み込んでいる", () => {
  const html = read(SETTINGS_HTML);

  assert.match(html, new RegExp(`<kagayoi-support-footer[^>]+product-id="${PRODUCT_ID}"`));
  assert.match(html, /<kagayoi-support-footer[^>]+firefox-data-consent/);
  assert.match(html, /<script type="module" src="[^"]*shared\/kagayoi-support-popup\.js"><\/script>/);
  assert.match(html, /<script type="module" src="[^"]*shared\/kagayoi-support-footer\.js"><\/script>/);
  assert.ok(
    html.indexOf("kagayoi-support-popup.js") < html.indexOf("kagayoi-support-footer.js"),
    "フッターが参照する <kagayoi-contact-popup> を先に定義する",
  );
});

test("同梱した共通部品が正本の契約を満たす", () => {
  const check = spawnSync(process.execPath, [
    "--preserve-symlinks-main",
    path.join(ROOT, "node_modules/@kagayoi/support-extension/bin/kagayoi-support-sync.mjs"),
    "--check",
  ], { cwd: ROOT, encoding: "utf8" });
  assert.ifError(check.error);
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
});

const manifest = JSON.parse(read("manifest.json"));

const allowsSupportHost = (hosts = []) =>
  hosts.some((host) => host.includes("support.kagayoi.com") || host === "<all_urls>" || host === "https://*/*");

test("manifest が問い合わせ先ホストへの権限を持つ", () => {
  assert.ok(allowsSupportHost(manifest.host_permissions), "support.kagayoi.com のホスト権限が要る");
});

test("Firefox 版が問い合わせで送るデータを AMO へ申告している", () => {
  // 問い合わせフォームはメールアドレス（personallyIdentifyingInfo）と
  // 確認コード（authenticationInfo）を常に送る。問い合わせ本文
  // （personalCommunications）は送信直前に許可を求め、"none" は他の値と併記できない。
  const { required = [], optional = [] } = manifest.browser_specific_settings.gecko.data_collection_permissions;
  for (const category of ["personallyIdentifyingInfo", "authenticationInfo"]) {
    assert.ok(required.includes(category), `必須申告に ${category} が要る`);
  }
  assert.ok(optional.includes("personalCommunications"), "任意申告に personalCommunications が要る");
  assert.equal([...required, ...optional].includes("none"), false, '"none" は併記できない');
});
