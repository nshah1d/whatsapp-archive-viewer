// Preferences are kept per application path, so two installations on one origin stay separate.
const prefix = `chronicle.v1:${location.pathname.slice(0, location.pathname.lastIndexOf('/') + 1)}:`;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
// Stored values are validated on every read. A key is defined with defineProperty so a stored
// `__proto__` key cannot reach the object's prototype.
function positions(value) {
    if (!object(value))
        return {};
    const result = {};
    for (const [key, entry] of Object.entries(value).slice(-2000))
        if (text(key, 512) && object(entry) && text(entry.id, 1024) && Number.isSafeInteger(entry.index) && entry.index >= 0)
            Object.defineProperty(result, key, { value: { id: entry.id, index: entry.index }, enumerable: true, configurable: true, writable: true });
    return result;
}
function dateOrders(value) {
    if (!object(value))
        return {};
    const result = {};
    for (const [key, order] of Object.entries(value).slice(-10000))
        if (text(key, 512) && ['auto', 'dmy', 'mdy', 'ymd'].includes(order))
            Object.defineProperty(result, key, { value: order, enumerable: true, configurable: true, writable: true });
    return result;
}
function groups(value) {
    if (!Array.isArray(value))
        return [];
    return value.filter(group => object(group) && text(group.id, 512) && text(group.title, 200) && Array.isArray(group.sourceIds))
        .map(group => ({ id: group.id, title: group.title, sourceIds: [...new Set(group.sourceIds.filter(id => text(id, 512)))].slice(0, 10000) }))
        .filter(group => group.sourceIds.length > 1)
        .slice(0, 100);
}
/** Raw stored preferences for server or local mode, or `{}` when storage is unavailable or unreadable. */
export function loadState(mode) {
    try {
        const value = JSON.parse(localStorage.getItem(prefix + mode) || '{}');
        if (value && typeof value === 'object' && !Array.isArray(value))
            return value;
    }
    catch {
    }
    return {};
}
/** @returns {boolean} false when the browser refuses storage; the session continues without it. */
export function saveState(mode, value) {
    try {
        localStorage.setItem(prefix + mode, JSON.stringify(value));
        return true;
    }
    catch {
        return false;
    }
}
export function clearDeviceState() {
    try {
        for (const key of Object.keys(localStorage))
            if (key.startsWith(prefix))
                localStorage.removeItem(key);
    }
    catch {
    }
}
export function theme() {
    try {
        return localStorage.getItem(prefix + 'theme') || 'dark';
    }
    catch {
        return 'dark';
    }
}
// Matches --surface in each theme, so a mobile browser's frame follows the chosen theme.
const THEME_COLOURS = Object.freeze({ dark: '#111b21', light: '#ffffff' });
export function setTheme(value) {
    const resolved = value === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = resolved;
    document.querySelector?.('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOURS[resolved]);
    try {
        localStorage.setItem(prefix + 'theme', resolved);
    }
    catch {
    }
    return resolved;
}
/**
 * Validated preferences: names shown as the reader's own, reading positions, bookmarks,
 * date-order choices, joined views and the last open conversation. Message text is never stored.
 */
export function preferences(mode) {
    const raw = loadState(mode);
    return {
        names: Array.isArray(raw.names) ? raw.names.filter(name => text(name, 200)).slice(0, 50) : [],
        positions: positions(raw.positions),
        bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks.filter(bookmark => object(bookmark) && text(bookmark.recordId, 1024) && text(bookmark.entryId, 512) && Number.isSafeInteger(bookmark.index) && bookmark.index >= 0 && text(bookmark.date, 64)).slice(0, 2000) : [],
        dateOrders: dateOrders(raw.dateOrders),
        groups: groups(raw.groups),
        lastEntry: text(raw.lastEntry, 512) ? raw.lastEntry : null,
        remember: raw.remember !== false,
    };
}
/** Sets a key and drops the oldest keys beyond `max`. */
export function boundedSet(object, key, value, max = 2000) {
    Object.defineProperty(object, key, { value, enumerable: true, configurable: true, writable: true });
    const keys = Object.keys(object);
    for (let i = 0; i < keys.length - max; i++)
        delete object[keys[i]];
}
