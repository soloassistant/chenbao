// 入口：被 esbuild 编译成 iife 后在 vm 里求值（配 verify-ledger-entry-fields.mjs）。
import { addEntry, ensureCategories, loadEntries, updateEntry } from '@/data/ledger';
import {
  groupEntriesByDateDesc,
  LEDGER_NOTE_MAX,
  toAddEntryPayload,
  toUpdateEntryPatch
} from '@/utils/ledgerEntryForm';

ensureCategories();
const base = { amount: 23.5, kind: 'expense' as const, categoryId: 'cat_food' };
const read = (id?: string) => (id ? loadEntries().find((e) => e.id === id) || null : null);
const created = addEntry(
  toAddEntryPayload({ ...base, date: '2026-01-15', note: '补记：昨天的午饭' })
);
const readCreated = read(created && created.id);
addEntry(toAddEntryPayload({ ...base, categoryId: 'cat_transport', date: '2026-02-20', note: '' }));
const groupedAdd = groupEntriesByDateDesc(loadEntries()).map(([d]) => d);

const updated =
  created &&
  updateEntry(created.id, toUpdateEntryPatch({ ...base, date: '2026-03-01', note: '改期：加班餐' }));
const longNote = addEntry(
  toAddEntryPayload({ ...base, date: '2026-01-16', note: 'x'.repeat(LEDGER_NOTE_MAX + 20) })
);
const readUpdated = read(updated && updated.id);
const readLong = read(longNote && longNote.id);

console.log(
  JSON.stringify({
    created: created && { date: created.date, note: created.note || '' },
    read: readCreated && { date: readCreated.date, note: readCreated.note || '' },
    groupedAdd,
    updated: readUpdated && { date: readUpdated.date, note: readUpdated.note || '' },
    groupedUpdate: groupEntriesByDateDesc(loadEntries()).map(([d]) => d),
    longNoteLength: (readLong && readLong.note && readLong.note.length) || 0,
    noteMax: LEDGER_NOTE_MAX
  })
);
