import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {resolveIndex, searchEntries} from '../src/model/queries.js';
import {readSample} from '../src/model/schema.js';
import {findIssues, ReviewSession, tally} from '../src/model/session.js';
import {evaluateBudget, groupStats, normalizeBudget} from '../src/lab/budget.js';
import {captureResourceReceipt} from '../src/lab/receipt.js';
import {applyPacket, createPacket, listRows, readPacket} from '../src/handoff/packet.js';
import {dividePages} from '../src/handoff/pages.js';

const payload = JSON.parse(await readFile(new URL('../samples/estuary.json', import.meta.url), 'utf8'));
const sample = readSample(payload);

function memoryStore() {
  const data = new Map();
  return {
    getItem(key) {
      return data.get(key);
    },
    setItem(key, value) {
      data.set(key, value);
    }
  };
}

test('样张包含合法站位，拒绝重复条目号', () => {
  assert.equal(sample.groups.length, 4);
  assert.ok(sample.groups.every(group => group.entries.length === 36));
  const invalid = structuredClone(payload);
  invalid.groups[0].entries[1].id = invalid.groups[0].entries[0].id;
  assert.throws(() => readSample(invalid), /条目编号冲突/);
});

test('审改保留源稿，保存记录后可在同一版次复开', () => {
  const store = memoryStore();
  const session = new ReviewSession(sample, store);
  const original = session.group.entries[0];
  assert.equal(session.update('S01', 'value', ' 30.91 '), true);
  assert.equal(session.working(original).value, '30.91');
  assert.equal(original.value, '29.00');
  assert.equal(session.update('S01', 'disposition', 'accepted'), false);
  assert.equal(session.selectGroup('velocity'), true);
  const reopened = new ReviewSession(sample, store);
  assert.equal(reopened.groupId, 'velocity');
  reopened.selectGroup('salinity');
  assert.equal(reopened.working(original).value, '30.91');
  reopened.reset();
  assert.equal(reopened.working(original).value, original.value);
});

test('当前组和跨组检索按审改结果找条目', () => {
  const session = new ReviewSession(sample);
  assert.equal(resolveIndex('００３', session.viewEntries).id, 'S03');
  assert.equal(resolveIndex('s17', session.viewEntries).id, 'S17');
  assert.equal(resolveIndex('37', session.viewEntries), null);
  assert.equal(tally(session, session.group.entries).total, 36);
  assert.equal(findIssues(session, 'all').length, 16);
  session.update('S02', 'note', '回查专用字样');
  assert.equal(searchEntries(session, '盐度 回查专用字样')[0].entry.id, 'S02');
});

test('交接包可回读工作值，分页恰好覆盖条目', () => {
  const session = new ReviewSession(sample);
  session.update('S05', 'unit', 'mS/cm');
  const questions = listRows(session, 'question');
  const pages = dividePages(questions, session.layout);
  assert.deepEqual(pages.flatMap(page => page.ids), ['S05', 'S14', 'S23', 'S32']);
  const packet = createPacket(session, {scope: 'question', evaluation: null, pages});
  const receiver = new ReviewSession(sample);
  const parsed = readPacket(packet, sample);
  const resume = applyPacket(receiver, parsed);
  assert.equal(resume.entryId, 'S01');
  assert.equal(receiver.working(receiver.group.entries[4]).unit, 'mS/cm');
  assert.throws(() => readPacket({...packet, proof: {id: 'different'}}, sample), /版次不符/);
});

test('交接逐字段保留原稿，改回原样的项不再算改动，隐藏字段一并入包', () => {
  const session = new ReviewSession(sample);
  const entry = session.group.entries[0];
  session.update('S01', 'value', '30.91');
  session.update('S01', 'value', entry.value);
  session.update('S02', 'unit', 'mS/cm');
  session.update('S02', 'note', '需同站复采核对');
  session.setPreference('fieldMode', 'primary');
  const rows = listRows(session, 'all');
  const s01 = rows.find(row => row.id === 'S01');
  assert.equal(s01.fields.some(field => field.changed), false);
  const s02 = rows.find(row => row.id === 'S02');
  const unitField = s02.fields.find(field => field.name === 'unit');
  const noteField = s02.fields.find(field => field.name === 'note');
  assert.equal(unitField.original, 'PSU');
  assert.equal(unitField.proposed, 'mS/cm');
  assert.equal(unitField.changed, true);
  assert.equal(noteField.original, '');
  assert.equal(noteField.proposed, '需同站复采核对');
  // primary 主审视图只显示 value/note，unit 改动仍在交接包内并标记为不可见
  assert.deepEqual(s02.visibleFields, ['value', 'note']);
  assert.equal(s02.fields.map(field => field.name).join(','),
    'value,unit,uncertainty,flag,note');
  assert.equal(s02.fields.filter(field => field.changed).length, 2);
  const packet = createPacket(session, {
    scope: 'all',
    evaluation: null,
    pages: dividePages(rows, session.layout)
  });
  const receiver = new ReviewSession(sample);
  applyPacket(receiver, readPacket(packet, sample));
  assert.equal(receiver.working(session.group.entries[1]).unit, 'mS/cm');
  assert.equal(receiver.working(session.group.entries[0]).value, entry.value);
});

test('处理状态变更进入逐字段对照并可回读', () => {
  const session = new ReviewSession(sample);
  session.update('S03', 'disposition', 'verified');
  const row = listRows(session, 'all').find(item => item.id === 'S03');
  assert.equal(row.dispositionChanged, true);
  assert.equal(row.originalDisposition, 'pending');
  assert.equal(row.disposition, 'verified');
  const packet = createPacket(session, {
    scope: 'all',
    evaluation: null,
    pages: dividePages(listRows(session, 'all'), session.layout)
  });
  const receiver = new ReviewSession(sample);
  applyPacket(receiver, readPacket(packet, sample));
  assert.equal(receiver.working(receiver.group.entries[2]).disposition, 'verified');
});

test('切组预算接受实测列表并汇总，各资源保留可核查体积', () => {
  const samples = [
    {settled: 20, longTasks: []},
    {settled: 40, longTasks: [{duration: 55}]}
  ];
  assert.equal(normalizeBudget('3'), 8);
  assert.equal(evaluateBudget([], 40).pass, null);
  assert.equal(evaluateBudget(samples, 40).pass, true);
  assert.equal(evaluateBudget(samples, 39.9).pass, false);
  assert.deepEqual(groupStats(samples), {count: 2, median: 30, max: 40, longTasks: 1});
  const receipt = captureResourceReceipt({
    origin: 1730000000000,
    age: 22,
    resources: [
      {path: '/assets/app.js', start: 1, duration: 2, decoded: 141, transfer: 400},
      {path: '/assets/other.js', start: 4, duration: 3, decoded: 35, transfer: 0}
    ]
  }, 'salinity');
  assert.equal(receipt.deliveredCount, 1);
  assert.equal(receipt.decodedBytes, 176);
  assert.equal(receipt.entries[1].delivery, '缓存或复用');
});
