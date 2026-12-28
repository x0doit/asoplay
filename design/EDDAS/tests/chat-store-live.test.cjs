/*
 * Чат серии, кадр «comment» живого соединения (js/chat/store-live.js, event): новый комментарий гостю — из поля
 * comment кадра (вид гостя от соцсети, тот же id), без запроса; вошедший и кадр без подходящего поля — читают
 * /comments/item/{id}, как раньше.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..); fetch — подмена, что считает запросы.
 *   node --test design/EDDAS/tests/chat-store-live.test.cjs
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

const live = import(pathToFileURL(join(__dirname, '../js/chat/store-live.js')).href);
const OBJECT = 'asoplay:episode:52991.6';
const asked = [];

/** Ответ в ветке 800 в виде гостя (или с правками). */
function reply(id, changes = {}) {
  return { id, object: OBJECT, author: { id: 17, name: 'Сакура' }, text: 'Вот это поворот', date: 1793358344,
    thread: 800, moment: 754, reply_to: null, replies_count: 0, likes_count: 0, liked: false,
    can: { delete: false, reply: false, report: false }, ...changes };
}

// Ответ сервера на /comments/item/{id} — вид вошедшего: его liked и can
globalThis.fetch = async (url) => {
  asked.push(url);
  const id = Number(String(url).split('/').pop());
  return new Response(JSON.stringify(reply(id, { liked: true, can: { delete: true, reply: true, report: false } })),
    { status: 200, headers: { 'content-type': 'application/json' } });
};

/** Хранилище с открытой веткой 800: методы store-live.js на прототипе, как у ChatStore. */
async function store() {
  const { liveMethods } = await live;
  const root = { id: 800, object: OBJECT, thread: null, moment: 700, replies_count: 0 };
  const s = Object.assign(Object.create(liveMethods), { backend: '', object: OBJECT, alive: true, count: 0, lo: null,
    covered: null, roots: [root], byId: new Map([[800, root]]), threads: new Map([[800, { items: [], cursor: null }]]),
    changes: [] });
  s.onChange = change => s.changes.push(change.type);
  asked.length = 0;
  return s;
}

const frame = (id, extra = {}) => ({ type: 'comment', object: OBJECT, comment_id: id, thread: 800, moment: 754,
  action: 'added', ...extra });

test('a guest takes the new comment from the frame, without a request', async () => {
  const s = await store();
  await s.event(frame(812, { comment: reply(812) }), true);
  assert.deepEqual(asked, []);
  assert.equal(s.find(812)?.text, 'Вот это поворот');
  assert.equal(s.find(812).liked, false);
  assert.equal(s.byId.get(800).replies_count, 1);
  assert.equal(s.count, 1);
});

test('a signed-in viewer reads the comment itself, as before, even when the frame carries it', async () => {
  const s = await store();
  await s.event(frame(812, { comment: reply(812) }), false);
  assert.deepEqual(asked, ['/comments/item/812']);
  assert.equal(s.find(812).liked, true, 'its own view: liked and can from the server');
  assert.equal(s.find(812).can.delete, true);
});

test('a frame without the field or with another id: the guest reads it, as before', async () => {
  const s = await store();
  await s.event(frame(812), true);
  await s.event(frame(813, { comment: reply(999) }), true);
  assert.deepEqual(asked, ['/comments/item/812', '/comments/item/813']);
  assert.ok(s.find(812) && s.find(813));
  assert.equal(s.find(999), null);
});
