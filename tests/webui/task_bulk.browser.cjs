/*
 * Anonymous task-batch browser regression against an explicitly supplied build.
 * The root agent prepares .cache/task-bulk-build; this test never builds/deploys.
 * Run from the project root only, after the test has been reviewed and frozen:
 *   CONFIG_UI_ROOT=.cache/task-bulk-build node tests/webui/task_bulk.browser.cjs
 *
 * Every task, profile, bootstrap, snapshot, stream, and POST below is synthetic.
 * No application server, database, account, model API, Telegram, or cloud is used.
 * No persistent files are created by this test. POST /task_control changes only
 * the in-memory fixture; even delete_remote performs no filesystem operation.
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');
const { expect } = require('playwright/test');

const project = path.resolve(__dirname, '../..');
assert.equal(path.resolve(process.cwd()), project, 'Run this fixture from the project root');
assert.ok(process.env.CONFIG_UI_ROOT, 'The root agent must supply the isolated task-bulk build');
const expectedRoot = path.join(project, '.cache', 'task-bulk-build');
const requestedRoot = path.resolve(project, process.env.CONFIG_UI_ROOT);
assert.equal(requestedRoot, expectedRoot, 'Only .cache/task-bulk-build is an allowed asset input');
const assetRoot = fs.realpathSync(requestedRoot);
assert.ok(assetRoot.startsWith(path.join(fs.realpathSync(project), '.cache') + path.sep), 'Asset symlinks must remain inside the project cache');
const entry = fs.readFileSync(path.join(assetRoot, 'index.html'), 'utf8');

const STATUS = ['pending', 'downloading', 'uploading', 'syncing', 'paused', 'failed', 'upload_failed', 'completed'];
const LABEL = { pending: '等待中', downloading: '下载中', uploading: '上传中', syncing: '处理中', paused: '已暂停', failed: '下载失败', upload_failed: '上传失败', completed: '已完成' };
const PAUSABLE = new Set(['pending', 'downloading', 'uploading', 'syncing']);
const RETRYABLE = new Set(['failed', 'upload_failed']);
const TERMINAL = new Set(['failed', 'upload_failed', 'completed']);
const PRIVATE_ERROR_MARKER = 'SYNTHETIC_UPSTREAM_DETAIL_MUST_NOT_BE_ECHOED';
const clone = value => JSON.parse(JSON.stringify(value));
const taskId = task => `${task.profile_id}:${task.chat}:${task.id}`;
const statusOf = task => task.phase === 'analyzing' ? 'syncing' : task.phase;
const sorted = values => [...values].sort();
const sameIds = (actual, expected, message) => assert.deepEqual(sorted(actual), sorted(expected), message);

function setStatus(task, status) {
  task.phase = status === 'syncing' ? 'analyzing' : status;
  task.state = status === 'completed' ? 'finished' : ['paused', 'failed', 'upload_failed'].includes(status) ? status : 'running';
  task.status = LABEL[status];
  task.phase_label = LABEL[status];
  task.download_progress = ['uploading', 'syncing', 'upload_failed', 'completed'].includes(status) ? '100' : status === 'downloading' ? '37' : '0';
  task.upload_progress = status === 'completed' ? '100' : status === 'uploading' ? '19' : '0';
  task.error = RETRYABLE.has(status) ? 'Synthetic recoverable fixture failure' : '';
}

function fakeTasks(count = 40, matched = 32) {
  return Array.from({ length: count }, (_, index) => {
    const status = STATUS[index % STATUS.length];
    const task = {
      // Each adjacent pair shares chat/message, but has a different profile ID.
      chat: '-100900800700', id: String(700 + Math.floor(index / 2)),
      profile_id: index % 2 ? 'fixture-b' : 'fixture-a',
      filename: `${index < matched ? 'match' : 'extra'}-fixture-${String(index).padStart(3, '0')}-${status}${index < 2 ? '-profile-pair' : ''}-长文件名用于窄屏与名单滚动验证.mp4`,
      total_size: '3 MB', created_ts: 1795000000 + index * 10,
      remote_path: `/fixture-never-opened/media-${index}.mp4`,
      download_speed: status === 'downloading' ? '64 KB' : '0 KB',
      upload_speed: status === 'uploading' ? '32 KB' : '0 KB',
    };
    setStatus(task, status);
    return task;
  });
}

function bootstrap() {
  return {
    version: 'anonymous-task-bulk-fixture',
    config: { video_classifier: { provider: 'modelbest', enable: false, model: 'MiniCPM-V-4.7-35B-A3B', text_model: 'MiniCPM5-2B' } },
    account: { accounts: [], account: null, session_exists: false },
  };
}

const states = new Map();
const streams = new Set();
const summaries = [];
const failures = [];
let origin = '';
let heartbeat;
let browser;

function makeState(name, options = {}) {
  const tasks = fakeTasks(options.count || 40, options.count || 32);
  return {
    name, key: randomUUID(), tasks, initial: clone(tasks), streams: new Set(), pendingResponses: new Set(),
    failBootstrap: options.failBootstrap || false, failTasks: options.failTasks || false,
    pushEnabled: options.silentStream ? false : !options.failTasks,
    delayMs: options.delayMs || 140, posts: [], unexpected: [], validationErrors: [], externalAttempts: [], websocketAttempts: [],
    snapshotRequests: 0, failedSnapshots: 0, bootstrapRequests: 0, failedBootstraps: 0, streamOpened: 0, streamFrames: 0, taskControlRequests: 0,
    active: 0, maxActive: 0, runs: new Map(), currentRun: 'none', failureReplies: new Map(),
  };
}

function snapshot(state) {
  return {
    type: 'update',
    tasks: state.tasks.filter(task => !TERMINAL.has(statusOf(task))),
    history: state.tasks.filter(task => TERMINAL.has(statusOf(task))),
  };
}

function push(state, payload = snapshot(state)) {
  const frame = `data: ${JSON.stringify(payload)}\n\n`;
  for (const response of state.streams) {
    if (!response.destroyed && !response.writableEnded) {
      response.write(frame);
      state.streamFrames++;
    }
  }
}

function json(response, data, status = 200) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}

function beginRun(state, name) {
  assert.equal(state.active, 0, 'A new action snapshot starts only after the previous one settles');
  state.currentRun = name;
  state.runs.set(name, { active: 0, maxActive: 0 });
}

function eligible(task, action) {
  const status = statusOf(task);
  return action === 'pause' ? PAUSABLE.has(status) : action === 'resume' ? status === 'paused' : action === 'reset_upload' ? RETRYABLE.has(status) : ['delete', 'delete_remote'].includes(action);
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://anonymous-fixture.invalid');
  const state = states.get(request.headers['x-task-bulk-case']);
  if (!state) return json(response, { status: 'error', message: 'Unknown anonymous fixture' }, 400);

  if (request.method === 'POST' && url.pathname === '/task_control') {
    state.taskControlRequests++;
    let body = '';
    request.on('data', part => {
      body += part;
      if (body.length > 65536) request.destroy();
    });
    request.on('end', () => {
      let value;
      try { value = JSON.parse(body); }
      catch { state.validationErrors.push('POST body was not JSON'); return json(response, { status: 'error', message: 'Synthetic invalid JSON' }, 400); }
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        state.validationErrors.push('POST body was not a task-control object');
        return json(response, { status: 'error', message: 'Synthetic invalid body' }, 400);
      }
      const id = `${value.profile_id}:${value.chat_id}:${value.message_id}`;
      const task = state.tasks.find(item => taskId(item) === id);
      const allowedKeys = ['action', 'chat_id', 'message_id', 'profile_id'];
      if (!task || typeof value.profile_id !== 'string' || typeof value.chat_id !== 'string' || typeof value.message_id !== 'string' || !['pause', 'resume', 'reset_upload', 'delete', 'delete_remote'].includes(value.action) || Object.keys(value).some(key => !allowedKeys.includes(key))) {
        state.validationErrors.push('POST lost its exact fake profile/chat/message identity or action contract');
        return json(response, { status: 'error', message: 'Synthetic invalid identity' }, 400);
      }
      if (!eligible(task, value.action)) state.validationErrors.push(`An ineligible fake ${statusOf(task)} received ${value.action}`);
      const run = state.runs.get(state.currentRun);
      if (!run) state.validationErrors.push('POST occurred outside an explicitly started action snapshot');
      const record = { run: state.currentRun, id, action: value.action, body: clone(value), startStatus: statusOf(task), started: Date.now(), finished: null, status: null, success: false, responseAborted: false };
      state.posts.push(record);
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      if (run) { run.active++; run.maxActive = Math.max(run.maxActive, run.active); }
      let finish;
      const completion = new Promise(resolve => { finish = resolve; });
      state.pendingResponses.add(completion);
      setTimeout(() => {
        const reply = state.failureReplies.get(id);
        if (!eligible(task, value.action) && !reply) {
          record.status = 409;
          json(response, { status: 'error', message: 'Synthetic state conflict' }, 409);
        } else if (reply) {
          record.status = reply.httpStatus;
          json(response, { status: reply.successFalse ? 'success' : 'error', success: false, message: PRIVATE_ERROR_MARKER + ' ' + 'x'.repeat(1024) }, reply.httpStatus);
        } else {
          record.status = 200;
          record.success = true;
          if (value.action === 'pause') setStatus(task, 'paused');
          else if (value.action === 'resume') setStatus(task, 'pending');
          else if (value.action === 'reset_upload') {
            setStatus(task, 'pending');
            task.download_progress = '100';
          } else {
            // Record deletion and remote deletion are equally in-memory only.
            state.tasks = state.tasks.filter(item => taskId(item) !== id);
          }
          json(response, { status: 'success', success: true, message: 'Synthetic operation completed' });
          if (state.pushEnabled) push(state);
        }
        record.finished = Date.now();
        record.responseAborted = response.destroyed && !response.writableEnded;
        state.active--;
        if (run) run.active--;
        state.pendingResponses.delete(completion);
        finish();
      }, state.delayMs);
    });
    return;
  }

  if (request.method !== 'GET') {
    state.unexpected.push(request.method + ' ' + url.pathname);
    return json(response, { status: 'error', message: 'Fixture endpoint not implemented' }, 404);
  }
  if (url.pathname === '/api/bootstrap') {
    state.bootstrapRequests++;
    if (state.failBootstrap) { state.failedBootstraps++; return json(response, { status: 'error', message: 'Synthetic bootstrap read failure' }, 503); }
    return json(response, bootstrap());
  }
  if (url.pathname === '/api/account/status') return json(response, bootstrap().account);
  if (url.pathname === '/get_download_list') {
    state.snapshotRequests++;
    const history = url.searchParams.get('already_down');
    if (!['false', 'true'].includes(history)) {
      state.validationErrors.push('Task-feed GET omitted a valid already_down flag');
      return json(response, { status: 'error', message: 'Synthetic invalid snapshot flag' }, 400);
    }
    if (state.failTasks) {
      state.failedSnapshots++;
      return json(response, { status: 'error', message: 'Synthetic task snapshot read failure' }, 503);
    }
    // Both task-feed GET paths return valid JSON arrays, never undefined/HTML.
    return json(response, history === 'true' ? snapshot(state).history : snapshot(state).tasks);
  }
  if (url.pathname === '/stream') {
    state.streamOpened++;
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
    response.write(': anonymous fixture stream; GET snapshots bootstrap the list\n\n');
    state.streams.add(response); streams.add(response);
    response.on('close', () => { state.streams.delete(response); streams.delete(response); });
    return;
  }
  if (url.pathname === '/tasks') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return response.end(entry.replace('</head>', `<script id="app-bootstrap" type="application/json">${JSON.stringify(bootstrap()).replace(/</g, '\\u003c')}</script></head>`));
  }
  if (url.pathname.startsWith('/static/newui/')) {
    const file = path.resolve(assetRoot, url.pathname.slice('/static/newui/'.length));
    if (!file.startsWith(assetRoot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile() || !fs.realpathSync(file).startsWith(assetRoot + path.sep)) return json(response, {}, 404);
    response.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream' });
    return fs.createReadStream(file).pipe(response);
  }
  if (url.pathname === '/favicon.ico') { response.writeHead(204); return response.end(); }
  state.unexpected.push(request.method + ' ' + url.pathname);
  return json(response, { status: 'error', message: 'Fixture endpoint not implemented' }, 404);
});

const select = (page, scope) => page.locator(`[data-bulk-select="${scope}"]`);
const action = (page, name) => page.locator(`[data-bulk-action="${name}"]`);
const checkboxes = page => page.locator('input[type="checkbox"][data-task-selection-id]');
const footer = page => page.locator('.table-footer');
const previous = page => footer(page).getByRole('button', { name: '上一页任务', exact: true });
const next = page => footer(page).getByRole('button', { name: '下一页任务', exact: true });
const progress = page => page.locator('[data-bulk-progress]');
const postsIn = (state, name = state.currentRun) => state.posts.filter(record => record.run === name);
const idsFor = tasks => tasks.map(taskId);
const matching = state => state.tasks.filter(task => task.filename.startsWith('match-fixture-'));

async function frames(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function visibleIds(page) {
  return checkboxes(page).evaluateAll(elements => elements.map(element => element.getAttribute('data-task-selection-id')));
}
async function pageStep(page, button) {
  const before = await visibleIds(page);
  await button.click();
  await expect.poll(() => visibleIds(page)).not.toEqual(before);
}
async function firstPage(page) {
  for (let guard = 0; await previous(page).isEnabled(); guard++) {
    assert.ok(guard < 30, 'Synthetic pagination remains bounded');
    await pageStep(page, previous(page));
  }
}
async function allSelection(page) {
  await firstPage(page);
  const found = []; const selected = [];
  for (let guard = 0; ; guard++) {
    assert.ok(guard < 30, 'Synthetic pagination remains bounded');
    const rows = await checkboxes(page).evaluateAll(elements => elements.map(element => ({ id: element.getAttribute('data-task-selection-id'), checked: element.checked })));
    rows.forEach(row => { found.push(row.id); if (row.checked) selected.push(row.id); });
    if (!(await next(page).isEnabled())) break;
    await pageStep(page, next(page));
  }
  assert.equal(new Set(found).size, found.length, 'Profile-qualified row IDs are unique across all pages');
  await firstPage(page);
  return selected;
}
async function bulkMode(page) {
  await page.getByRole('button', { name: '批量操作', exact: true }).click();
  await expect(select(page, 'page')).toBeVisible();
  await expect(select(page, 'filtered')).toBeVisible();
  await expect(select(page, 'clear')).toBeVisible();
  for (const name of ['pause', 'resume', 'reset_upload', 'delete']) {
    await expect(action(page, name)).toHaveCount(1);
    await expect(action(page, name)).toBeDisabled();
  }
}
async function searchMatch(page) { await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('match-fixture-'); }
async function clearSelection(page) {
  await select(page, 'clear').click();
  sameIds(await allSelection(page), [], 'Clear selection clears the entire filtered range across pages');
}
async function noPosts(page, state, message) {
  await frames(page);
  assert.equal(state.taskControlRequests, 0, message);
  assert.equal(state.posts.length, 0, message);
}
async function waitFinished(page, state, expectedCount) {
  await expect.poll(() => postsIn(state).length, { timeout: 15000 }).toBe(expectedCount);
  await expect.poll(() => postsIn(state).filter(record => record.finished !== null).length, { timeout: 15000 }).toBe(expectedCount);
  await expect.poll(() => state.active, { timeout: 15000 }).toBe(0);
  await expect.poll(async () => {
    const stop = page.locator('[data-bulk-stop]');
    return !(await stop.count()) || !(await stop.isVisible()) || await stop.isDisabled();
  }, { timeout: 15000 }).toBe(true);
  await expect(progress(page)).toBeVisible();
  await frames(page);
}
function assertRun(state, expectedIds, name, expectedFailures = 0) {
  const records = postsIn(state, name);
  sameIds(records.map(record => record.id), expectedIds, `${name}: only the frozen eligible fake IDs receive POST`);
  assert.equal(new Set(records.map(record => record.id)).size, records.length, `${name}: each selected identity is dispatched at most once`);
  assert.equal(records.filter(record => !record.success).length, expectedFailures, `${name}: failure responses are not successes`);
  assert.ok(state.runs.get(name).maxActive <= 2, `${name}: at most two POSTs are active for one action snapshot`);
  for (const record of records) {
    assert.ok(record.finished !== null, 'Already dispatched requests finish normally');
    assert.equal(record.responseAborted, false, 'The fixture sees no aborted in-flight POST');
    assert.ok(record.finished - record.started >= state.delayMs - 15, 'Concurrency was measured with genuinely delayed responses');
    assert.equal(`${record.body.profile_id}:${record.body.chat_id}:${record.body.message_id}`, record.id, 'Existing task-control body preserves profile identity');
  }
}
async function notAllSucceeded(page) {
  await expect(progress(page)).not.toContainText(/全部成功|全部任务(?:已)?(?:成功|完成)|所有任务(?:已)?(?:成功|完成)/);
}
async function failureVisible(page, task) {
  const failed = page.locator('[data-bulk-failures]');
  await expect(failed).toBeVisible();
  await expect(failed.getByText(task.filename, { exact: true })).toBeVisible();
  await expect(failed).toContainText(/失败|未确认/);
  assert.ok(!(await page.locator('body').innerText()).includes(PRIVATE_ERROR_MARKER), 'Untrusted per-item response details are not reflected into the UI');
}
async function confirmSnapshot(dialog, tasks) {
  const list = dialog.getByRole('list');
  await expect(list).toHaveCount(1);
  await expect(list.getByRole('listitem')).toHaveCount(tasks.length);
  for (const task of tasks) await expect(list.getByText(task.filename, { exact: true })).toHaveCount(1);
  return list;
}
async function layout(page, viewport, modal = null) {
  const metrics = await page.evaluate(() => {
    const documentWidth = document.documentElement.scrollWidth;
    const bodyWidth = document.body.scrollWidth;
    const viewportWidth = window.innerWidth;
    const nodes = [...document.querySelectorAll('.table-footer, .task-toolbar, [data-bulk-action], [data-bulk-select]')]
      .filter(element => element.getClientRects().length)
      .map(element => { const rect = element.getBoundingClientRect(); return { label: element.getAttribute('data-bulk-action') || element.getAttribute('data-bulk-select') || element.className, left: rect.left, right: rect.right }; });
    return { documentWidth, bodyWidth, viewportWidth, nodes };
  });
  assert.ok(metrics.documentWidth <= viewport.width + 1 && metrics.bodyWidth <= viewport.width + 1, `No horizontal page overflow at ${viewport.width}px: ${JSON.stringify(metrics)}`);
  for (const node of metrics.nodes) assert.ok(node.left >= -1 && node.right <= viewport.width + 1, `Visible ${node.label} stays inside the ${viewport.width}px viewport`);
  await expect(footer(page)).toBeVisible();
  if (modal) {
    const box = await modal.boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= viewport.width + 1 && box.y >= -1 && box.y + box.height <= viewport.height + 1, 'Modal fits both horizontal and vertical viewport bounds');
    const list = modal.getByRole('list');
    const scrolling = await list.evaluate(element => {
      const nodes = [element]; let parent = element.parentElement;
      while (parent && parent.getAttribute('role') !== 'dialog') { nodes.push(parent); parent = parent.parentElement; }
      const owner = nodes.find(node => ['auto', 'scroll'].includes(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1);
      if (!owner) return { scrollable: false, moved: false };
      const before = owner.scrollTop; owner.scrollTop = owner.scrollHeight;
      const moved = owner.scrollTop > before; owner.scrollTop = 0;
      return { scrollable: true, moved };
    });
    assert.equal(scrolling.scrollable, true, 'The long confirmation name list has a bounded vertical scroll owner');
    assert.equal(scrolling.moved, true, 'The confirmation list actually scrolls to its later names');
    const confirm = modal.locator('[data-bulk-confirm]');
    await confirm.scrollIntoViewIfNeeded();
    await expect(confirm).toBeVisible();
    const confirmBox = await confirm.boundingBox();
    assert.ok(confirmBox && confirmBox.x >= -1 && confirmBox.x + confirmBox.width <= viewport.width + 1 && confirmBox.y >= -1 && confirmBox.y + confirmBox.height <= viewport.height + 1, 'Modal confirmation remains reachable on the narrow screen');
  }
  return { width: viewport.width, documentWidth: metrics.documentWidth, bodyWidth: metrics.bodyWidth };
}

async function selectionCase(page, state, viewport) {
  await bulkMode(page);
  await expect(checkboxes(page)).toHaveCount(15);
  const first = await visibleIds(page);
  assert.equal(first.length, 15);
  await select(page, 'page').click();
  sameIds(await allSelection(page), first, 'Select current page selects exactly 15 records, not later pages');
  await pageStep(page, next(page));
  await expect(page.locator('input[type="checkbox"][data-task-selection-id]:checked')).toHaveCount(0);
  await expect(previous(page)).toBeEnabled();
  await firstPage(page);
  await clearSelection(page);
  await searchMatch(page);
  await select(page, 'filtered').click();
  sameIds(await allSelection(page), idsFor(matching(state)), 'Select filtered results includes all 32 matching records across pages');
  await clearSelection(page);
  await noPosts(page, state, 'Selecting, paginating, filtering, and clearing issue no task-control POST');
  const completed = state.tasks.find(task => statusOf(task) === 'completed');
  await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill(completed.filename);
  await expect(checkboxes(page)).toHaveCount(1);
  const row = page.locator('article.task-record').filter({ has: page.getByText(completed.filename, { exact: true }) });
  await expect(row.getByRole('button', { name: '预览已完成文件', exact: true })).toBeVisible();
  await checkboxes(page).check();
  await checkboxes(page).uncheck();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.task-expanded')).toHaveCount(0);
  await noPosts(page, state, 'Row checkbox clicks neither open preview/delete nor dispatch an action');
  await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('');
  await expect(next(page)).toBeEnabled();
  state.layout = await layout(page, viewport);
}

async function pauseResumeCase(page, state) {
  await bulkMode(page); await searchMatch(page); await select(page, 'filtered').click();
  const chosen = clone(matching(state));
  const pausable = chosen.filter(task => PAUSABLE.has(statusOf(task)));
  assert.equal(pausable.length, 16);
  beginRun(state, 'pause'); await action(page, 'pause').click();
  await waitFinished(page, state, pausable.length); assertRun(state, idsFor(pausable), 'pause');
  assert.ok(postsIn(state, 'pause').every(record => record.action === 'pause'));
  sameIds(await allSelection(page), idsFor(chosen.filter(task => !PAUSABLE.has(statusOf(task)))), 'Pause removes successes and retains non-applicable selections');
  assert.ok(pausable.every(item => statusOf(state.tasks.find(task => taskId(task) === taskId(item))) === 'paused'));
  await clearSelection(page);
  await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('');
  await page.locator('#tab-filter-paused').click(); await select(page, 'filtered').click();
  const paused = clone(state.tasks.filter(task => statusOf(task) === 'paused'));
  assert.equal(paused.length, 21, 'The 16 paused matches plus all five originally paused fixture records are selected');
  beginRun(state, 'resume'); await action(page, 'resume').click();
  await waitFinished(page, state, paused.length); assertRun(state, idsFor(paused), 'resume');
  assert.ok(postsIn(state, 'resume').every(record => record.startStatus === 'paused' && record.action === 'resume'));
  await page.locator('#tab-filter-all').click();
  sameIds(await allSelection(page), [], 'Resume clears only its successfully handled selection snapshot');
}

async function retryCase(page, state) {
  await bulkMode(page); await searchMatch(page); await select(page, 'filtered').click();
  const chosen = clone(matching(state)); const retryable = chosen.filter(task => RETRYABLE.has(statusOf(task)));
  assert.equal(retryable.length, 8);
  await action(page, 'reset_upload').click();
  let dialog = page.getByRole('dialog', { name: '确认批量重试', exact: true });
  await expect(dialog).toBeVisible(); await confirmSnapshot(dialog, chosen);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0); await noPosts(page, state, 'Retry confirmation cancellation sends no POST');
  await action(page, 'reset_upload').click(); dialog = page.getByRole('dialog', { name: '确认批量重试', exact: true });
  beginRun(state, 'reset_upload'); await dialog.locator('[data-bulk-confirm]').click();
  await waitFinished(page, state, retryable.length); assertRun(state, idsFor(retryable), 'reset_upload');
  assert.ok(postsIn(state).every(record => RETRYABLE.has(record.startStatus) && record.action === 'reset_upload'));
  sameIds(await allSelection(page), idsFor(chosen.filter(task => !RETRYABLE.has(statusOf(task)))), 'Mixed retry resets only failed/upload_failed and retains the other choices');
  await notAllSucceeded(page);
}

async function defaultDeleteCase(page, state, viewport) {
  await bulkMode(page); await select(page, 'filtered').click(); const chosen = clone(state.tasks);
  await action(page, 'delete').click(); const dialog = page.getByRole('dialog', { name: '确认批量删除', exact: true });
  await expect(dialog).toBeVisible(); await confirmSnapshot(dialog, chosen);
  await expect(dialog.getByRole('checkbox', { name: '同时删除云盘文件', exact: true })).not.toBeChecked();
  await noPosts(page, state, 'Opening delete confirmation issues no POST');
  state.layout = await layout(page, viewport, dialog);
  beginRun(state, 'delete'); await dialog.locator('[data-bulk-confirm]').click();
  await waitFinished(page, state, chosen.length); assertRun(state, idsFor(chosen), 'delete');
  assert.ok(postsIn(state).every(record => record.action === 'delete'), 'Default delete never sends delete_remote');
  assert.equal(state.tasks.length, 0, 'Default deletion only clears fake task state');
  await expect(page.locator('article.task-record')).toHaveCount(0);
  sameIds(await allSelection(page), [], 'Successful deletes clear their selections');
}

async function remoteDeleteCase(page, state) {
  await bulkMode(page); await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('profile-pair');
  await select(page, 'filtered').click(); const chosen = clone(state.tasks.filter(task => task.filename.includes('profile-pair')));
  assert.equal(chosen.length, 2); assert.equal(chosen[0].chat, chosen[1].chat); assert.equal(chosen[0].id, chosen[1].id); assert.notEqual(taskId(chosen[0]), taskId(chosen[1]));
  await action(page, 'delete').click(); let dialog = page.getByRole('dialog', { name: '确认批量删除', exact: true });
  await expect(dialog.getByRole('checkbox', { name: '同时删除云盘文件', exact: true })).not.toBeChecked();
  await dialog.getByRole('checkbox', { name: '同时删除云盘文件', exact: true }).check();
  await dialog.getByRole('button', { name: '取消', exact: true }).click(); await noPosts(page, state, 'Explicit remote choice followed by cancel sends no POST');
  await action(page, 'delete').click(); dialog = page.getByRole('dialog', { name: '确认批量删除', exact: true });
  await expect(dialog.getByRole('checkbox', { name: '同时删除云盘文件', exact: true })).not.toBeChecked();
  await dialog.getByRole('checkbox', { name: '同时删除云盘文件', exact: true }).check();
  beginRun(state, 'delete_remote'); await dialog.locator('[data-bulk-confirm]').click();
  await waitFinished(page, state, 2); assertRun(state, idsFor(chosen), 'delete_remote');
  assert.ok(postsIn(state).every(record => record.action === 'delete_remote'), 'delete_remote is sent only after the explicit checkbox choice');
  assert.equal(new Set(postsIn(state).map(record => record.body.profile_id)).size, 2, 'Same-chat/same-message records remain isolated by the existing profile_id body');
}

async function partialCase(page, state, successFalse = false) {
  assert.equal(typeof successFalse, 'boolean', 'Partial-failure mode is an explicit boolean, never the scenario viewport');
  await bulkMode(page);
  if (successFalse) await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('profile-pair'); else await searchMatch(page);
  await select(page, 'filtered').click();
  const chosen = clone(successFalse ? state.tasks.filter(task => task.filename.includes('profile-pair')) : matching(state));
  const pausable = chosen.filter(task => PAUSABLE.has(statusOf(task))); const failed = pausable[0];
  assert.equal(chosen.length, successFalse ? 2 : 32, 'Each partial-failure scenario uses its intended full selection');
  assert.equal(pausable.length, successFalse ? 2 : 16, 'HTTP 409 exercises 16 eligible items; HTTP 200 false exercises both profile siblings');
  state.failureReplies.set(taskId(failed), { httpStatus: successFalse ? 200 : 409, successFalse });
  beginRun(state, successFalse ? 'http200-success-false' : 'partial409'); await action(page, 'pause').click();
  await waitFinished(page, state, pausable.length); assertRun(state, idsFor(pausable), state.currentRun, 1);
  assert.equal(postsIn(state).filter(record => record.status === (successFalse ? 200 : 409) && !record.success).length, 1);
  assert.equal(postsIn(state).length, successFalse ? 2 : 16, 'The intended eligible batch is fully dispatched despite one partial failure');
  assert.equal(postsIn(state).filter(record => record.status === 409).length, successFalse ? 0 : 1, 'Exactly one real synthetic HTTP 409 is exercised in its own scenario');
  assert.equal(postsIn(state).filter(record => record.status === 200 && !record.success).length, successFalse ? 1 : 0, 'HTTP 200 success:false is isolated from the 409 scenario');
  assert.equal(postsIn(state).filter(record => record.status === 200 && record.success).length, successFalse ? 1 : 15, 'All other eligible items continue successfully');
  const successful = new Set(postsIn(state).filter(record => record.success).map(record => record.id));
  sameIds(await allSelection(page), idsFor(chosen).filter(id => !successful.has(id)), 'A per-item failure stays checked while every other eligible success continues and clears');
  await failureVisible(page, failed); await notAllSucceeded(page);
}

async function waitFirstWorkers(page, state) {
  await expect.poll(() => state.posts.length, { timeout: 5000, intervals: [10, 25, 50] }).toBe(2);
  assert.equal(state.active, 2, 'The delayed fixture has both worker requests in flight before the intervention');
  for (const scope of ['page', 'filtered', 'clear']) await expect(select(page, scope)).toBeDisabled();
  for (const name of ['pause', 'resume', 'reset_upload', 'delete']) await expect(action(page, name)).toBeDisabled();
  await expect(checkboxes(page).first()).toBeDisabled();
  await expect(page.getByRole('textbox', { name: '搜索任务', exact: true })).toBeDisabled();
  await expect(next(page)).toBeDisabled();
}

async function stopCase(page, state) {
  await bulkMode(page); await searchMatch(page); await select(page, 'filtered').click(); const chosen = clone(matching(state));
  beginRun(state, 'stop'); await action(page, 'pause').click(); await waitFirstWorkers(page, state);
  const issued = postsIn(state).map(record => record.id);
  await page.locator('[data-bulk-stop]').click();
  await waitFinished(page, state, 2); assertRun(state, issued, 'stop');
  sameIds(await allSelection(page), idsFor(chosen).filter(id => !issued.includes(id)), 'Stop preserves every unstarted selection and clears only finished in-flight successes');
  assert.equal(postsIn(state).length, 2, 'Stop does not dispatch any pending requests');
  await expect(progress(page)).toContainText(/停止|未启动|未发送/); await notAllSucceeded(page);
}

async function queuedStatusCase(page, state) {
  await bulkMode(page); await searchMatch(page); await select(page, 'filtered').click(); const chosen = clone(matching(state));
  beginRun(state, 'queued-status-change'); await action(page, 'pause').click(); await waitFirstWorkers(page, state);
  const issued = postsIn(state).map(record => record.id);
  const changed = state.tasks.filter(task => task.filename.startsWith('match-fixture-') && PAUSABLE.has(statusOf(task)) && !issued.includes(taskId(task)));
  assert.equal(changed.length, 14);
  changed.forEach(task => setStatus(task, 'completed')); push(state);
  await expect(page.locator('.task-record .status-pill.completed').first()).toBeVisible();
  await waitFinished(page, state, 2); assertRun(state, issued, 'queued-status-change');
  assert.ok(!postsIn(state).some(record => idsFor(changed).includes(record.id)), 'Tasks completed after the selection snapshot never receive pause');
  sameIds(await allSelection(page), idsFor(chosen).filter(id => !issued.includes(id)), 'Changed-status skipped choices remain available for review');
  await expect(progress(page)).toContainText(/跳过/); await notAllSucceeded(page);
}

async function midReadOnlyCase(page, state) {
  await bulkMode(page); await searchMatch(page); await select(page, 'filtered').click(); const chosen = clone(matching(state));
  beginRun(state, 'read-only-mid-batch'); await action(page, 'pause').click(); await waitFirstWorkers(page, state);
  const issued = postsIn(state).map(record => record.id);
  state.failTasks = true; state.pushEnabled = false;
  // Valid JSON, deliberately invalid array shapes: the reader retains rows and
  // immediately changes its public readOnly/hasSnapshot state, without a DB.
  push(state, { type: 'update', tasks: null, history: null });
  await expect(page.locator('[role="alert"]').filter({ hasText: /任务|快照|格式/ }).first()).toBeVisible();
  await waitFinished(page, state, 2); assertRun(state, issued, 'read-only-mid-batch');
  sameIds(await allSelection(page), idsFor(chosen).filter(id => !issued.includes(id)), 'Read-only transition keeps unstarted selections, without cancelling issued requests');
  assert.equal(postsIn(state).length, 2, 'Read-only transition blocks every queued dispatch');
  await expect(progress(page)).toContainText(/只读|未启动|未发送/); await notAllSucceeded(page);
}

async function initialReadFailureCase(page, state) {
  await expect.poll(() => state.failedSnapshots, { timeout: 8000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('[role="alert"]').filter({ hasText: /任务|快照|读取/ }).first()).toBeVisible();
  const toggle = page.getByRole('button', { name: '批量操作', exact: true });
  await expect(toggle).toBeDisabled(); await toggle.evaluate(element => element.click());
  await expect(page.getByText('还没有传输任务', { exact: true })).toHaveCount(0);
  await noPosts(page, state, 'Without either valid snapshot, all batch operations remain disabled');
}

async function lateReadFailureCase(page, state) {
  await bulkMode(page); await select(page, 'page').click(); const chosen = await visibleIds(page);
  state.failTasks = true;
  await expect.poll(() => state.failedSnapshots, { timeout: 9000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('[role="alert"]').filter({ hasText: /任务|快照|读取/ }).first()).toBeVisible();
  for (const name of ['pause', 'resume', 'reset_upload', 'delete']) {
    await expect(action(page, name)).toBeDisabled(); await action(page, name).evaluate(element => element.click());
  }
  await expect(checkboxes(page).first()).toBeDisabled();
  sameIds(await allSelection(page), chosen, 'Read failure retains the last good snapshot and its selection');
  await noPosts(page, state, 'Fresh rows turning read-only issue no task-control POST');
}

async function bootstrapFailurePositiveCase(page, state) {
  await expect.poll(() => state.failedBootstraps, { timeout: 8000 }).toBeGreaterThanOrEqual(1);
  // The established task-feed contract is independent of configuration loading:
  // a valid, fresh task snapshot is writable even when bootstrap alone fails.
  await bulkMode(page); await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('profile-pair'); await select(page, 'filtered').click();
  const chosen = clone(state.tasks.filter(task => task.filename.includes('profile-pair')));
  beginRun(state, 'bootstrap-failed-fresh-tasks'); await action(page, 'pause').click();
  await waitFinished(page, state, 2); assertRun(state, idsFor(chosen), 'bootstrap-failed-fresh-tasks');
}

async function disappearanceCase(page, state) {
  await bulkMode(page); await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('profile-pair'); await select(page, 'filtered').click();
  const chosen = clone(state.tasks.filter(task => task.filename.includes('profile-pair'))); const removed = chosen[1]; const retained = chosen[0];
  state.tasks = state.tasks.filter(task => taskId(task) !== taskId(removed)); push(state);
  await expect(checkboxes(page)).toHaveCount(1);
  sameIds(await allSelection(page), [taskId(retained)], 'A disappeared task is pruned without selecting its other-profile sibling');
  setStatus(state.tasks.find(task => taskId(task) === taskId(retained)), 'completed'); push(state);
  await expect(page.locator('.task-record .status-pill.completed')).toBeVisible();
  await expect(action(page, 'pause')).toBeDisabled(); await action(page, 'pause').evaluate(element => element.click());
  await noPosts(page, state, 'A newly completed selected row is no longer eligible for pause');
}

async function newArrivalCase(page, state) {
  await bulkMode(page); await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill('profile-pair'); await select(page, 'filtered').click();
  const chosen = clone(state.tasks.filter(task => task.filename.includes('profile-pair')));
  await action(page, 'delete').click(); const dialog = page.getByRole('dialog', { name: '确认批量删除', exact: true }); await confirmSnapshot(dialog, chosen);
  const arrival = clone(state.tasks[2]); arrival.id = '999991'; arrival.filename = 'match-fixture-new-arrival-profile-pair.mp4';
  state.tasks.push(arrival); push(state);
  await expect(checkboxes(page)).toHaveCount(3);
  await expect(dialog.getByRole('list').getByRole('listitem')).toHaveCount(2);
  beginRun(state, 'frozen-selection-new-arrival'); await dialog.locator('[data-bulk-confirm]').click();
  await waitFinished(page, state, 2); assertRun(state, idsFor(chosen), 'frozen-selection-new-arrival');
  assert.ok(state.tasks.some(task => taskId(task) === taskId(arrival)), 'An unselected task arriving during the dialog is not deleted');
}

async function selectionLimitCase(page, state, viewport) {
  await footer(page).getByRole('combobox', { name: '每页任务数', exact: true }).selectOption('60');
  await bulkMode(page); await expect(checkboxes(page)).toHaveCount(60); await select(page, 'filtered').click();
  const selected = await allSelection(page);
  assert.equal(selected.length, 200, 'A 240-record filtered result selects exactly the visible batch limit of 200');
  assert.ok(selected.every(id => state.tasks.some(task => taskId(task) === id)), 'The capped selection contains only fake full-profile IDs');
  await expect(page.getByText(/最多\s*200|上限[^\n]*200|200[^\n]*上限/).first()).toBeVisible();
  state.layout = await layout(page, viewport);
  await clearSelection(page); await noPosts(page, state, 'The selection cap and clearing are pure client selection operations');
}

const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 320, height: 568 };
const scenarios = [
  { name: 'selection-and-pagination-desktop', viewport: DESKTOP, check: selectionCase },
  { name: 'selection-and-pagination-320', viewport: MOBILE, check: selectionCase },
  { name: 'pause-eligible-and-resume-paused', check: pauseResumeCase },
  { name: 'mixed-retry-confirm-and-cancel', check: retryCase },
  { name: 'delete-default-records-only-desktop', viewport: DESKTOP, check: defaultDeleteCase },
  { name: 'delete-default-records-only-320', viewport: MOBILE, check: defaultDeleteCase },
  { name: 'delete-remote-explicit-profile-pair', check: remoteDeleteCase },
  { name: 'partial409-continues-retains-failure', check: (page, state) => partialCase(page, state, false) },
  { name: 'http200-success-false-is-failure', check: (page, state) => partialCase(page, state, true) },
  { name: 'stop-pending-keeps-inflight', options: { delayMs: 1200 }, check: stopCase },
  { name: 'queued-completion-rechecks-eligibility', options: { delayMs: 1200 }, check: queuedStatusCase },
  { name: 'readonly-mid-batch-keeps-inflight', options: { delayMs: 1200 }, check: midReadOnlyCase },
  { name: 'initial-task-snapshots-readfail', options: { failTasks: true }, check: initialReadFailureCase },
  { name: 'last-good-snapshot-turns-readonly-320', viewport: MOBILE, options: { silentStream: true }, check: lateReadFailureCase },
  { name: 'bootstrap503-with-fresh-tasks-remains-writable', options: { failBootstrap: true }, check: bootstrapFailurePositiveCase },
  { name: 'disappearance-and-completed-selection', check: disappearanceCase },
  { name: 'new-arrival-not-in-frozen-delete', check: newArrivalCase },
  { name: 'selection-limit-200-not-silent-320', viewport: MOBILE, options: { count: 240 }, check: selectionLimitCase },
];

async function runScenario(scenario) {
  const viewport = scenario.viewport || DESKTOP;
  const state = makeState(scenario.name, scenario.options);
  states.set(state.key, state);
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', extraHTTPHeaders: { 'x-task-bulk-case': state.key }, serviceWorkers: 'block' });
  // Route isolation applies before any page exists. Nothing ever reaches :5000.
  await context.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.protocol === 'http:' && target.origin === origin) return route.continue();
    state.externalAttempts.push(target.protocol + '//' + target.host);
    return route.abort('blockedbyclient');
  });
  await context.routeWebSocket('**/*', socket => {
    state.websocketAttempts.push('blocked fixture WebSocket');
    socket.close({ code: 1008, reason: 'All fixture WebSockets are blocked' });
  });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let passed = false;
  try {
    await page.goto(origin + '/tasks');
    await page.getByRole('heading', { name: '传输任务', exact: true }).waitFor();
    await expect.poll(() => state.snapshotRequests, { timeout: 8000 }).toBeGreaterThanOrEqual(2);
    if (!state.failTasks) {
      await expect(page.locator('article.task-record')).toHaveCount(15, { timeout: 8000 });
      await expect(page.getByRole('button', { name: '批量操作', exact: true })).toBeEnabled();
    }
    await scenario.check(page, state, viewport);
    assert.equal(state.taskControlRequests, state.posts.length, 'Every fake task-control POST is accounted for, including malformed attempts');
    assert.deepEqual(state.validationErrors, [], 'All fake POST bodies and GET snapshot flags obey the existing contract');
    assert.deepEqual(state.unexpected, [], 'No preview, configuration write, or unimplemented endpoint was requested');
    assert.deepEqual(state.externalAttempts, [], 'No external network request was attempted');
    assert.deepEqual(state.websocketAttempts, [], 'The task fixture needs no WebSocket');
    assert.deepEqual(errors, [], 'The task page has no uncaught JavaScript error');
    assert.ok(state.maxActive <= 2, 'No scenario exceeds two active task-control requests');
    passed = true;
  } catch (error) {
    failures.push({ name: scenario.name, message: error.message });
    console.error(`FAIL ${scenario.name}: ${error.stack || error}`);
  } finally {
    await context.close();
    await Promise.allSettled([...state.pendingResponses]);
    for (const response of state.streams) response.end();
    states.delete(state.key);
    const byAction = {};
    for (const record of state.posts) byAction[record.action] = (byAction[record.action] || 0) + 1;
    const summary = { case: scenario.name, result: passed ? 'PASS' : 'FAIL', fakePOST: state.taskControlRequests, byAction, maxActive: state.maxActive, http409: state.posts.filter(record => record.status === 409).length, http200SuccessFalse: state.posts.filter(record => record.status === 200 && !record.success).length, snapshotJSON: state.snapshotRequests, sseFrames: state.streamFrames, unexpected: state.unexpected.length, externalBlocked: state.externalAttempts.length, websocketBlocked: state.websocketAttempts.length, ...(state.layout ? { layout: state.layout } : {}) };
    summaries.push(summary);
    console.log(JSON.stringify(summary));
  }
}

