import {FIELD_LABELS, VIEWS, displayStatus, visibleFields} from '../model/schema.js';
import {byteLabel, element, table, timeLabel} from '../ui/dom.js';

function valueText(value) {
  return value === '' || value == null ? '（空）' : value;
}

function summarizeRecords(records) {
  let annotations = 0;
  let questions = 0;
  let changes = 0;
  let hiddenFieldChanges = 0;
  let dispositionChanges = 0;
  for (const record of records) {
    if (record.disposition === 'question') questions++;
    const visible = new Set(record.visibleFields ?? []);
    for (const field of record.fields) {
      if (!field.changed) continue;
      changes++;
      if (field.name === 'note' && field.proposed.trim()) annotations++;
      if (!visible.has(field.name)) hiddenFieldChanges++;
    }
    if (record.dispositionChanged) dispositionChanges++;
  }
  return {annotations, questions, changes, hiddenFieldChanges, dispositionChanges};
}

function describePagination(records, pages) {
  const distributed = pages.flatMap(page => page.ids);
  const equalLength = records.length === distributed.length;
  const consistent = equalLength && records.every((record, index) => record.id === distributed[index]);
  return consistent ? '页次顺序与交接条目一致' : '交接条目与页次顺序不一致';
}

function fieldChangeRows(record) {
  const visible = new Set(record.visibleFields ?? []);
  const rows = [];
  for (const field of record.fields) {
    if (!field.changed) continue;
    rows.push([
      field.label,
      valueText(field.original),
      valueText(field.proposed),
      visible.has(field.name) ? '主审可见' : '主审视图暂未显示'
    ]);
  }
  if (record.dispositionChanged) {
    rows.push([
      '处理状态',
      displayStatus(record.originalDisposition),
      displayStatus(record.disposition),
      '主审可见'
    ]);
  }
  return rows;
}

function changeDetails(records) {
  const changedRecords = records.filter(record =>
    record.fields.some(field => field.changed) || record.dispositionChanged
  );
  if (!changedRecords.length) {
    return element('p', {class: 'muted'}, '没有与原稿不同的字段：改过又恢复原样的项不计入交接改动。');
  }
  const blocks = changedRecords.map(record => {
    const hidden = record.fields
      .filter(field => field.changed && !(record.visibleFields ?? []).includes(field.name))
      .map(field => field.label);
    const caption = hidden.length
      ? record.id + ' 改动明细（' + hidden.join('、') + ' 在主审视图暂未显示）'
      : record.id + ' 改动明细';
    return table(['字段', '原稿', '拟改', '主审可见性'], fieldChangeRows(record), caption);
  });
  return element('div', {class: 'handoff-change-list'}, blocks);
}

function hiddenEntryNotice(session, selectedCount) {
  if (session.filter === 'all') return null;
  const total = session.group.entries.length;
  if (selectedCount >= total) return null;
  const label = VIEWS.find(([key]) => key === session.filter)?.[1] ?? session.filter;
  return element('li', {},
    '主审当前筛选为「' + label + '」，组内另有 ' + (total - selectedCount) +
    ' 条未进入本次交接预览；下载交接始终包含整组改动。'
  );
}

function resourceReview(receipt) {
  if (!receipt) return element('p', {class: 'muted'}, '交接包未附本次实验资源收据。');
  const rows = receipt.entries.map(entry => [
    entry.path,
    timeLabel(entry.startedMs),
    byteLabel(entry.bytes),
    entry.delivery
  ]);
  const caption = receipt.entries.length + ' 项，解码 ' + byteLabel(receipt.decodedBytes) +
    '，传输 ' + byteLabel(receipt.transferredBytes);
  const scope = '采于 ' + receipt.groupId + ' · ' +
    new Intl.DateTimeFormat('zh-CN', {timeStyle: 'medium'}).format(new Date(receipt.gatheredAt));
  const unknown = receipt.unmeasurableCount
    ? element('p', {}, receipt.unmeasurableCount + ' 项缺少内容体积') : null;
  return element('details', {class: 'handoff-resources'},
    element('summary', {}, '实验资源收据'),
    element('p', {}, caption),
    element('p', {class: 'muted'}, scope),
    unknown,
    rows.length && table(['路径', '开始', '内容体积', '交付状态'], rows)
  );
}

export function reviewHandoff(session, records, pages, receipt) {
  const stats = summarizeRecords(records);
  const visibleSet = visibleFields(session.fieldMode);
  const summaryItems = [
    element('li', {}, records.length + ' 条待交接，含 ' + stats.questions + ' 条疑点'),
    element('li', {},
      '共 ' + stats.changes + ' 个字段与原稿不同（含 ' + stats.dispositionChanges +
      ' 项处理状态变更），' + stats.annotations + ' 条附校注；恢复原样的改动已自动剔除'
    ),
    element('li', {}, describePagination(records, pages)),
    hiddenEntryNotice(session, records.length)
  ];
  if (stats.hiddenFieldChanges) {
    const names = new Set();
    for (const record of records) {
      for (const field of record.fields) {
        if (field.changed && !(record.visibleFields ?? []).includes(field.name)) names.add(field.label);
      }
    }
    summaryItems.push(element('li', {},
      '当前主审字段为「' + visibleSet.map(key => FIELD_LABELS[key]).join('、') +
      '」，另有 ' + stats.hiddenFieldChanges + ' 处改动位于暂未显示的字段（' +
      [...names].join('、') + '），明细见下方逐字段对照。'
    ));
  }
  return element('div', {},
    element('ul', {class: 'handoff-check-list'}, summaryItems.filter(Boolean)),
    element('section', {class: 'handoff-change-section'},
      element('h4', {}, '逐字段原稿与拟改对照'),
      changeDetails(records)
    ),
    resourceReview(receipt)
  );
}
