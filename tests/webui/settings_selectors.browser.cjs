/* Selection controls against an anonymous, random-port fixture and the pure
 * Python settings contract. No accounts, databases, provider APIs or real
 * configuration/secret files are loaded or changed.
 *
 * Use a freshly built, explicitly selected isolated artifact:
 * CONFIG_UI_ROOT=.cache/selectors-build node tests/webui/settings_selectors.browser.cjs
 * TEST_PYTHON may select an installed Python interpreter. This test never builds
 * or deploys the application and never defaults to the running service's assets.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { expect } = require('playwright/test');

const project = path.resolve(__dirname, '../..');
const python = process.env.TEST_PYTHON || path.join(project, '.venv-linux/bin/python');
const clone = value => JSON.parse(JSON.stringify(value));
const getPath = (value, settingPath) => settingPath.split('.').reduce((item, key) => item?.[key], value);
const sections = [
  ['storage', '云盘连接'], ['rules', '下载规则'], ['connection', 'Telegram 连接'],
  ['analysis', '资源分析'], ['notifications', '通知'], ['messages', '消息处理'],
  ['system', '系统与访问'], ['advanced', '高级配置'],
];
const scalarPaths = [
  ['max_download_task', 'rules', true], ['max_concurrent_transmissions', 'rules', true],
  ['start_timeout', 'system', true], ['forward_limit', 'messages', true],
  ['proxy.port', 'connection', true], ['web_port', 'system', true],
  ['date_format', 'rules', false], ['file_name_prefix_split', 'rules', false],
];
const tokenPaths = ['file_name_prefix', 'file_path_prefix'];
const formatPaths = ['file_formats.audio', 'file_formats.video', 'file_formats.document'];
const selectionPaths = [...scalarPaths.map(([name]) => name), ...tokenPaths, ...formatPaths];
assert.equal(selectionPaths.length, 13);
const secretPaths = ['api_hash', 'bot_token', 'web_login_secret', 'upload_drive.webdav_password', 'proxy.password', 'video_classifier.api_key'];
const secretProbes = [
  '0123456789abcdef0123456789abcdef', '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789',
  'SYNTHETIC_SELECTORS_WEB_PASSWORD', 'SYNTHETIC_SELECTORS_DAV_PASSWORD',
  'SYNTHETIC_SELECTORS_PROXY_PASSWORD', 'SYNTHETIC_SELECTORS_MODELBEST_KEY',
];
const environment = { WEB_HOST: '127.0.0.1', WEB_PORT: '5000', SAVE_PATH: '/fixture/downloads', MODELBEST_API_KEY: '', BOT_TOKEN: '' };
// Do not inherit private API/database/account environment into either child.
const childEnvironment = Object.fromEntries(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'XDG_CACHE_HOME'].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
Object.assign(childEnvironment, {
  DATABASE_URL: '', DB_URI: '', MODELBEST_API_KEY: '', MODELBEST_MODEL_ID: '',
  MODELBEST_VISION_MODEL_ID: '', MODELBEST_TEXT_MODEL_ID: '', BOT_TOKEN: '',
  API_ID: '', API_HASH: '', CPA_API_KEY: '', OPENAI_API_KEY: '', PYTHONDONTWRITEBYTECODE: '1',
});
const baseConfig = () => ({
  api_id: 123456, api_hash: secretProbes[0], bot_token: secretProbes[1], web_login_secret: secretProbes[2],
  media_types: ['photo', 'video', 'document', 'audio', 'voice', 'video_note'],
  file_formats: { audio: ['x-custom'], video: ['all'], document: ['x-custom'], 'future-media': ['legacy-subtype'] },
  file_path_prefix: ['media_type', 'media_datetime', 'chat_title'],
  file_name_prefix: ['caption', 'message_id', 'file_name'], file_name_prefix_split: '__', date_format: '%Y%m%d',
  save_path: '/stored/downloads', max_download_task: 7, max_concurrent_transmissions: 13,
  start_timeout: 91, forward_limit: 37, generate_video_covers: true, enable_download_txt: false,
  hide_file_name: false, language: 'EN', log_level: 'INFO', web_host: '0.0.0.0', web_port: 19023, debug_web: false,
  proxy: { scheme: 'socks5', hostname: 'proxy.fixture.invalid', port: 19089, username: 'fixture', password: secretProbes[4], future_proxy_setting: { preserve: true } },
  upload_drive: {
    enable_upload_file: false, upload_adapter: 'rclone', rclone_path: '/fixture/rclone', remote_dir: '/fixture',
    before_upload_file_zip: true, after_upload_file_delete: false, webdav_url: 'https://fixture.invalid/dav',
    webdav_username: 'fixture', webdav_password: secretProbes[3], future_upload_setting: { preserve: ['original'] },
  },
  bot_download_access_mode: 'self', bot_allow_public_download: false, allowed_user_ids: [],
  bot_startup_notification_mode: 'off', bot_status_chat_id: '', after_upload_telegram_delete: false,
  filter_advertisement_list: [], replace_advertisement_list: [], group_add_advertisement: {},
  chat: [{ chat_id: -100111222333, download_filter: '', last_read_message_id: 91, ids_to_retry: [92], future_chat_setting: 'original' }],
  video_classifier: {
    enable: false, provider: 'modelbest', api_base: 'https://api.modelbest.ai/v1', api_key: secretProbes[5],
    model: 'MiniCPM-V-4.7-1B', text_model: 'MiniCPM5-1B', max_frames: 7, narrative_frames: 18,
    timeout: 77, max_file_size_mb: 4096, min_confidence: 0.7, max_audio_seconds: 181,
    resource_types: ['video', 'image', 'document'], transcribe: false, share_source_text: false,
    use_subtitles: false, organize_folders: false, future_modelbest_setting: { preserve: 42 },
  },
  future_option: { preserved: ['unchanged', { ordered: true }] },
});
const modelBestPaths = ['enable', 'provider', 'api_base', 'model', 'text_model', 'max_frames', 'narrative_frames', 'timeout', 'max_file_size_mb', 'min_confidence', 'max_audio_seconds', 'resource_types', 'transcribe', 'share_source_text', 'use_subtitles', 'organize_folders'];
const pythonProgram = `import sys,json,socket
# This child only evaluates the pure settings contract; deny network connections.
def deny_network(*args,**kwargs): raise RuntimeError('Synthetic settings contract is offline')
socket.socket.connect = deny_network
socket.socket.connect_ex = deny_network
socket.create_connection = deny_network
import module.settings as settings_contract
settings_contract._REVISION_KEY = b'synthetic-selectors-fixture-key-001'
from module.settings import public_config,prepare_config,config_revision
p=json.load(sys.stdin)
if p['action']=='public': r=public_config(p['config'],environment=p['environment'])
elif p['action']=='revision': r=config_revision(p['config'])
else:
 c,e=prepare_config(p['incoming'],p['config'],environment=p['environment'])
 r={'candidate':c,'errors':e}
print(json.dumps(r,ensure_ascii=False))`;
function contract(action, config, incoming) {
  return JSON.parse(execFileSync(python, ['-c', pythonProgram], {
    cwd: project, encoding: 'utf8', timeout: 10000,
    input: JSON.stringify({ action, config, incoming, environment }), env: childEnvironment,
  }));
}
function refreshPublic(state) { state.public = contract('public', state.config); }
function makeState(mode) {
  const state = { mode, config: baseConfig(), posts: [], results: [], unexpected: [], blockedExternal: [], pageErrors: [], revisionChecks: 0 };
  state.initial = clone(state.config); refreshPublic(state);
  assert.equal(state.public._settings.revision, contract('revision', state.config), 'Separate Python children use the same synthetic revision key');
  return state;
}
const account = { accounts: [], account: null, session_exists: false };
function createFixture(html, assetRoot) {
  const states = new Map(); const streams = new Set(); const servedAssets = new Map();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://fixture.invalid');
    const state = states.get(req.headers['x-settings-case']);
    const json = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
    if (!state) return json({ error: 'Missing synthetic case' }, 400);
    const payload = () => ({ version: 'selection-fixture', config: state.public, account });
    if (url.pathname === '/api/bootstrap') return json(state.mode === 'readonly' ? {} : payload(), state.mode === 'readonly' ? 503 : 200);
    if (url.pathname === '/api/account/status') return json(account);
    if (url.pathname === '/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"update","tasks":[],"history":[]}\n\n');
      streams.add(res); req.on('close', () => streams.delete(res)); return;
    }
    if (url.pathname === '/api/config' && req.method === 'POST') {
      let body = ''; req.on('data', part => body += part); req.on('end', () => {
        const result = (status, data) => { state.results.push({ status, errors: data.errors || [] }); return json(data, status); };
        try {
          const incoming = JSON.parse(body).config; state.posts.push(clone(incoming));
          if (state.mode === 'readonly') return result(503, { status: 'error', message: 'Read-only synthetic fixture' });
          const expectedRevision = contract('revision', state.config); state.revisionChecks++;
          if (incoming?._settings?.revision !== expectedRevision) return result(409, {
            status: 'error', message: '配置已在另一处更新，请重新加载',
            errors: [{ path: '_settings.revision', message: '配置已在另一处更新，请重新加载' }],
          });
          const prepared = contract('prepare', state.config, incoming);
          if (prepared.errors.length) return result(400, { status: 'error', message: '配置校验失败', errors: prepared.errors });
          state.config = prepared.candidate; refreshPublic(state);
          return result(200, { status: 'success', config: state.public, changed_fields: [], restart_required: [] });
        } catch (error) { return result(400, { status: 'error', message: String(error.message) }); }
      }); return;
    }
    if (url.pathname === '/config') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html.replace('</head>', `<script type="application/json" id="app-bootstrap">${JSON.stringify(payload()).replace(/</g, '\\u003c')}</script></head>`));
    }
    if (url.pathname.startsWith('/static/newui/')) {
      const file = path.resolve(assetRoot, url.pathname.slice('/static/newui/'.length));
      if (!file.startsWith(assetRoot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return json({}, 404);
      if (!servedAssets.has(file)) servedAssets.set(file, createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
      res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream' });
      return fs.createReadStream(file).pipe(res);
    }
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    state.unexpected.push(req.method + ' ' + url.pathname); return json({ error: 'Unimplemented synthetic endpoint' }, 404);
  });
  return { server, states, streams, servedAssets };
}
const field = (page, name) => page.locator(`[data-setting-path="${name}"]`);
const customField = (page, name) => page.locator(`[data-setting-custom-path="${name}"]`);
const tokenSelects = (page, name) => page.locator(`select[data-setting-token-path="${name}"][data-token-index]`);
const tokenButton = (page, name, action, index) => page.locator(`button[data-setting-token-path="${name}"][data-setting-token-action="${action}"]${index === undefined ? '' : `[data-token-index="${index}"]`}`);
const formatCheckbox = (page, name, value) => page.locator(`input[type="checkbox"][data-format-path="${name}"][data-format-value="${value}"]`);
async function openSection(page, id) {
  const name = sections.find(([section]) => section === id)[1];
  const button = page.getByRole('navigation', { name: '设置分区' }).getByRole('button', { name, exact: true });
  await button.scrollIntoViewIfNeeded(); await button.click(); await expect(button).toHaveAttribute('aria-current', 'true');
  await expect(page.locator(`[data-section="${id}"]`)).toBeVisible();
}
async function selectPreset(page, name, value) {
  const control = field(page, name); const option = Array.isArray(value) ? JSON.stringify(value) : String(value);
  await expect(control).toHaveCount(1); await expect(control).toHaveJSProperty('tagName', 'SELECT');
  assert.ok((await control.locator('option').evaluateAll(items => items.map(item => item.value))).includes(option), `${name}: missing real-valued preset ${option}`);
  await control.scrollIntoViewIfNeeded(); await control.selectOption(option); await expect(control).toHaveValue(option);
}
async function chooseCustom(page, name) {
  const control = field(page, name); await control.scrollIntoViewIfNeeded();
  await control.selectOption('__custom__'); await expect(control).toHaveValue('__custom__');
  if (scalarPaths.some(([settingPath]) => settingPath === name)) {
    const input = customField(page, name); await expect(input).toBeVisible();
    await expect(input).toHaveAttribute('aria-label', `自定义：${await control.getAttribute('aria-label')}`);
  }
}
async function tokenValues(page, name) { return tokenSelects(page, name).evaluateAll(items => items.map(item => item.value)); }
async function assertTokenValues(page, name, values) {
  await expect(tokenSelects(page, name)).toHaveCount(values.length);
  assert.deepEqual(await tokenValues(page, name), values, `${name}: displayed token order`);
}
function assertSelectedConfig(state, expected) {
  for (const name of selectionPaths) assert.deepEqual(getPath(state.config, name), getPath(expected, name), `${name}: saved configuration preserves the exact selected/custom value`);
}
function assertPreserved(state) {
  for (const name of secretPaths) assert.equal(getPath(state.config, name), getPath(state.initial, name), `${name}: stored synthetic secret is retained`);
  for (const name of ['future_option', 'proxy.future_proxy_setting', 'upload_drive.future_upload_setting', 'video_classifier.future_modelbest_setting', 'file_formats.future-media', 'chat']) {
    assert.deepEqual(getPath(state.config, name), getPath(state.initial, name), `${name}: untouched unknown/runtime state is retained`);
  }
  for (const name of modelBestPaths) assert.deepEqual(state.config.video_classifier[name], state.initial.video_classifier[name], `video_classifier.${name}: existing ModelBest setting is retained`);
  for (const name of ['api_id', 'media_types', 'save_path', 'web_host', 'web_port']) assert.deepEqual(state.config[name], state.initial[name], `${name}: unrelated/ENV-locked stored value is retained`);
  assert.ok(!Object.hasOwn(state.config, '_settings') && !Object.hasOwn(state.config, '_clear_secrets'), 'Public metadata is not persisted');
  for (const post of state.posts) {
    for (const probe of secretProbes) assert.ok(!JSON.stringify(post).includes(probe), 'Stored synthetic secrets are not retransmitted');
    assert.match(post._settings?.revision || '', /^[0-9a-f]{64}$/, 'Every save retains revision metadata');
    for (const name of secretPaths.slice(0, 5)) assert.equal(post._settings?.secrets?.[name], true, `${name}: configured-secret metadata is retained`);
    for (const row of post.chat || []) for (const name of ['last_read_message_id', 'ids_to_retry', 'ids_to_retry_dict', 'node']) assert.ok(!Object.hasOwn(row, name), 'Downloader cursor/retry state is not submitted');
  }
}
async function save(page, state) {
  const count = state.results.length; const revision = state.public._settings.revision; const button = page.locator('#btn-save-config');
  await expect(button).toBeEnabled(); await button.click();
  await expect.poll(() => state.results.length, { timeout: 10000 }).toBe(count + 1);
  assert.equal(state.results[count].status, 200, `Save ${count + 1} must satisfy the real Python contract: ${JSON.stringify(state.results[count].errors)}`);
  assert.equal(state.posts[count]._settings.revision, revision, 'Save uses the last acknowledged revision, not a stale/missing one');
  await expect(page.getByText('设置已成功保存', { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(button).toBeEnabled(); assertPreserved(state);
}
async function assertLayout(page, viewport, id) {
  const scroller = page.locator('.settings-scroll');
  await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const geometry = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const workspace = rect('#workspace'); const form = rect('#form-config-settings');
    const scroller = document.querySelector('.settings-scroll'); const scrollingRect = scroller.getBoundingClientRect();
    const footer = rect('.settings-savebar');
    return { workspaceBottom: workspace.bottom, formBottom: form.bottom, scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight, scrollTop: scroller.scrollTop, scrollBottom: scrollingRect.bottom,
      footerTop: footer.top, footerBottom: footer.bottom, width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight };
  });
  assert.ok(Math.abs(geometry.formBottom - geometry.workspaceBottom) <= 2, `${id}: form fills workspace`);
  assert.ok(geometry.clientHeight > 0 && geometry.scrollBottom <= geometry.footerTop + 1, `${id}: scroller leaves footer space`);
  assert.ok(geometry.footerBottom <= viewport.height + 1, `${id}: footer stays in viewport`);
  assert.ok(geometry.width <= viewport.width + 1 && geometry.height <= viewport.height + 1, `${id}: no document overflow`);
  if (geometry.scrollHeight > geometry.clientHeight + 2) assert.ok(geometry.scrollTop > 0, `${id}: content actually scrolls`);
  if (id === 'rules' && viewport.width === 320) assert.ok(geometry.scrollHeight > geometry.clientHeight + 2, '320px rules need a working internal scroll region');
  await expect(page.locator('#btn-save-config')).toBeInViewport();
  return geometry;
}
async function assertControls(page, state, viewport, rows) {
  for (const [id, name] of sections) {
    await openSection(page, id);
    for (const [settingPath, owner, numeric] of scalarPaths.filter(([, owner]) => owner === id)) {
      const control = field(page, settingPath); await expect(control).toHaveCount(1);
      await expect(control).toHaveJSProperty('tagName', 'SELECT');
      const options = await control.locator('option').evaluateAll(items => items.map(item => item.value));
      assert.ok(options.includes('__custom__'), `${settingPath}: custom fallback exists`);
      if (numeric) assert.ok(options.every(value => value === '__custom__' || /^\d+$/.test(value)), `${settingPath}: numeric options use real String(value), not display keys`);
      const expected = state.public._settings.overrides[settingPath]?.value ?? getPath(state.initial, settingPath);
      await expect(control).toHaveValue(options.includes(String(expected)) ? String(expected) : '__custom__');
      await control.scrollIntoViewIfNeeded(); await expect(control).toBeInViewport();
      if (await control.inputValue() === '__custom__') {
        const custom = customField(page, settingPath); await expect(custom).toHaveValue(String(expected));
        if (state.mode === 'readonly' || settingPath === 'web_port') await expect(custom).toBeDisabled();
        else await expect(custom).toBeEnabled();
      }
      if (state.mode === 'readonly' || settingPath === 'web_port') await expect(control).toBeDisabled();
      else { await expect(control).toBeEnabled(); await control.focus(); await expect(control).toBeFocused(); }
    }
    if (id === 'rules') {
      for (const settingPath of tokenPaths) {
        const control = field(page, settingPath); await expect(control).toHaveCount(1); await expect(control).toHaveJSProperty('tagName', 'SELECT');
        const options = await control.locator('option').evaluateAll(items => items.map(item => item.value));
        assert.ok(options.includes('__custom__'), `${settingPath}: ordered custom mode exists`);
        for (const option of options.filter(value => value !== '__custom__')) assert.ok(Array.isArray(JSON.parse(option)), `${settingPath}: array options use JSON.stringify(value)`);
        const serialized = JSON.stringify(getPath(state.initial, settingPath));
        await expect(control).toHaveValue(options.includes(serialized) ? serialized : '__custom__');
        if (await control.inputValue() === '__custom__') await assertTokenValues(page, settingPath, getPath(state.initial, settingPath));
        if (state.mode === 'readonly') await expect(control).toBeDisabled();
      }
      for (const settingPath of formatPaths) {
        const control = field(page, settingPath); await expect(control).toHaveCount(1); await expect(control).toHaveJSProperty('tagName', 'SELECT');
        assert.deepEqual(await control.locator('option').evaluateAll(items => items.map(item => item.value)), ['all', 'selected'], `${settingPath}: all/selected mode selector`);
        await expect(control).toHaveValue(getPath(state.initial, settingPath).includes('all') ? 'all' : 'selected');
        if (state.mode === 'readonly') await expect(control).toBeDisabled();
      }
      await expect(page.locator('[data-setting-path="file_path_prefix.custom"]')).toBeChecked();
      if (state.mode === 'readonly') {
        const controls = page.locator('[data-section="rules"] input, [data-section="rules"] select, [data-section="rules"] button, [data-section="rules"] textarea');
        assert.ok(await controls.count() > 13);
        assert.deepEqual(await controls.evaluateAll(items => items.filter(item => !item.matches(':disabled')).map(item => item.getAttribute('data-setting-path') || item.tagName)), [], 'Every selection/token/MIME control is disabled in readonly mode');
      }
    }
    if (id === 'system') {
      for (const [settingPath, value] of [['save_path', '/fixture/downloads'], ['web_host', '127.0.0.1'], ['web_port', '5000']]) {
        const control = field(page, settingPath);
        // save_path belongs to the mounted rules section but is still ENV locked.
        await expect(control).toBeDisabled(); await expect(control).toHaveValue(value);
      }
      const enabledCustom = page.locator('[data-setting-custom-path="web_port"]:enabled'); await expect(enabledCustom).toHaveCount(0);
    }
    if (id === 'analysis') {
      for (const settingPath of ['max_frames', 'narrative_frames', 'timeout', 'max_file_size_mb', 'min_confidence']) {
        const control = field(page, `video_classifier.${settingPath}`); await expect(control).toHaveJSProperty('tagName', 'INPUT');
        await expect(control).toHaveAttribute('type', 'number'); await expect(control).toHaveValue(String(state.initial.video_classifier[settingPath]));
      }
    }
    rows.push({ viewport, mode: state.mode, section: name, geometry: await assertLayout(page, viewport, id) });
  }
  const content = await page.content();
  for (const probe of secretProbes) assert.ok(!content.includes(probe), 'Public DOM/bootstrap never exposes stored synthetic secrets');
}
async function exerciseDirectoryButtonDirty(page, state) {
  await openSection(page, 'rules');
  const original = state.initial.file_path_prefix;
  for (const [action, index, expected] of [
    ['up', 1, ['media_datetime', 'media_type', 'chat_title']],
    ['down', 0, original], ['add', undefined, [...original, 'chat_title']], ['remove', 3, original],
  ]) {
    await expect(page.locator('#form-config-settings')).toHaveAttribute('data-unsaved', 'false');
    await tokenButton(page, 'file_path_prefix', action, index).click();
    await expect(page.locator('#form-config-settings')).toHaveAttribute('data-unsaved', 'true');
    await assertTokenValues(page, 'file_path_prefix', expected); await save(page, state);
    assert.deepEqual(state.config.file_path_prefix, expected, `Button-only directory ${action} changes are persisted`);
  }
  assertSelectedConfig(state, state.initial);
}
async function exerciseSelections(page, state) {
  // Saving a completely untouched form must preserve all legacy custom choices.
  await openSection(page, 'notifications'); await save(page, state); assertSelectedConfig(state, state.initial);
  // Button-only token actions must mark a clean form dirty without relying on change events.
  await exerciseDirectoryButtonDirty(page, state);
  // Choosing custom, including an already-custom mode, must never change values.
  for (const id of ['rules', 'connection', 'messages', 'system']) {
    await openSection(page, id);
    for (const [name, owner] of scalarPaths.filter(([name, owner]) => owner === id && name !== 'web_port')) await chooseCustom(page, name);
    if (id === 'rules') for (const name of tokenPaths) await chooseCustom(page, name);
  }
  await save(page, state); assertSelectedConfig(state, state.initial);

  await openSection(page, 'rules');
  for (const [name, value] of [['max_download_task', 3], ['max_concurrent_transmissions', 8], ['date_format', '%Y-%m-%d'], ['file_name_prefix_split', '_'], ['file_name_prefix', ['message_id', 'file_name']]]) await selectPreset(page, name, value);
  await openSection(page, 'connection'); await selectPreset(page, 'proxy.port', 1080);
  await openSection(page, 'messages'); await selectPreset(page, 'forward_limit', 20);
  await openSection(page, 'system'); await selectPreset(page, 'start_timeout', 120); await save(page, state);
  const presetConfig = clone(state.initial);
  Object.assign(presetConfig, { max_download_task: 3, max_concurrent_transmissions: 8, date_format: '%Y-%m-%d', file_name_prefix_split: '_', file_name_prefix: ['message_id', 'file_name'], forward_limit: 20, start_timeout: 120 });
  presetConfig.proxy.port = 1080; assertSelectedConfig(state, presetConfig);
  // Switch actual presets to custom without editing: the previous values survive.
  for (const id of ['rules', 'connection', 'messages', 'system']) {
    await openSection(page, id);
    for (const [name, owner] of scalarPaths.filter(([name, owner]) => owner === id && name !== 'web_port')) await chooseCustom(page, name);
    if (id === 'rules') await chooseCustom(page, 'file_name_prefix');
  }
  await save(page, state); assertSelectedConfig(state, presetConfig);

  await openSection(page, 'rules'); await chooseCustom(page, 'max_download_task');
  const numeric = customField(page, 'max_download_task'); await numeric.fill('');
  for (const [digit, text] of [['7', '7'], ['3', '73']]) {
    await numeric.pressSequentially(digit); await expect(numeric).toHaveValue(text);
    await expect(field(page, 'max_download_task')).toHaveValue('__custom__');
    await expect(numeric).toBeVisible(); await expect(numeric).toBeFocused();
  }
  assert.equal(state.config.max_download_task, 3, 'Typing edits only the local draft until save');
  await chooseCustom(page, 'file_name_prefix_split'); await customField(page, 'file_name_prefix_split').fill('');
  await expect(customField(page, 'file_name_prefix_split')).toHaveValue('');
  await save(page, state); assert.equal(state.config.max_download_task, 73); assert.equal(state.config.file_name_prefix_split, '');
  // A matching preset prefix must also remain editable until the next digit.
  await numeric.fill(''); await numeric.pressSequentially('3');
  await expect(field(page, 'max_download_task')).toHaveValue('__custom__'); await expect(numeric).toBeFocused();
  await numeric.pressSequentially('5'); await expect(numeric).toHaveValue('35');
  await expect(field(page, 'max_download_task')).toHaveValue('__custom__'); await expect(numeric).toBeFocused();
  await numeric.fill('73'); await save(page, state); assert.equal(state.config.max_download_task, 73);

  await openSection(page, 'rules');
  await selectPreset(page, 'file_formats.video', 'selected');
  const videoChecks = page.locator('input[type="checkbox"][data-format-path="file_formats.video"]');
  for (const checkbox of await videoChecks.all()) if (await checkbox.isChecked()) await checkbox.uncheck();
  for (const value of ['mp4', 'x-matroska']) { const checkbox = formatCheckbox(page, 'file_formats.video', value); await expect(checkbox).toHaveCount(1); await checkbox.check(); await expect(checkbox).toBeChecked(); }
  await save(page, state); assert.deepEqual(state.config.file_formats.video, ['mp4', 'x-matroska']);
  assert.deepEqual(state.config.file_formats.audio, ['x-custom']); assert.deepEqual(state.config.file_formats.document, ['x-custom']);
  await selectPreset(page, 'file_formats.video', 'all'); await save(page, state);
  assert.deepEqual(state.config.file_formats.video, ['all'], 'Returning to all removes every selected subtype');
  assert.deepEqual(state.config.file_formats.audio, ['x-custom']); assert.deepEqual(state.config.file_formats.document, ['x-custom']);
  // Existing unknown MIME subtypes survive an edit to another checkbox.
  await formatCheckbox(page, 'file_formats.audio', 'mpeg').check(); await save(page, state);
  assert.deepEqual(state.config.file_formats.audio, ['x-custom', 'mpeg']);
  const manualMime = customField(page, 'file_formats.document'); await expect(manualMime).toBeVisible(); await manualMime.fill('x-fixture-subtype');
  const addMime = page.locator('button[data-format-action="add"][data-format-path="file_formats.document"]'); await addMime.click();
  await save(page, state); assert.deepEqual(state.config.file_formats.document, ['x-custom', 'x-fixture-subtype']);
  const removeMime = page.locator('button[data-format-action="remove"][data-format-path="file_formats.document"][data-format-value="x-fixture-subtype"]');
  await removeMime.click(); await save(page, state); assert.deepEqual(state.config.file_formats.document, ['x-custom'], 'Deleting one manual subtype retains the old unknown subtype');
  // Explicit all is the only action here that intentionally replaces old subtypes.
  await selectPreset(page, 'file_formats.document', 'all'); await save(page, state); assert.deepEqual(state.config.file_formats.document, ['all']);

  // Directory presets, then ordered selects with move/add/remove actions.
  // Radio inputs have no array value contract; select the named existing card.
  const channelMedia = page.locator('.pattern-options label').filter({ hasText: '按来源与媒体类型' }).locator('input[data-setting-path="file_path_prefix.preset"]');
  await expect(channelMedia).toHaveCount(1); await channelMedia.check(); await save(page, state);
  assert.deepEqual(state.config.file_path_prefix, ['chat_title', 'media_type']);
  const directoryCustom = page.locator('[data-setting-path="file_path_prefix.custom"]'); await directoryCustom.check();
  await chooseCustom(page, 'file_path_prefix'); await assertTokenValues(page, 'file_path_prefix', ['chat_title', 'media_type']);
  await save(page, state); assert.deepEqual(state.config.file_path_prefix, ['chat_title', 'media_type'], 'Directory custom selection preserves the saved preset');
  // Acknowledged config derives the outer directory radio again from the saved
  // array; matching channel_media is not persisted as an editor-mode preference.
  await expect(channelMedia).toBeChecked(); await expect(tokenSelects(page, 'file_path_prefix')).toHaveCount(0);
  await directoryCustom.check(); await expect(directoryCustom).toBeChecked();
  await chooseCustom(page, 'file_path_prefix'); await assertTokenValues(page, 'file_path_prefix', ['chat_title', 'media_type']);
  await expect(page.locator('#form-config-settings')).toHaveAttribute('data-unsaved', 'true');
  assert.deepEqual(state.config.file_path_prefix, ['chat_title', 'media_type'], 'Reopening the directory editor does not change saved values');
  await tokenSelects(page, 'file_path_prefix').nth(1).selectOption('media_datetime');
  await tokenButton(page, 'file_path_prefix', 'up', 1).click(); await assertTokenValues(page, 'file_path_prefix', ['media_datetime', 'chat_title']);
  await tokenButton(page, 'file_path_prefix', 'down', 0).click(); await assertTokenValues(page, 'file_path_prefix', ['chat_title', 'media_datetime']);
  await tokenButton(page, 'file_path_prefix', 'add').click(); await expect(tokenSelects(page, 'file_path_prefix')).toHaveCount(3);
  await tokenSelects(page, 'file_path_prefix').nth(2).selectOption('media_type');
  await tokenButton(page, 'file_path_prefix', 'up', 2).click(); await assertTokenValues(page, 'file_path_prefix', ['chat_title', 'media_type', 'media_datetime']);
  await tokenButton(page, 'file_path_prefix', 'remove', 0).click(); await assertTokenValues(page, 'file_path_prefix', ['media_type', 'media_datetime']);
  await save(page, state); assert.deepEqual(state.config.file_path_prefix, ['media_type', 'media_datetime']);

  await chooseCustom(page, 'file_name_prefix'); await assertTokenValues(page, 'file_name_prefix', ['message_id', 'file_name']);
  await tokenButton(page, 'file_name_prefix', 'up', 1).click(); await assertTokenValues(page, 'file_name_prefix', ['file_name', 'message_id']);
  await tokenSelects(page, 'file_name_prefix').nth(0).selectOption('caption');
  await tokenButton(page, 'file_name_prefix', 'add').click(); await tokenSelects(page, 'file_name_prefix').nth(2).selectOption('file_name');
  await tokenButton(page, 'file_name_prefix', 'down', 0).click(); await assertTokenValues(page, 'file_name_prefix', ['message_id', 'caption', 'file_name']);
  await tokenButton(page, 'file_name_prefix', 'remove', 1).click(); await assertTokenValues(page, 'file_name_prefix', ['message_id', 'file_name']);
  await save(page, state); assert.deepEqual(state.config.file_name_prefix, ['message_id', 'file_name']);
  await selectPreset(page, 'file_path_prefix', []); await save(page, state); assert.deepEqual(state.config.file_path_prefix, [], 'Flat directory is an explicit JSON-array preset');
  await chooseCustom(page, 'file_path_prefix'); await tokenButton(page, 'file_path_prefix', 'add').click();
  await tokenSelects(page, 'file_path_prefix').nth(0).selectOption('media_type'); await save(page, state); assert.deepEqual(state.config.file_path_prefix, ['media_type']);
}
async function exerciseRevisionConflict(page, state) {
  const external = clone(state.config); external.forward_limit = 999; state.config = external; refreshPublic(state);
  const count = state.results.length; await page.locator('#btn-save-config').click();
  await expect.poll(() => state.results.length, { timeout: 10000 }).toBe(count + 1); assert.equal(state.results[count].status, 409);
  await expect(page.getByRole('alert').filter({ hasText: '配置已在另一处更新，请重新加载' })).toBeVisible();
  assert.deepEqual(state.config, external, 'Stale form does not overwrite synthetic concurrent changes');
  await page.reload(); await page.locator('#form-config-settings').waitFor(); await expect(page.locator('#btn-save-config')).toBeEnabled();
  await save(page, state); assert.equal(state.config.forward_limit, 999, 'Reload resumes using the new acknowledged revision');
}
(async () => {
  assert.ok(process.env.CONFIG_UI_ROOT, 'Select a fresh isolated build with CONFIG_UI_ROOT=.cache/selectors-build; this test has no production-assets fallback');
  const assetRoot = path.resolve(project, process.env.CONFIG_UI_ROOT);
  assert.ok(assetRoot.startsWith(path.join(project, '.cache') + path.sep), 'Use an isolated build under .cache, not live deployment assets');
  const html = fs.readFileSync(path.join(assetRoot, 'index.html'), 'utf8');
  const fixture = createFixture(html, assetRoot); const rows = []; const scenarios = []; let browser;
  await new Promise(resolve => fixture.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${fixture.server.address().port}`;
  try {
    browser = await chromium.launch({ headless: true, env: childEnvironment, args: ['--disable-background-networking', '--disable-component-update', '--disable-sync'] });
    for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 568 }]) {
      for (const mode of ['ready', 'readonly']) {
        const key = `${viewport.width}-${mode}`; const state = makeState(mode); fixture.states.set(key, state);
        const context = await browser.newContext({ viewport, reducedMotion: 'reduce', extraHTTPHeaders: { 'x-settings-case': key }, serviceWorkers: 'block' });
        context.setDefaultTimeout(8000);
        await context.route('**/*', route => {
          const address = new URL(route.request().url());
          if (address.origin === origin) return route.continue();
          state.blockedExternal.push({ method: route.request().method(), origin: address.origin }); return route.abort('blockedbyclient');
        });
        await context.routeWebSocket('**/*', route => { state.blockedExternal.push({ method: 'WEBSOCKET' }); route.close({ code: 1008, reason: 'Anonymous HTTP fixture only' }); });
        const page = await context.newPage(); page.on('pageerror', error => state.pageErrors.push(error.message));
        try {
          await page.goto(origin + '/config'); await page.locator('#form-config-settings').waitFor();
          if (mode === 'ready') await expect(page.locator('#btn-save-config')).toBeEnabled(); else await expect(page.locator('#btn-save-config')).toBeDisabled();
          await assertControls(page, state, viewport, rows);
          if (mode === 'ready') { await exerciseSelections(page, state); await exerciseRevisionConflict(page, state); }
          else { assert.equal(state.posts.length, 0); assert.deepEqual(state.config, state.initial); }
          assert.deepEqual(state.unexpected, [], 'No synthetic endpoint outside bootstrap/account/stream/config/static is called');
          assert.deepEqual(state.pageErrors, [], 'No browser runtime errors');
          scenarios.push({ viewport, mode, selectionPaths: selectionPaths.length, saves: state.results.filter(result => result.status === 200).length,
            conflicts: state.results.filter(result => result.status === 409).length, revisionChecks: state.revisionChecks,
            blockedExternal: state.blockedExternal.length, status: 'PASS' });
          console.log(`${key}: 13 selection paths, scroll/footer, preservation${mode === 'ready' ? ', preset/custom/MIME/token edits and revision conflict' : ', disabled controls and zero saves'} PASS`);
        } finally { await context.close(); fixture.states.delete(key); }
      }
    }
    const artifactDigest = createHash('sha256').update([...fixture.servedAssets].sort(([a], [b]) => a.localeCompare(b)).map(([file, digest]) => `${path.relative(assetRoot, file)}:${digest}`).join('\n')).digest('hex');
    console.log(JSON.stringify({ status: 'PASS', isolatedBuild: path.relative(project, assetRoot), htmlSha256: createHash('sha256').update(html).digest('hex'), servedAssetsSha256: artifactDigest, layoutChecks: rows.length, scenarios }, null, 2));
  } finally {
    if (browser) await browser.close(); for (const stream of fixture.streams) stream.end();
    fixture.server.closeAllConnections(); await new Promise(resolve => fixture.server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
