import {
  FIELD_LABELS, FIELD_ORDER, displayStatus, visibleFields
} from '../model/schema.js';
import {handoffBudget} from '../lab/budget.js';

export const FORMAT = 'accessible-focus-cost/proof-handoff@1';

const PACKET_FIELDS = {
  value: '拟改值',
  unit: '拟改单元',
  uncertainty: '不确定度',
  flag: '疑点类别',
  note: '校注'
};

function noteExcerpt(note) {
  const firstLine = note.split(/\r?\n/)[0];
  return firstLine.slice(0, 240);
}

function compareFields(session, entry) {
  const original = session.original(entry);
  const working = session.working(entry);
  // 逐字段对照原稿与工作栏；字段全集都要入包，主审视图暂时隐藏的改动也不丢。
  return FIELD_ORDER.map(field => {
    const source = original[field] ?? '';
    const proposed = working[field] ?? '';
    return {
      name: field,
      label: PACKET_FIELDS[field],
      original: field === 'note' ? noteExcerpt(source) : source,
      proposed: field === 'note' ? noteExcerpt(proposed) : proposed,
      changed: source !== proposed
    };
  });
}

export function listRows(session, scope) {
  return session.group.entries
    .filter(entry => scope === 'question' ? session.working(entry).disposition === scope : true)
    .map(entry => {
      const original = session.original(entry);
      const current = session.working(entry);
      return {
        id: entry.id,
        label: entry.label,
        citation: entry.description,
        disposition: current.disposition,
        originalDisposition: original.disposition,
        dispositionChanged: current.disposition !== original.disposition,
        visibleFields: visibleFields(session.fieldMode),
        fields: compareFields(session, entry)
      };
    });
}

export function startOfGroup(session) {
  return {
    groupId: session.groupId,
    entryId: session.group.entries[0].id,
    field: 'value'
  };
}

export function createPacket(session, {scope, evaluation, pages}) {
  return {
    format: FORMAT,
    madeAt: new Date().toISOString(),
    proof: {
      id: session.sample.id,
      title: session.sample.title,
      edition: session.sample.edition
    },
    group: {id: session.groupId, label: session.group.label},
    scope,
    settings: {
      layout: session.layout,
      fieldMode: session.fieldMode,
      revision: session.revision
    },
    resume: startOfGroup(session),
    records: listRows(session, scope),
    mandatoryChecks: visibleFields(session.fieldMode).map(key => ({
      key,
      label: FIELD_LABELS[key]
    })),
    pages,
    placement: session.placement,
    focusTrail: session.lastTrail,
    resourceReceipt: session.resourceReceipt,
    budget: handoffBudget(evaluation)
  };
}

export function readPacket(value, sample) {
  if (value?.format !== FORMAT || value.proof?.id !== sample.id || value.proof?.edition !== sample.edition) {
    throw new Error('文件与当前样张或版次不符');
  }
  const group = sample.groups.find(group => group.id === value.group?.id);
  if (!group || !Array.isArray(value.records)) throw new Error('交接组或交接条目不完整');
  const known = new Set(group.entries.map(entry => entry.id));
  const records = value.records.filter(record => known.has(record?.id));
  const resume = value.resume?.groupId === group.id && known.has(value.resume?.entryId)
    ? value.resume
    : {groupId: group.id, entryId: group.entries[0].id, field: 'value'};
  return {group, records, resume, layout: value.settings?.layout};
}

export function applyPacket(session, parsed) {
  session.selectGroup(parsed.group.id);
  session.setPreference('layout', parsed.layout);
  session.setPreference('filter', 'all');
  for (const record of parsed.records) {
    if (Array.isArray(record.fields)) {
      for (const field of record.fields) {
        if (typeof field?.proposed === 'string') session.update(record.id, field.name, field.proposed);
      }
    }
    if (typeof record.disposition === 'string') {
      session.update(record.id, 'disposition', record.disposition);
    }
  }
  return parsed.resume;
}
