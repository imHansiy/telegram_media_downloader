/* Configuration completeness against anonymous fixtures and the real Python contract.
 * Run after build: CONFIG_UI_ROOT=.cache/settings-build node tests/webui/settings_complete.browser.cjs
 * No real accounts, database, media, provider APIs or original secret files are used.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { expect } = require('playwright/test');
const project = path.resolve(__dirname, '../..');
const assetRoot = path.resolve(project, process.env.CONFIG_UI_ROOT || 'module/static/newui');
const python = process.env.TEST_PYTHON || path.join(project, '.venv-linux/bin/python');
const clone = value => JSON.parse(JSON.stringify(value));
const sections = [
  ['storage', '云盘连接'], ['rules', '下载规则'], ['connection', 'Telegram 连接'],
  ['analysis', '资源分析'], ['notifications', '通知'], ['messages', '消息处理'],
  ['system', '系统与访问'], ['advanced', '高级配置'],
];
const secrets = ['0123456789abcdef0123456789abcdef', '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ123456789',
  'PRIVATE_WEB_PASSWORD_PROBE', 'PRIVATE_DAV_PASSWORD_PROBE', 'PRIVATE_PROXY_PASSWORD_PROBE',
  'PRIVATE_MODEL_PASSWORD_PROBE'];
const environment = { WEB_HOST: '127.0.0.1', WEB_PORT: '5000', SAVE_PATH: '/fixture/downloads', MODELBEST_API_KEY: '' };
const baseConfig = () => ({
  api_id: 123456, api_hash: secrets[0], bot_token: secrets[1], web_login_secret: secrets[2],
  media_types: ['photo', 'video', 'document', 'audio', 'voice', 'video_note'],
  file_formats: { video: ['all'], audio: ['all'], document: ['all'] },
  file_path_prefix: ['media_type', 'chat_title'], file_name_prefix: ['message_id', 'file_name'],
  file_name_prefix_split: ' - ', save_path: '/stored/downloads', date_format: '%Y_%m',
  generate_video_covers: true, enable_download_txt: false, max_download_task: 5,
  max_concurrent_transmissions: 25, hide_file_name: false, language: 'EN',
  log_level: 'INFO', start_timeout: 60, web_host: '0.0.0.0', web_port: 5000, debug_web: false,
  proxy: { scheme: 'socks5', hostname: 'proxy.fixture.invalid', port: 1080, username: 'fixture', password: secrets[4] },
  upload_drive: { enable_upload_file: false, upload_adapter: 'rclone', rclone_path: '/fixture/rclone',
    remote_dir: '/fixture', before_upload_file_zip: true, after_upload_file_delete: false,
    webdav_url: 'https://fixture.invalid/dav', webdav_username: 'fixture', webdav_password: secrets[3] },
  bot_download_access_mode: 'self', bot_allow_public_download: false, allowed_user_ids: [],
  bot_startup_notification_mode: 'off', bot_status_chat_id: '', after_upload_telegram_delete: false,
  forward_limit: 33, filter_advertisement_list: [], replace_advertisement_list: [], group_add_advertisement: {},
  chat: [{ chat_id: -100111222333, download_filter: '', last_read_message_id: 91 }],
  video_classifier: { enable: false, provider: 'modelbest', api_base: 'https://api.modelbest.ai/v1',
    model: 'MiniCPM-V-4.7-35B-A3B', text_model: 'MiniCPM5-2B', api_key: secrets[5],
    max_frames: 6, narrative_frames: 24, timeout: 60, max_file_size_mb: 2048, min_confidence: 0.65,
    resource_types: ['video', 'image', 'document'], transcribe: false, share_source_text: false,
    use_subtitles: false, max_audio_seconds: 180, organize_folders: true },
  future_option: { preserved: 'unchanged' },
});
const pythonProgram = `import sys,json
import module.settings as settings_contract
settings_contract._REVISION_KEY = b'synthetic-settings-fixture-key-001'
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
    cwd: project, encoding: 'utf8', input: JSON.stringify({ action, config, incoming, environment }),
    env: { ...process.env, DATABASE_URL: '', MODELBEST_API_KEY: '', BOT_TOKEN: '', PYTHONDONTWRITEBYTECODE: '1' },
  }));
}
const account = { accounts: [], account: null, session_exists: false };
const streams = new Set();
const states = new Map();
const html = fs.readFileSync(path.join(assetRoot, 'index.html'), 'utf8');
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const state = states.get(req.headers['x-settings-case']);
  const json = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  if (!state) return json({ error: 'Missing synthetic case' }, 400);
  const payload = () => ({ version: 'settings-fixture', config: contract('public', state.config), account });
  if (url.pathname === '/api/bootstrap') return json(state.mode === 'readonly' ? {} : payload(), state.mode === 'readonly' ? 503 : 200);
  if (url.pathname === '/api/account/status') return json(account);
  if (url.pathname === '/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: {"type":"update","tasks":[],"history":[]}\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return; }
  if (url.pathname === '/api/config' && req.method === 'POST') {
    let body = ''; req.on('data', part => body += part); req.on('end', () => {
      try {
        const incoming = JSON.parse(body).config; state.posts.push(clone(incoming));
        if (state.mode === 'readonly') return json({ status: 'error', message: 'Read-only fixture' }, 503);
        const revision = incoming?._settings?.revision;
        if (revision && revision !== contract('revision', state.config)) return json({ status: 'error', message: '配置已在另一处更新，请重新加载', errors: [{ path: '_settings.revision', message: 'stale fixture revision' }] }, 409);
        const result = contract('prepare', state.config, incoming);
        if (result.errors.length) return json({ status: 'error', message: '配置校验失败', errors: result.errors }, 400);
        state.config = result.candidate;
        return json({ status: 'success', config: contract('public', state.config), changed_fields: [], restart_required: [] });
      } catch (error) { return json({ status: 'error', message: String(error.message) }, 400); }
    }); return;
  }
  if (url.pathname === '/test_webdav') return json({ success: true, message: 'Synthetic connection only' });
  if (url.pathname === '/config') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html.replace('</head>', `<script type="application/json" id="app-bootstrap">${JSON.stringify(payload()).replace(/</g, '\\u003c')}</script></head>`)); }
  if (url.pathname.startsWith('/static/newui/')) {
    const file = path.resolve(assetRoot, url.pathname.slice('/static/newui/'.length));
    if (!file.startsWith(assetRoot + path.sep) || !fs.existsSync(file)) return json({}, 404);
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' }); return fs.createReadStream(file).pipe(res);
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  state.unexpected.push(req.method + ' ' + url.pathname); return json({}, 404);
});
async function openSection(page, name) {
  const button = page.getByRole('navigation', { name: '设置分区' }).getByRole('button', { name, exact: true });
  await button.scrollIntoViewIfNeeded(); await button.click();
}
const field = (page, name) => page.locator(`[data-setting-path="${name}"]`);
async function setField(page, name, value) {
  let control = field(page, name); await control.scrollIntoViewIfNeeded();
  const type = await control.getAttribute('type');
  const tag = await control.evaluate(element => element.tagName);
  if (type === 'checkbox') { if (value) await control.check(); else await control.uncheck(); return; }
  if (tag === 'SELECT') {
    const option = Array.isArray(value) || (value && typeof value === 'object') ? JSON.stringify(value) : String(value);
    const options = await control.locator('option').evaluateAll(items => items.map(item => item.value));
    if (options.includes(option)) { await control.selectOption(option); await expect(control).toHaveValue(option); return; }
    assert.ok(options.includes('__custom__'), `${name}: select has neither the requested preset nor a custom option`);
    await control.selectOption('__custom__');
    control = page.locator(`[data-setting-custom-path="${name}"]`);
    await expect(control).toBeVisible(); await control.scrollIntoViewIfNeeded();
  }
  const original = await control.inputValue();
  const text = Array.isArray(value) || (value && typeof value === 'object') ?
    (original.trim().startsWith('[') || original.trim().startsWith('{') ? JSON.stringify(value) : Array.isArray(value) ? value.join('\n') : JSON.stringify(value)) : String(value);
  await control.click(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.insertText(text);
  await expect(control).toHaveValue(text);
}
async function save(page, state) {
  const count = state.posts.length; const button = page.locator('#btn-save-config');
  await button.click(); await expect.poll(() => state.posts.length, { timeout: 6000 }).toBe(count + 1);
  await expect(page.getByText('设置已成功保存', { exact: true })).toBeVisible({ timeout: 6000 });
}
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const rows = [];
  try {
    browser = await chromium.launch({ headless: true });
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 480 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
      for (const mode of ['ready', 'readonly']) {
        const key = `${viewport.width}-${mode}`;
        const state = { mode, config: baseConfig(), posts: [], unexpected: [] }; states.set(key, state);
        const context = await browser.newContext({ viewport, reducedMotion: 'reduce', extraHTTPHeaders: { 'x-settings-case': key }, serviceWorkers: 'block' });
        await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin + '/config'); await page.locator('#form-config-settings').waitFor();
        if (mode === 'ready') await expect(page.locator('#btn-save-config')).toBeEnabled(); else await expect(page.locator('#btn-save-config')).toBeDisabled();
        for (const [, name] of sections) {
          await openSection(page, name);
          const geometry = await page.evaluate(() => {
            const workspace = document.getElementById('workspace').getBoundingClientRect();
            const form = document.getElementById('form-config-settings').getBoundingClientRect();
            const scroller = document.querySelector('.settings-scroll'); const rect = scroller.getBoundingClientRect();
            const footer = document.querySelector('.settings-savebar').getBoundingClientRect();
            return { workspaceBottom: workspace.bottom, formBottom: form.bottom, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, scrollBottom: rect.bottom, footerTop: footer.top, footerBottom: footer.bottom, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight };
          });
          assert.ok(Math.abs(geometry.formBottom - geometry.workspaceBottom) <= 2);
          assert.ok(geometry.clientHeight > 0 && geometry.scrollBottom <= geometry.footerTop + 1);
          assert.ok(geometry.footerBottom <= viewport.height + 1);
          assert.ok(geometry.width <= viewport.width + 1 && geometry.height <= viewport.height + 1);
          rows.push({ viewport, mode, section: name, geometry });
        }
        const content = await page.content(); for (const secret of secrets) assert.ok(!content.includes(secret), 'Public UI must not expose synthetic stored secrets');
        if (mode === 'readonly') assert.equal(state.posts.length, 0);
        if (mode === 'ready' && [1440, 390].includes(viewport.width)) {
          await openSection(page, '通知'); await save(page, state);
          assert.equal(state.config.upload_drive.enable_upload_file, false);
          assert.equal(state.config.upload_drive.upload_adapter, 'rclone');
          assert.deepEqual(state.config.file_path_prefix, ['media_type', 'chat_title']);
          assert.equal(state.config.upload_drive.webdav_password, secrets[3]);
          assert.equal(state.config.api_hash, secrets[0]);
          assert.deepEqual(state.config.future_option, { preserved: 'unchanged' });
          await openSection(page, '下载规则');
          await setField(page, 'max_download_task', 3); await setField(page, 'max_concurrent_transmissions', 8);
          await setField(page, 'file_name_prefix_split', '_'); await setField(page, 'enable_download_txt', true);
          await save(page, state);
          assert.equal(state.config.max_download_task, 3); assert.equal(state.config.max_concurrent_transmissions, 8);
          assert.equal(state.config.file_name_prefix_split, '_'); assert.equal(state.config.enable_download_txt, true);
          await openSection(page, 'Telegram 连接'); await setField(page, 'proxy.enabled', false); await save(page, state);
          assert.deepEqual(state.config.proxy, {});
          await openSection(page, '消息处理'); await setField(page, 'replace_advertisement_list', ['fixture-ad']);
          await setField(page, 'hide_file_name', true); await save(page, state);
          assert.deepEqual(state.config.replace_advertisement_list, ['fixture-ad']); assert.equal(state.config.hide_file_name, true);
          await openSection(page, '系统与访问');
          const host = field(page, 'web_host'); assert.ok(await host.evaluate(element => element.readOnly || element.disabled));
          await expect(host).toHaveValue('127.0.0.1'); await setField(page, 'language', 'ZH'); await save(page, state);
          assert.equal(state.config.language, 'ZH');
          await openSection(page, '高级配置');
          await setField(page, 'chat', { chat: [{ chat_id: -100111222333, download_filter: 'file_size > 10MB' }] }); await save(page, state);
          assert.equal(state.config.chat[0].last_read_message_id, 91);
          assert.equal(state.config.chat[0].download_filter, 'file_size > 10MB');
          for (const post of state.posts) for (const secret of secrets) assert.ok(!JSON.stringify(post).includes(secret), 'Untouched stored secrets must not be retransmitted');
          assert.equal(state.config.video_classifier.provider, 'modelbest'); assert.equal(state.config.video_classifier.transcribe, false);
          assert.equal(state.unexpected.length, 0);
        }
        assert.deepEqual(errors, []); await context.close(); states.delete(key);
        console.log(`${key}: all eight sections and configuration invariants PASS`);
      }
    }
    const report = process.env.SETTINGS_REPORT;
    if (report) { const file = path.resolve(project, report); assert.ok(file.startsWith(path.join(project, '.cache') + path.sep)); fs.writeFileSync(file, JSON.stringify({ rows }, null, 2), { flag: 'wx' }); }
  } finally {
    if (browser) await browser.close(); for (const stream of streams) stream.end(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
