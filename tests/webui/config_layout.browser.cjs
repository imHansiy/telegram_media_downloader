/*
 * Independent configuration-layout regression against the CURRENT built UI.
 * No Python/ffmpeg, authentication, real accounts, media or production server.
 * The only server is an anonymous, synthetic 127.0.0.1:random-port fixture.
 *
 * node tests/webui/config_layout.browser.cjs
 * node tests/webui/config_layout.browser.cjs --mode ready --viewport short --theme light
 * node tests/webui/config_layout.browser.cjs --report
 *
 * Default: Playwright's bundled headless Chromium, NOT an installed Edge channel.
 * Optional TEST_BROWSER_CHANNEL selects a channel explicitly.
 * CONFIG_UI_ROOT selects an isolated built UI instead of module/static/newui.
 * --report or CONFIG_LAYOUT_REPORT opts into a new JSON report beneath .cache.
 * Existing reports/screenshots are never overwritten.
 * Mobile contexts emulate the viewport/touch device; "keyboard" is a reduced-height
 * proxy, not a claim to reproduce a physical operating-system soft keyboard.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { chromium } = require("playwright");
const { expect } = require("playwright/test");

const project = path.resolve(__dirname, "../..");
const assetRoot = path.resolve(project, process.env.CONFIG_UI_ROOT || "module/static/newui");
const viewports = {
  desktop: { width: 1440, height: 900, mobile: false },
  short: { width: 1024, height: 480, mobile: false },
  mobile: { width: 390, height: 844, mobile: true },
  tiny: { width: 320, height: 568, mobile: true },
  landscape: { width: 844, height: 390, mobile: true },
  keyboard: { width: 390, height: 360, mobile: true },
};
const sections = [
  { id: "storage", name: "云盘连接" },
  { id: "rules", name: "下载规则" },
  { id: "analysis", name: "资源分析" },
  { id: "notifications", name: "通知" },
];
const modelBest = {
  provider: "modelbest",
  apiBase: "https://api.modelbest.ai/v1",
  docsUrl: "https://platform.modelbest.ai/console/docs/api/multimodal",
  visionModels: ["MiniCPM-V-4.7-35B-A3B", "MiniCPM-V-4.7-1B"],
  textModels: ["MiniCPM5-2B", "MiniCPM5-1B"],
};
const serverKeyProbe = "fixture-server-key-never-echo";
const enteredKeyProbe = "fixture-new-modelbest-key";
const clone = (value) => JSON.parse(JSON.stringify(value));
function reportDestination(value) {
  const destination = path.resolve(project, value);
  assert.ok(destination.startsWith(path.join(project, ".cache") + path.sep) && destination.endsWith(".json"), "Reports must select a JSON file beneath the project's .cache directory");
  return destination;
}
const options = { modes: ["ready", "readonly"], themes: ["dark", "light"], viewportNames: ["desktop", "short", "mobile", "tiny"], sectionIds: sections.map((section) => section.id), report: process.env.CONFIG_LAYOUT_REPORT ? reportDestination(process.env.CONFIG_LAYOUT_REPORT) : null };
function parseOptions() {
  const args = process.argv.slice(2);
  const select = (value, allowed, flag) => {
    const names = value.split(",");
    assert.ok(names.length && names.every((name) => allowed.includes(name)), `${flag}: expected ${allowed.join(",")}`);
    return names;
  };
  for (let index = 0; index < args.length; index++) {
    const [flag, inline] = args[index].split("=", 2);
    if (flag === "--help") {
      console.log("Usage: node tests/webui/config_layout.browser.cjs [--mode ready,readonly] [--theme dark,light] [--viewport desktop,short,mobile,tiny,landscape,keyboard] [--section storage,rules,analysis,notifications] [--report[=.cache/config-layout-report.json]]");
      return false;
    }
    if (flag === "--report") {
      options.report = reportDestination(inline || process.env.CONFIG_LAYOUT_REPORT || ".cache/config-layout-report.json");
      continue;
    }
    const value = inline ?? args[++index];
    assert.ok(value, `${flag}: missing value`);
    if (flag === "--mode") options.modes = select(value, ["ready", "readonly"], flag);
    else if (flag === "--theme") options.themes = select(value, ["dark", "light"], flag);
    else if (flag === "--viewport") options.viewportNames = select(value, Object.keys(viewports), flag);
    else if (flag === "--section") options.sectionIds = select(value, sections.map((section) => section.id), flag);
    else throw new Error(`Unknown option: ${flag}`);
  }
  if (options.report) assert.ok(!fs.existsSync(options.report), "Select a fresh report path; existing files are preserved");
  return true;
}

function fixtureConfig() {
  return {
    upload_drive: { enable_upload_file: true, upload_adapter: "webdav", webdav_url: "https://fixture.invalid/dav", webdav_username: "fixture-ui", webdav_password: "", remote_dir: "/fixture-ui" },
    media_types: ["photo", "video", "document", "audio", "voice"],
    file_path_prefix: ["chat_title", "media_type"],
    generate_video_covers: true,
    bot_download_access_mode: "self", allowed_user_ids: [],
    bot_startup_notification_mode: "status_chat", bot_status_chat_id: "-1000000000000",
    video_classifier: { enable: false, provider: modelBest.provider, api_base: modelBest.apiBase, api_key: "", api_key_configured: true, model: modelBest.visionModels[0], text_model: modelBest.textModels[0], max_frames: 6, narrative_frames: 24, timeout: 60, max_file_size_mb: 1024, min_confidence: 0.65, resource_types: ["video", "image", "audio", "document", "archive", "software"], transcribe: false, share_source_text: false, use_subtitles: false, max_audio_seconds: 180, organize_folders: true },
  };
}
const anonymousAccount = { accounts: [], account: null, session_exists: false };
function createFixtureServer(html) {
  const states = new Map();
  const streams = new Set();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const state = states.get(request.headers["x-config-layout-case"]);
    const json = (value, status = 200) => {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      response.end(JSON.stringify(value));
    };
    if (url.pathname === "/favicon.ico") { response.writeHead(204); response.end(); return; }
    if (!state) { json({ success: false, message: "Missing anonymous fixture case" }, 400); return; }
    const payload = () => ({ success: true, version: "config-layout-fixture", config: state.config, account: anonymousAccount });
    const body = (handler) => {
      let text = "";
      request.on("data", (chunk) => {
        text += chunk;
        if (text.length > 65536) request.destroy();
      });
      request.on("end", () => {
        try { handler(JSON.parse(text || "{}")); }
        catch { json({ success: false, message: "Invalid fixture JSON" }, 400); }
      });
    };
    if (url.pathname === "/api/bootstrap" && request.method === "GET") {
      state.bootstrapRequests++;
      json(state.mode === "readonly" ? { success: false, message: "Synthetic bootstrap unavailable" } : payload(), state.mode === "readonly" ? 503 : 200);
      return;
    }
    if (url.pathname === "/api/account/status" && request.method === "GET") { json({ success: true, ...anonymousAccount }); return; }
    if (url.pathname === "/stream" && request.method === "GET") {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      response.write(`data: ${JSON.stringify({ type: "update", tasks: [], history: [] })}\n\n`);
      streams.add(response);
      request.on("close", () => streams.delete(response));
      return;
    }
    if (url.pathname === "/api/config" && request.method === "POST") {
      body((data) => {
        state.saveRequests++;
        if (state.mode === "readonly") { json({ success: false, message: "Read-only fixture" }, 503); return; }
        if (!data.config || typeof data.config !== "object") { json({ success: false, message: "Missing fixture configuration" }, 400); return; }
        state.configPosts.push(clone(data.config));
        state.config = clone(data.config);
        const vc = state.config.video_classifier;
        vc.api_key_configured = vc.api_key_configured === true || Boolean(vc.api_key);
        vc.api_key = ""; // Public responses expose status only, including a newly saved synthetic key.
        json({ success: true, status: "success", message: "Fixture configuration saved", config: state.config });
      });
      return;
    }
    if (url.pathname === "/test_webdav" && request.method === "POST") {
      body(() => { state.connectionRequests++; json({ success: true, message: "匿名 fixture 连接测试通过" }); });
      return;
    }
    if (url.pathname === "/config" || url.pathname === "/") {
      // Stale embedded data is a synthetic isolation probe; the API itself stays public/key-empty.
      // It remains present even when API verification is 503, to exercise the read-only matrix.
      const embedded = clone(payload());
      embedded.config.video_classifier.api_key = serverKeyProbe;
      embedded.config.video_classifier.transcribe = true;
      embedded.config.video_classifier.reasoning_effort = "fixture-legacy-effort";
      const safePayload = JSON.stringify(embedded).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
      const injected = html.replace("</head>", `<script id="app-bootstrap" type="application/json">${safePayload}</script></head>`);
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      response.end(injected);
      return;
    }
    if (url.pathname.startsWith("/static/newui/")) {
      let relative;
      try { relative = decodeURIComponent(url.pathname.slice("/static/newui/".length)); }
      catch { json({ success: false }, 400); return; }
      const file = path.resolve(assetRoot, relative);
      if (!file.startsWith(assetRoot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { json({ success: false }, 404); return; }
      response.writeHead(200, { "Content-Type": file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "application/octet-stream", "Cache-Control": "no-store" });
      fs.createReadStream(file).pipe(response);
      return;
    }
    state.unexpectedRequests.push(`${request.method} ${url.pathname}`);
    json({ success: false, message: "Unexpected anonymous fixture endpoint" }, 404);
  });
  return { server, states, async close() { for (const stream of streams) stream.end(); server.closeAllConnections(); if (server.listening) await new Promise((resolve) => server.close(resolve)); } };
}

async function readGeometry(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return Object.fromEntries(["x", "y", "top", "bottom", "left", "right", "width", "height"].map((key) => [key, Math.round(box[key] * 100) / 100]));
    };
    const form = document.getElementById("form-config-settings");
    const main = form?.querySelector(".settings-main");
    const scroller = form?.querySelector(".settings-scroll");
    const savebar = form?.querySelector(".settings-savebar");
    const ancestors = [];
    for (let element = form; element && ancestors.length < 7; element = element.parentElement) {
      const css = getComputedStyle(element);
      ancestors.push({ tag: element.tagName, id: element.id, className: element.className, rect: rect(element), display: css.display, height: css.height, minHeight: css.minHeight, overflowY: css.overflowY, disabled: element.matches(":disabled") });
    }
    return {
      viewport: { width: innerWidth, height: innerHeight },
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, top: document.scrollingElement.scrollTop },
      body: { width: document.body.scrollWidth, height: document.body.scrollHeight, top: document.body.scrollTop },
      workspace: rect(document.getElementById("workspace")), form: rect(form), main: rect(main),
      navigation: rect(form?.querySelector(".settings-navigation")), header: rect(form?.querySelector(".workspace-page-header")), savebar: rect(savebar),
      scroll: scroller ? { ...rect(scroller), clientHeight: scroller.clientHeight, scrollHeight: scroller.scrollHeight, topOffset: scroller.scrollTop, overflowY: getComputedStyle(scroller).overflowY } : null,
      mainBackground: main ? getComputedStyle(main).backgroundColor : null,
      savebarBackground: savebar ? getComputedStyle(savebar).backgroundColor : null,
      light: document.documentElement.classList.contains("light-mode"), colorScheme: getComputedStyle(document.documentElement).colorScheme,
      activeSections: Array.from(form?.querySelectorAll("section[data-section]:not([hidden])") || [], (element) => element.dataset.section),
      ancestors,
    };
  });
}
function check(row, code, condition, detail) {
  row.checks.push({ code, ok: Boolean(condition), ...(condition || !detail ? {} : { detail }) });
  return Boolean(condition);
}
function layoutChecks(row, geometry) {
  const g = geometry;
  if (!check(row, "LAYOUT_ELEMENTS_EXIST", g.workspace && g.form && g.main && g.scroll && g.savebar && g.header)) return;
  const inside = (box) => box.left >= -1 && box.right <= g.viewport.width + 1 && box.top >= -1 && box.bottom <= g.viewport.height + 1;
  check(row, "BODY_CONTAINED", g.document.width <= g.viewport.width + 1 && g.document.height <= g.viewport.height + 1 && g.body.width <= g.viewport.width + 1 && g.body.height <= g.viewport.height + 1, "Only the inner settings viewport may overflow, not html/body");
  check(row, "FORM_FILLS_WORKSPACE", Math.abs(g.form.bottom - g.workspace.bottom) <= 2 && Math.abs(g.main.bottom - g.workspace.bottom) <= 2, "A positive height must propagate through the wrapper/fieldset to the settings form; no blank strip below it");
  check(row, "CONTENT_VIEWPORT_POSITIVE", g.scroll.clientHeight > 0 && g.scroll.height > 0, "The visible settings scroller must have a positive, bounded viewport");
  check(row, "SCROLLER_INTERNAL", ["auto", "scroll"].includes(g.scroll.overflowY));
  check(row, "SCROLLER_CLIPPED_TO_WORKSPACE", inside(g.scroll) && g.scroll.top >= g.header.bottom - 1 && g.scroll.bottom <= g.savebar.top + 1, "Content must stay between the section header and persistent save bar");
  check(row, "SAVE_BAR_VISIBLE", inside(g.savebar) && Math.abs(g.savebar.bottom - g.workspace.bottom) <= 2, "The persistent save bar must reach the workspace bottom in every section");
  check(row, "THEME_SURFACES", g.mainBackground === g.savebarBackground && !["transparent", "rgba(0, 0, 0, 0)"].includes(g.mainBackground));
  check(row, "THEME_APPLIED", g.light === (row.theme === "light") && g.colorScheme === row.theme);
  check(row, "ONE_ACTIVE_SECTION", g.activeSections.length === 1 && g.activeSections[0] === row.section);
}
async function clipBox(locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    let left = Math.max(0, box.left), right = Math.min(innerWidth, box.right);
    let top = Math.max(0, box.top), bottom = Math.min(innerHeight, box.bottom);
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent), rect = parent.getBoundingClientRect();
      if (["auto", "scroll", "hidden", "clip"].includes(css.overflowX)) { left = Math.max(left, rect.left); right = Math.min(right, rect.right); }
      if (["auto", "scroll", "hidden", "clip"].includes(css.overflowY)) { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom); }
    }
    return { left, right, top, bottom, width: right - left, height: bottom - top, centerX: (box.left + box.right) / 2, centerY: (box.top + box.bottom) / 2 };
  });
}
async function hitPoint(locator, useCenter = false) {
  const box = await clipBox(locator);
  assert.ok(box.width >= 2 && box.height >= 2, "Target has no visible, unclipped pointer area");
  const x = useCenter ? box.centerX : (box.left + box.right) / 2;
  const y = useCenter ? box.centerY : (box.top + box.bottom) / 2;
  assert.ok(x > box.left && x < box.right && y > box.top && y < box.bottom, "Target center is clipped or outside the viewport");
  const hit = await locator.evaluate((element, point) => {
    const actual = document.elementFromPoint(point.x, point.y);
    return { ok: Boolean(actual && (actual === element || element.contains(actual))), actual: actual ? `${actual.tagName}.${actual.className}` : null };
  }, { x, y });
  assert.ok(hit.ok, `elementFromPoint reaches ${hit.actual || "nothing"}, not the intended target`);
  return { x, y };
}
async function scrollMetrics(scroller) {
  return scroller.evaluate((element) => ({ top: element.scrollTop, max: Math.max(0, element.scrollHeight - element.clientHeight), height: element.clientHeight }));
}
async function waitForScrollSettled(scroller) {
  await scroller.evaluate((element) => new Promise((resolve, reject) => {
    let previous = element.scrollTop, changedAt = performance.now();
    const deadline = changedAt + 2000;
    const sample = () => {
      const now = performance.now(), current = element.scrollTop;
      if (Math.abs(current - previous) > 0.1) { previous = current; changedAt = now; }
      if (now - changedAt >= 100) { resolve(); return; }
      if (now >= deadline) { reject(new Error("Inner wheel scrolling did not settle")); return; }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
}
async function wheelStep(page, scroller, delta) {
  const point = await hitPoint(scroller);
  const before = await scrollMetrics(scroller);
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, delta);
  if (delta > 0) await expect.poll(async () => (await scrollMetrics(scroller)).top, { timeout: 1500, intervals: [16, 32, 64, 100] }).toBeGreaterThan(before.top + 0.25);
  else await expect.poll(async () => (await scrollMetrics(scroller)).top, { timeout: 1500, intervals: [16, 32, 64, 100] }).toBeLessThan(before.top - 0.25);
  await waitForScrollSettled(scroller);
}
async function wheelToEdge(page, scroller, bottom) {
  const initial = await scrollMetrics(scroller);
  if (initial.max <= 1) return { overflow: false, moved: false, atEdge: true };
  let moved = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    const current = await scrollMetrics(scroller);
    if (bottom ? current.max - current.top <= 2 : current.top <= 2) return { overflow: true, moved, atEdge: true };
    await wheelStep(page, scroller, (bottom ? 1 : -1) * Math.max(240, current.height * 0.8));
    moved = true;
  }
  throw new Error("Real mouse.wheel did not reach the inner scroll edge");
}
async function revealWithWheel(page, scroller, locator, preferredMargin = 2) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const target = await locator.boundingBox();
    assert.ok(target, "Target is hidden");
    const clip = await clipBox(scroller);
    const margin = Math.min(preferredMargin, Math.max(2, clip.height / 4));
    const center = target.y + target.height / 2;
    if (center > clip.top + margin && center < clip.bottom - margin) { await hitPoint(locator, true); return; }
    const metrics = await scrollMetrics(scroller);
    const direction = center <= clip.top + margin ? -1 : 1;
    assert.ok(direction > 0 ? metrics.top < metrics.max - 1 : metrics.top > 1, "Target is clipped but there is no internal scroll range to reveal it");
    const targetCenter = (clip.top + clip.bottom) / 2;
    const distance = Math.max(1, Math.abs(center - targetCenter));
    // Small viewports need sub-80px wheel steps or the target oscillates past both edges.
    await wheelStep(page, scroller, direction * Math.min(240, distance));
  }
  throw new Error("Target remained unreachable after real inner scrolling");
}
async function pointerClick(page, scroller, locator, mobile) {
  await revealWithWheel(page, scroller, locator);
  const point = await hitPoint(locator, true);
  if (mobile) await page.touchscreen.tap(point.x, point.y);
  else await locator.click({ timeout: 2000 });
}
async function keyboardEdit(page, scroller, locator, value) {
  await revealWithWheel(page, scroller, locator);
  await hitPoint(locator, true);
  await locator.click({ timeout: 2000 });
  await expect(locator).toBeFocused();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(value);
  await expect(locator).toHaveValue(value);
  if (await locator.getAttribute("type") !== "number") {
    await page.keyboard.press("ControlOrMeta+A");
    assert.ok(await locator.evaluate((element) => element.selectionStart === 0 && element.selectionEnd === element.value.length), "Native keyboard selection must select the actual input value");
    await page.keyboard.press("ArrowRight");
  }
}
async function keyboardSelectPreset(page, scroller, locator, value, presets) {
  const index = presets.indexOf(value);
  assert.ok(index >= 0, "Native selection must use a real ModelBest preset");
  await revealWithWheel(page, scroller, locator);
  await hitPoint(locator, true);
  await locator.click({ timeout: 2000 });
  await expect(locator).toBeFocused();
  await page.keyboard.press("Home");
  for (let step = 0; step < index; step++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(locator).toHaveValue(value);
  assert.equal(await locator.evaluate((element) => element.selectedOptions[0].value), value, "The native select must commit the actual preset value");
}
async function fixedFieldProbe(page, scroller, locator, value) {
  assert.ok(await locator.evaluate((element) => element.readOnly), "Provider and endpoint must remain intrinsically read-only in editable mode too");
  await revealWithWheel(page, scroller, locator);
  await hitPoint(locator, true);
  await locator.click({ timeout: 2000 });
  await expect(locator).toBeFocused();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("fixture-fixed-field-probe");
  await expect(locator).toHaveValue(value);
  await page.keyboard.press("ArrowRight");
}
async function selectVisibleText(page, scroller, locator) {
  // Native drag selection near a scroll edge can auto-scroll into unrelated text.
  await revealWithWheel(page, scroller, locator, 24);
  const text = await locator.innerText();
  // Range is used ONLY to measure glyph coordinates; it is never installed as a selection.
  const textBox = await locator.evaluate((element) => {
    const range = document.createRange(); range.selectNodeContents(element);
    const rects = Array.from(range.getClientRects());
    const first = rects[0], last = rects[rects.length - 1];
    return first && last ? { x1: first.left + 1, y1: first.top + first.height / 2, x2: last.right - 1, y2: last.top + last.height / 2 } : null;
  });
  assert.ok(textBox, "Selectable text must have rendered glyphs");
  assert.ok(await locator.evaluate((element, points) => [document.elementFromPoint(points.x1, points.y1), document.elementFromPoint(points.x2, points.y2)].every((actual) => actual && (actual === element || element.contains(actual))), textBox), "Both native selection endpoints must hit the target heading");
  await page.mouse.move(textBox.x1, textBox.y1);
  await page.mouse.down();
  try { await page.mouse.move(textBox.x2, textBox.y2, { steps: 16 }); }
  finally { await page.mouse.up(); }
  const selected = await page.evaluate(() => getSelection()?.toString().trim() || "");
  assert.equal(selected, text.trim(), "A real pointer drag must select the visible section heading");
}
async function step(row, code, operation) {
  try { await operation(); check(row, code, true); return true; }
  catch (error) { check(row, code, false, String(error.message || error).slice(0, 1200)); return false; }
}
async function scrollChecks(page, row, form) {
  const scroller = form.locator(".settings-scroll");
  const before = await readGeometry(page);
  const edge = await wheelToEdge(page, scroller, true);
  const after = await readGeometry(page);
  row.scrollEvidence = { ...edge, start: before.scroll.topOffset, end: after.scroll.topOffset, max: after.scroll.scrollHeight - after.scroll.clientHeight };
  assert.ok(edge.atEdge);
  assert.equal(after.document.top, before.document.top, "Wheel must not scroll the document");
  assert.equal(after.body.top, before.body.top, "Wheel must not scroll the body");
  assert.ok(Math.abs(after.savebar.top - before.savebar.top) <= 1 && Math.abs(after.savebar.bottom - before.savebar.bottom) <= 1, "Save bar must stay fixed while the inner viewport scrolls");
  await hitPoint(form.locator("#btn-save-config"), true);
  const visibleSection = form.locator(`section[data-section="${row.section}"]`);
  const last = visibleSection.locator("input, select, textarea, button, summary").last();
  if (await last.count()) await hitPoint(last, true);
  if (!edge.overflow) {
    const bounds = await visibleSection.boundingBox();
    const clip = await clipBox(scroller);
    assert.ok(bounds.y >= clip.top - 1 && bounds.y + bounds.height <= clip.bottom + 1, "A short non-overflowing section must be completely visible without scrolling");
  }
  check(row, edge.overflow ? "REAL_WHEEL_REACHES_BOTTOM" : "SHORT_SECTION_NEEDS_NO_SCROLL", true);
}
async function modelBestSettingsChecks(row, section) {
  await step(row, "MODELBEST_PROVIDER_AND_ENDPOINT_FIXED", async () => {
    const provider = section.getByLabel("服务提供方", { exact: true });
    const endpoint = section.getByLabel("模型服务地址", { exact: true });
    await expect(provider).toHaveValue(modelBest.provider);
    await expect(endpoint).toHaveValue(modelBest.apiBase);
    assert.ok(await provider.evaluate((element) => element.readOnly));
    assert.ok(await endpoint.evaluate((element) => element.readOnly));
    await expect(section.getByRole("link", { name: "ModelBest 官方 API 文档", exact: true })).toHaveAttribute("href", modelBest.docsUrl);
  });
  await step(row, "MODELBEST_REAL_VISION_AND_TEXT_PRESETS", async () => {
    const vision = section.getByLabel("视觉型号", { exact: true });
    const text = section.getByLabel("文本型号", { exact: true });
    assert.deepEqual(await vision.locator("option").evaluateAll((elements) => elements.map((element) => element.value)), modelBest.visionModels);
    assert.deepEqual(await text.locator("option").evaluateAll((elements) => elements.map((element) => element.value)), modelBest.textModels);
    await expect(vision).toHaveValue(modelBest.visionModels[0]);
    await expect(text).toHaveValue(modelBest.textModels[0]);
  });
  await step(row, "SERVER_KEY_NEVER_ECHOED", async () => {
    const key = section.getByLabel("API Key", { exact: true });
    await expect(key).toHaveAttribute("type", "password");
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("data-key-configured", "true");
    await expect(section.getByText(/^已配置 ModelBest Key/)).toHaveCount(1);
  });
  await step(row, "TRANSCRIBE_DISABLED_AND_TEXT_STRICT_OPT_IN", async () => {
    await expect(section.getByText("当前接入图像/视频与文本，语音转写已停用。", { exact: true })).toHaveCount(1);
    await expect(section.getByRole("checkbox", { name: /^启用本地语音转写/ })).toHaveCount(0);
    await expect(section.getByLabel("最大转写时长（秒）", { exact: true })).toHaveCount(0);
    await expect(section.getByRole("checkbox", { name: /^启用资源智能分析/ })).not.toBeChecked();
    await expect(section.getByRole("checkbox", { name: /^允许将 Telegram 文案用于分析/ })).not.toBeChecked();
    await expect(section.getByRole("checkbox", { name: /^读取本地字幕用于分析/ })).not.toBeChecked();
  });
}
async function editSection(page, row, form, state, mobile) {
  const scroller = form.locator(".settings-scroll");
  const section = form.locator(`section[data-section="${row.section}"]`);
  let verify;
  if (row.section === "storage") {
    await keyboardEdit(page, scroller, section.getByLabel("远端根目录", { exact: false }), "/fixture-ui-edited");
    await pointerClick(page, scroller, section.locator("#btn-test-dav-conn"), mobile);
    await expect.poll(() => state.connectionRequests, { timeout: 2000 }).toBe(1);
    verify = () => assert.equal(state.config.upload_drive.remote_dir, "/fixture-ui-edited");
  } else if (row.section === "rules") {
    const cover = section.getByRole("checkbox", { name: "下载后自动保存视频封面", exact: true });
    const initial = await cover.isChecked();
    await pointerClick(page, scroller, cover, mobile);
    await expect(cover).toBeChecked({ checked: !initial });
    const radio = section.getByRole("radio", { name: /^按月份与来源/ });
    await pointerClick(page, scroller, radio, mobile);
    await expect(radio).toBeChecked();
    assert.ok(await radio.evaluate((element) => element.closest("label").classList.contains("chosen")), "Selected radio card must reflect the native click");
    verify = () => { assert.equal(state.config.generate_video_covers, !initial); assert.deepEqual(state.config.file_path_prefix, ["media_datetime", "chat_title"]); };
  } else if (row.section === "analysis") {
    await fixedFieldProbe(page, scroller, section.getByLabel("服务提供方", { exact: true }), modelBest.provider);
    await fixedFieldProbe(page, scroller, section.getByLabel("模型服务地址", { exact: true }), modelBest.apiBase);
    await keyboardSelectPreset(page, scroller, section.getByLabel("视觉型号", { exact: true }), modelBest.visionModels[1], modelBest.visionModels);
    await keyboardSelectPreset(page, scroller, section.getByLabel("文本型号", { exact: true }), modelBest.textModels[1], modelBest.textModels);
    await keyboardEdit(page, scroller, section.getByLabel("API Key", { exact: true }), enteredKeyProbe);
    const checkbox = section.getByRole("checkbox", { name: /^按分析分类组织新上传文件/ });
    await pointerClick(page, scroller, checkbox, mobile);
    await expect(checkbox).not.toBeChecked();
    await keyboardEdit(page, scroller, section.getByLabel("请求超时（秒）", { exact: false }), "75");
    verify = () => {
      const saved = state.config.video_classifier;
      const submitted = state.configPosts.at(-1).video_classifier;
      assert.equal(saved.provider, modelBest.provider); assert.equal(saved.api_base, modelBest.apiBase);
      assert.equal(saved.model, modelBest.visionModels[1]); assert.equal(saved.text_model, modelBest.textModels[1]);
      assert.equal(saved.timeout, 75); assert.equal(saved.max_audio_seconds, 180);
      assert.equal(saved.organize_folders, false); assert.equal(saved.transcribe, false);
      assert.equal(saved.share_source_text, false); assert.equal(saved.use_subtitles, false);
      assert.equal(submitted.api_key, enteredKeyProbe); assert.equal(submitted.api_key_configured, true);
      assert.equal(saved.api_key, ""); assert.equal(saved.api_key_configured, true);
      assert.equal(Object.hasOwn(saved, "reasoning_effort"), false);
    };
  } else {
    const admin = section.getByRole("radio", { name: /^发送给管理员/ });
    await pointerClick(page, scroller, admin, mobile);
    await expect(admin).toBeChecked();
    await expect(section.getByLabel("状态会话 ID", { exact: false })).toHaveCount(0);
    const chat = section.getByRole("radio", { name: /^发送到指定会话/ });
    await pointerClick(page, scroller, chat, mobile);
    await expect(chat).toBeChecked();
    await keyboardEdit(page, scroller, section.getByLabel("状态会话 ID", { exact: false }), "-1000000000001");
    verify = () => { assert.equal(state.config.bot_startup_notification_mode, "status_chat"); assert.equal(state.config.bot_status_chat_id, "-1000000000001"); };
  }
  await expect(form).toHaveAttribute("data-unsaved", "true");
  const previous = state.saveRequests;
  const save = form.locator("#btn-save-config");
  await hitPoint(save, true);
  await expect(save).toBeEnabled();
  await save.click({ timeout: 2000 });
  await expect.poll(() => state.saveRequests, { timeout: 2500 }).toBe(previous + 1);
  await expect(form.getByText("设置已成功保存", { exact: true })).toBeVisible();
  await expect(form).toHaveAttribute("data-unsaved", "false");
  verify();
  if (row.section === "analysis") {
    const key = section.getByLabel("API Key", { exact: true });
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("data-key-configured", "true");
    await keyboardEdit(page, scroller, section.getByLabel("请求超时（秒）", { exact: false }), "76");
    await expect(form).toHaveAttribute("data-unsaved", "true");
    await hitPoint(save, true);
    await save.click({ timeout: 2000 });
    await expect.poll(() => state.saveRequests, { timeout: 2500 }).toBe(previous + 2);
    await expect(form).toHaveAttribute("data-unsaved", "false");
    const blankKeySave = state.configPosts.at(-1).video_classifier;
    assert.equal(blankKeySave.api_key, "", "A subsequent blank-key save must not resend any server or previous input secret");
    assert.equal(blankKeySave.api_key_configured, true, "Blank-key saves must carry configured status for server/environment key retention");
    assert.equal(state.config.video_classifier.api_key_configured, true);
    assert.equal(state.config.video_classifier.timeout, 76);
    assert.equal(state.config.video_classifier.transcribe, false);
    assert.equal(state.config.video_classifier.share_source_text, false);
    assert.equal(state.config.video_classifier.use_subtitles, false);
    await expect(key).toHaveValue("");
    check(row, "BLANK_KEY_SAVE_RETAINS_CONFIGURED_STATUS", true);
  }
  await hitPoint(save, true);
}
async function readOnlyChecks(page, row, form, state) {
  const section = form.locator(`section[data-section="${row.section}"]`);
  const enabledInputs = await form.locator("input, select, textarea").evaluateAll((elements) => elements.filter((element) => !element.matches(":disabled")).length);
  assert.equal(enabledInputs, 0, "All configuration inputs, including hidden sections, remain disabled while API verification fails");
  await expect(form.locator("#btn-save-config")).toBeDisabled();
  const input = section.locator("input:not([type=checkbox]):not([type=radio])").last();
  if (await input.count()) {
    await revealWithWheel(page, form.locator(".settings-scroll"), input);
    const original = await input.inputValue();
    const point = await hitPoint(input, true);
    await page.mouse.click(point.x, point.y);
    await page.keyboard.type("readonly-probe");
    assert.equal(await input.inputValue(), original, "Native pointer/keyboard input must not edit a read-only control");
  }
  assert.equal(state.saveRequests, 0, "Read-only navigation/browsing must never post configuration");
}

async function runCase(browser, fixture, origin, mode, viewportName, theme, rows) {
  const viewport = viewports[viewportName];
  const caseId = `${mode}-${viewportName}-${theme}`;
  const state = { mode, config: fixtureConfig(), configPosts: [], bootstrapRequests: 0, saveRequests: 0, connectionRequests: 0, unexpectedRequests: [], blockedRequests: [], errors: [] };
  fixture.states.set(caseId, state);
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, isMobile: viewport.mobile, hasTouch: viewport.mobile, colorScheme: theme, reducedMotion: "reduce", serviceWorkers: "block", acceptDownloads: false, extraHTTPHeaders: { "x-config-layout-case": caseId } });
  await context.addInitScript((initialTheme) => localStorage.setItem("tg_sync_theme", initialTheme), theme);
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    state.blockedRequests.push(`${url.protocol}//${url.host}`); // Never retain queries, headers, bodies or credentials.
    return route.abort("blockedbyclient");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(2500);
  page.on("pageerror", (error) => state.errors.push(error.message));
  try {
    await page.goto(`${origin}/config`, { waitUntil: "domcontentloaded" });
    const form = page.locator("#form-config-settings");
    await form.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => state.bootstrapRequests, { timeout: 2500 }).toBeGreaterThan(0);
    if (mode === "ready") await expect(form.locator("input").first()).toBeEnabled();
    else { await page.getByText(/已显示服务器保存的数据.*暂时只读/).waitFor(); await expect(form.locator("input").first()).toBeDisabled(); }
    const nav = page.getByRole("navigation", { name: "设置分区" });
    for (const entry of sections.filter((entry) => options.sectionIds.includes(entry.id))) {
      const row = { mode, viewport: viewportName, theme, section: entry.id, checks: [] };
      rows.push(row);
      const button = nav.getByRole("button", { name: entry.name, exact: true });
      const enabled = await button.isEnabled();
      check(row, mode === "readonly" ? "READONLY_NAV_CLICKABLE" : "NAV_CLICKABLE", enabled, "Section navigation is browsing, not a configuration mutation, and must remain enabled");
      const selectedBefore = await button.getAttribute("aria-current") === "true";
      let selected = false;
      if (enabled) selected = await step(row, "NATIVE_SECTION_SWITCH", async () => {
        await button.scrollIntoViewIfNeeded();
        const point = await hitPoint(button, true);
        if (viewport.mobile) await page.touchscreen.tap(point.x, point.y);
        else await button.click({ timeout: 2000 });
        await expect(button).toHaveAttribute("aria-current", "true");
        await expect(form.getByRole("heading", { name: entry.name, exact: true, level: 1 })).toBeVisible();
      });
      else if (selectedBefore) selected = true; // Inspect the already-open section without bypassing disabled navigation.
      if (!selected) { row.geometry = await readGeometry(page); check(row, "SECTION_REACHABLE", false, "The section was not opened through native enabled navigation"); continue; }
      const section = form.locator(`section[data-section="${entry.id}"]`);
      if (entry.id === "analysis") {
        await step(row, "ADVANCED_DETAILS_INTERACTIVE", async () => {
          const details = section.locator("details.advanced-settings");
          if (!await details.evaluate((element) => element.open)) await pointerClick(page, form.locator(".settings-scroll"), details.locator("summary"), viewport.mobile);
          assert.ok(await details.evaluate((element) => element.open), "Advanced sampling controls must be reachable through a native summary click");
        });
        await modelBestSettingsChecks(row, section);
      }
      row.geometry = await readGeometry(page);
      layoutChecks(row, row.geometry);
      await step(row, "INNER_SCROLL_AND_PERSISTENT_SAVE_BAR", () => scrollChecks(page, row, form));
      await step(row, "REAL_TEXT_SELECTION", () => selectVisibleText(page, form.locator(".settings-scroll"), section.locator(".section-title h2").first()));
      if (mode === "ready") await step(row, "NATIVE_INPUT_SELECTION_AND_FIXTURE_SAVE", () => editSection(page, row, form, state, viewport.mobile));
      else await step(row, "READONLY_INPUTS_AND_SAVE_DISABLED", () => readOnlyChecks(page, row, form, state));
      row.after = await readGeometry(page);
      // Save feedback may wrap differently from idle feedback, but it must remain in the viewport.
      check(row, "SAVE_BAR_VISIBLE_AFTER_INTERACTION", row.after.savebar.bottom <= row.after.viewport.height + 1 && Math.abs(row.after.savebar.bottom - row.after.workspace.bottom) <= 2);
      console.log(`${caseId}/${entry.id}: ${row.checks.filter((item) => !item.ok).length ? "FAIL" : "PASS"}`);
    }
    const infrastructure = { mode, viewport: viewportName, theme, section: "fixture", checks: [] };
    rows.push(infrastructure);
    check(infrastructure, "NO_EXTERNAL_REQUESTS", state.blockedRequests.length === 0, state.blockedRequests.join(", "));
    check(infrastructure, "NO_UNEXPECTED_API", state.unexpectedRequests.length === 0, state.unexpectedRequests.join(", "));
    check(infrastructure, "NO_PAGE_ERRORS", state.errors.length === 0, state.errors.join("; "));
    check(infrastructure, "PUBLIC_CONFIG_KEY_EMPTY", state.config.video_classifier.api_key === "");
    check(infrastructure, "ALL_SAVES_MODELBEST_ONLY_AND_TRANSCRIBE_FALSE", state.configPosts.every((config) => {
      const vc = config.video_classifier;
      return vc.provider === modelBest.provider && vc.api_base === modelBest.apiBase &&
        modelBest.visionModels.includes(vc.model) && modelBest.textModels.includes(vc.text_model) &&
        vc.api_key !== serverKeyProbe && vc.api_key_configured === true && vc.transcribe === false &&
        vc.share_source_text === false && vc.use_subtitles === false && !Object.hasOwn(vc, "reasoning_effort");
    }), "Every settings section must save fixed ModelBest fields, retain key status, drop stale secrets/effort and leave default text-sharing gates closed");
    if (mode === "readonly") check(infrastructure, "READONLY_NO_CONFIG_POST", state.saveRequests === 0);
  } catch (error) {
    rows.push({ mode, viewport: viewportName, theme, section: "setup", checks: [{ code: "FIXTURE_UI_READY", ok: false, detail: String(error.message || error).slice(0, 1200) }] });
  } finally { await context.close(); fixture.states.delete(caseId); }
}
function buildIdentity(html) {
  const files = ["index.html", ...Array.from(html.matchAll(/(?:src|href)="\/static\/newui\/([^\"]+)"/g), (match) => match[1])];
  return files.map((relative) => {
    const file = path.resolve(assetRoot, relative);
    assert.ok(file.startsWith(assetRoot + path.sep), "Built asset escaped the anonymous fixture root");
    return { file: path.relative(project, file), sha256: createHash("sha256").update(fs.readFileSync(file)).digest("hex") };
  });
}
(async () => {
  if (!parseOptions()) return;
  const html = fs.readFileSync(path.join(assetRoot, "index.html"), "utf8");
  assert.ok(html.includes("</head>"), "Current built index.html must have a head for the synthetic bootstrap");
  const report = { schema: 1, build: buildIdentity(html), runtime: { node: process.version, architecture: process.arch, playwright: require("playwright/package.json").version, channel: process.env.TEST_BROWSER_CHANNEL || "bundled-headless-chromium" }, rows: [] };
  const fixture = createFixtureServer(html);
  let browser;
  try {
    // Do not substitute Edge or another installed channel silently on ARM64.
    const launch = { headless: true };
    if (process.env.TEST_BROWSER_CHANNEL) launch.channel = process.env.TEST_BROWSER_CHANNEL;
    browser = await chromium.launch(launch);
    await new Promise((resolve, reject) => { fixture.server.once("error", reject); fixture.server.listen(0, "127.0.0.1", resolve); });
    const origin = `http://127.0.0.1:${fixture.server.address().port}`;
    for (const mode of options.modes) for (const name of options.viewportNames) for (const theme of options.themes) await runCase(browser, fixture, origin, mode, name, theme, report.rows);
  } finally {
    if (browser) await browser.close();
    await fixture.close();
    if (options.report) { fs.mkdirSync(path.dirname(options.report), { recursive: true }); fs.writeFileSync(options.report, JSON.stringify(report, null, 2) + "\n", { flag: "wx" }); console.log(`Geometry report: ${path.relative(project, options.report)}`); }
  }
  const failures = report.rows.flatMap((row) => row.checks.filter((item) => !item.ok).map((item) => `${row.mode}/${row.viewport}/${row.theme}/${row.section}: ${item.code}${item.detail ? ` — ${item.detail}` : ""}`));
  for (const failure of failures) console.error(failure);
  const checks = report.rows.reduce((sum, row) => sum + row.checks.length, 0);
  console.log(`Configuration layout: ${checks - failures.length}/${checks} checks passed; ${failures.length} failed.`);
  assert.equal(failures.length, 0, "Configuration scroll, native interaction, selection, themes and read-only browsing regression");
})().catch((error) => { console.error(error.message || error); process.exitCode = 1; });