(async () => {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  assert.notEqual(server.address().port, 5000, 'The anonymous fixture never uses the real task-service port');
  heartbeat = setInterval(() => {
    for (const state of states.values()) {
      if (state.pushEnabled) push(state);
      else for (const response of state.streams) if (!response.destroyed && !response.writableEnded) response.write(': anonymous fixture heartbeat, no task arrays\n\n');
    }
  }, 250);
  try {
    browser = await chromium.launch({ headless: true });
    for (const scenario of scenarios) await runScenario(scenario);
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    if (browser) await browser.close();
    for (const response of streams) response.end();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  const byAction = {};
  summaries.forEach(summary => { for (const [name, count] of Object.entries(summary.byAction)) byAction[name] = (byAction[name] || 0) + count; });
  console.log('TASK_BULK_SUMMARY ' + JSON.stringify({ scenarios: summaries.length, passed: summaries.filter(summary => summary.result === 'PASS').length, failed: failures.length, fakePOST: summaries.reduce((sum, summary) => sum + summary.fakePOST, 0), byAction, maxActive: Math.max(0, ...summaries.map(summary => summary.maxActive)), http409: summaries.reduce((sum, summary) => sum + summary.http409, 0), http200SuccessFalse: summaries.reduce((sum, summary) => sum + summary.http200SuccessFalse, 0), externalBlocked: summaries.reduce((sum, summary) => sum + summary.externalBlocked, 0), websocketBlocked: summaries.reduce((sum, summary) => sum + summary.websocketBlocked, 0), realTaskRequests: 0 }));
  assert.equal(failures.length, 0, `${failures.length} task-bulk browser scenario(s) failed; preserve assertions and locate the UI or fixture defect`);
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
