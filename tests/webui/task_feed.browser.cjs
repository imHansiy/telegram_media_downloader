/* Task list reliability when SSE opens but never delivers task data.
 * Anonymous fixtures only; run after an isolated build:
 * CONFIG_UI_ROOT=.cache/task-feed-build node tests/webui/task_feed.browser.cjs
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { expect } = require('playwright/test');
const project = path.resolve(__dirname, '../..');
assert.ok(process.env.CONFIG_UI_ROOT, 'Select an isolated task-feed build');
const root = path.resolve(project, process.env.CONFIG_UI_ROOT);
assert.ok(root.startsWith(path.join(project, '.cache') + path.sep));
const entry = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const tasks = [
  { chat: '-100123', id: '101', profile_id: 'fixture', filename: 'waiting-demo.mp4', total_size: '1 MB', download_progress: '0', upload_progress: '0', phase: 'pending', state: 'running', status: '等待中', created_ts: 1795000000 },
  { chat: '-100123', id: '102', profile_id: 'fixture', filename: 'upload-failed-demo.mp4', total_size: '2 MB', download_progress: '100', upload_progress: '0', phase: 'upload_failed', state: 'upload_failed', status: '上传失败', created_ts: 1795000010, error: 'Synthetic cloud rate limit 429' },
  { chat: '-100123', id: '103', profile_id: 'fixture', filename: 'downloading-demo.mp4', total_size: '3 MB', download_progress: '35', upload_progress: '0', phase: 'downloading', state: 'running', status: '下载中', created_ts: 1795000020 },
];
const history = [{ chat: '-100123', id: '104', profile_id: 'fixture', filename: 'completed-demo.mp4', total_size: '1 MB', download_progress: '100', upload_progress: '100', phase: 'completed', state: 'finished', status: '已完成', created_ts: 1794000000, completed_ts: 1794000010 }];
const cases = new Map(); const streams = new Set();
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://fixture.invalid'); const state = cases.get(req.headers['x-feed-case']);
  const json = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
  if (!state) return json({}, 400);
  const payload = { version: 'task-feed-fixture', config: { video_classifier: { provider: 'modelbest', model: 'MiniCPM-V-4.7-35B-A3B', text_model: 'MiniCPM5-2B' } }, account: { accounts: [], account: null, session_exists: false, botReceiver: { pollError: state.conflict ? 'Conflict: terminated by other getUpdates request PRIVATE_ERROR_PROBE' : null } } };
  if (url.pathname === '/api/bootstrap') return json(payload);
  if (url.pathname === '/api/account/status') return json(payload.account);
  if (url.pathname === '/stream') {
    state.streamOpened++; res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write(': synthetic stream is open; no task messages\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return;
  }
  if (url.pathname === '/get_download_list') {
    state.snapshotRequests++;
    if (!url.searchParams.has('already_down')) { state.badParameters++; return json([]); }
    const completed = url.searchParams.get('already_down') === 'true';
    if (state.failAll || (completed && state.failHistory)) return json({ status: 'error', message: 'Synthetic list failure' }, 503);
    const response = completed ? history : tasks;
    if (state.delay) return setTimeout(() => json(response), state.delay);
    return json(response);
  }
  if (url.pathname === '/tasks') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(entry.replace('</head>', `<script id="app-bootstrap" type="application/json">${JSON.stringify(payload).replace(/</g, '\\u003c')}</script></head>`));
  }
  if (url.pathname.startsWith('/static/newui/')) {
    const file = path.resolve(root, url.pathname.slice('/static/newui/'.length));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return json({}, 404);
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream' }); return fs.createReadStream(file).pipe(res);
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  state.unexpected.push(url.pathname); return json({}, 404);
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    for (const kind of ['snapshot-without-sse', 'history-failure', 'initial-failure', 'loading']) {
      const state = { streamOpened: 0, snapshotRequests: 0, badParameters: 0, unexpected: [], failAll: kind === 'initial-failure', failHistory: kind === 'history-failure', delay: kind === 'loading' ? 2500 : 0, conflict: kind === 'snapshot-without-sse' };
      cases.set(kind, state);
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { 'x-feed-case': kind }, serviceWorkers: 'block' });
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/tasks'); await page.getByRole('heading', { name: '传输任务', exact: true }).waitFor();
      if (kind === 'loading') {
        await expect(page.getByText('还没有传输任务', { exact: true })).toHaveCount(0);
        await expect(page.getByText('waiting-demo.mp4', { exact: true })).toBeVisible({ timeout: 8000 });
      } else if (kind === 'initial-failure') {
        await expect.poll(() => state.snapshotRequests, { timeout: 8000 }).toBeGreaterThan(0);
        await expect(page.getByText('还没有传输任务', { exact: true })).toHaveCount(0);
        await expect(page.locator('[role="alert"]').filter({ hasText: /任务|读取|更新/ }).first()).toBeVisible({ timeout: 8000 });
      } else {
        for (const row of tasks) await expect(page.getByText(row.filename, { exact: true })).toBeVisible({ timeout: 8000 });
        if (kind === 'snapshot-without-sse') {
          await expect(page.getByText(history[0].filename, { exact: true })).toBeVisible();
          await expect(page.getByText(/JSON 快照更新|最后成功更新/)).toHaveCount(0);
          const diagnostic = page.locator('details.task-connection-diagnostics');
          await expect(diagnostic).toHaveJSProperty('open', false);
          const receiver = diagnostic.getByText(/Bot 接收存在争用/);
          await expect(receiver).not.toBeVisible();
          await diagnostic.locator('summary').click();
          await expect(receiver).toBeVisible();
          await diagnostic.locator('summary').click();
          await expect(receiver).not.toBeVisible();
          state.failAll = true;
          await expect.poll(() => state.snapshotRequests, { timeout: 10000 }).toBeGreaterThan(2);
          for (const row of tasks) await expect(page.getByText(row.filename, { exact: true })).toBeVisible();
          await expect(page.getByText('还没有传输任务', { exact: true })).toHaveCount(0);
          assert.ok(!(await page.locator('body').innerText()).includes('PRIVATE_ERROR_PROBE'), 'Raw receiver errors are not reflected');
        } else await expect(page.getByText(history[0].filename, { exact: true })).toHaveCount(0);
      }
      assert.equal(state.badParameters, 0); assert.deepEqual(state.unexpected, []); assert.deepEqual(errors, []);
      console.log(kind + ': ordinary snapshots restore/retain rows without SSE and distinguish failures from empty data PASS');
      await context.close(); cases.delete(kind);
    }
  } finally {
    await browser.close(); for (const stream of streams) stream.end(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
