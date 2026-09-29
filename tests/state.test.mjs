import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { pathname: '/chronicle/index.html' };
globalThis.document = { documentElement: { dataset: {} } };
const storage = {};
Object.defineProperties(storage, {
    getItem: { enumerable: false, value(key) { return Object.hasOwn(this, key) ? this[key] : null; } },
    setItem: { enumerable: false, value(key, value) { Object.defineProperty(this, key, { value: String(value), writable: true, configurable: true, enumerable: true }); } },
    removeItem: { enumerable: false, value(key) { delete this[key]; } },
});
globalThis.localStorage = storage;
const state = await import('../public/js/state.js');
const key = 'chronicle.v1:/chronicle/:local';

test('preferences bound and validate stored state', () => {
    storage.setItem(key, JSON.stringify({
        names: ['Alex', '', 'x'.repeat(201), 42],
        positions: { good: { id: 'record', index: 4 }, bad: { id: '', index: -1 } },
        bookmarks: [{ entryId: 'entry', recordId: 'record', index: 4, date: '2026-08-13T09:00:00' }, { entryId: 'entry', recordId: 'record', index: -1, date: 'x' }],
        dateOrders: { good: 'dmy', bad: 'sideways' },
        groups: [{ id: 'group', title: 'Together', sourceIds: ['a', 'a', 'b'] }, { id: 'one', title: 'One', sourceIds: ['a'] }],
        lastEntry: 'entry',
        remember: false,
    }));
    const prefs = state.preferences('local');
    assert.deepEqual(prefs.names, ['Alex']);
    assert.deepEqual(prefs.positions, { good: { id: 'record', index: 4 } });
    assert.equal(prefs.bookmarks.length, 1);
    assert.deepEqual(prefs.dateOrders, { good: 'dmy' });
    assert.deepEqual(prefs.groups, [{ id: 'group', title: 'Together', sourceIds: ['a', 'b'] }]);
    assert.equal(prefs.lastEntry, 'entry');
    assert.equal(prefs.remember, false);
});

test('invalid storage returns safe defaults', () => {
    storage.setItem(key, '{bad json');
    const prefs = state.preferences('local');
    assert.deepEqual(prefs.names, []);
    assert.deepEqual(prefs.positions, {});
    assert.deepEqual(prefs.bookmarks, []);
    assert.deepEqual(prefs.dateOrders, {});
    assert.deepEqual(prefs.groups, []);
    assert.equal(prefs.lastEntry, null);
    assert.equal(prefs.remember, true);
});

test('boundedSet keeps the newest keys without prototype mutation', () => {
    const target = {};
    state.boundedSet(target, 'one', 1, 2);
    state.boundedSet(target, '__proto__', 2, 2);
    state.boundedSet(target, 'three', 3, 2);
    assert.deepEqual(Object.keys(target), ['__proto__', 'three']);
    assert.equal(target.__proto__, 2);
    assert.equal({}.polluted, undefined);
});

test('theme and clearDeviceState stay within Chronicle storage', () => {
    storage.setItem('unrelated', 'keep');
    storage.setItem('chronicle.v1:/chronicle/:theme', 'light');
    assert.equal(state.theme(), 'light');
    assert.equal(state.setTheme('other'), 'dark');
    assert.equal(document.documentElement.dataset.theme, 'dark');
    state.clearDeviceState();
    assert.equal(storage.getItem('unrelated'), 'keep');
    assert.equal(storage.getItem('chronicle.v1:/chronicle/:theme'), null);
});
