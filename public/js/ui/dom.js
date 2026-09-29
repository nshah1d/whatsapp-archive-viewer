const NS = 'http://www.w3.org/2000/svg';
// Stroke paths for the interface icons, drawn on a 24 by 24 grid.
const paths = {
    chat: ['M21 11.5a8.4 8.4 0 0 1-8.5 8.5 9 9 0 0 1-4-.9L3 21l1.8-5.4A8.4 8.4 0 0 1 4 12a8.5 8.5 0 0 1 17-.5Z', 'M8 10h8M8 14h5'],
    search: ['m21 21-5-5', 'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z'],
    bookmark: ['M6 3h12v18l-6-4-6 4Z'], sun: ['M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z', 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1'],
    moon: ['M21 14A9 9 0 0 1 10 3 9 9 0 1 0 21 14Z'], settings: ['M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z', 'm9 3 1-1h4l1 3 3 1 3 1v4l-2 2-1 3-1 3h-4l-2-2-3-1-3-1v-4l2-2 1-3Z'],
    refresh: ['M20 8a8 8 0 0 0-14-3L3 8m0-5v5h5', 'M4 16a8 8 0 0 0 14 3l3-3m0 5v-5h-5'], folder: ['M3 6h6l2 2h10v12H3Z', 'M3 6V4h6l2 2h10v2'],
    image: ['M3 3h18v18H3Z', 'm3 17 6-6 4 4 3-3 5 5', 'M8 7h.01'], chart: ['M4 20V4m0 16h17M9 16v-5m5 5V7m5 9V4'], layers: ['m12 3 10 5-10 5L2 8Z', 'm2 12 10 5 10-5m-20 5 10 5 10-5'],
    close: ['m6 6 12 12M6 18 18 6'], back: ['m15 5-7 7 7 7'], down: ['m6 9 6 6 6-6'], first: ['M5 4v16M19 5l-8 7 8 7'], last: ['M19 4v16M5 5l8 7-8 7'], archive: ['M3 4h18v4H3Z', 'M5 8v13h14V8M9 12h6'],
    info: ['M12 11v6m0-10h.01', 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z'], copy: ['M8 8h13v13H8Z', 'M16 8V3H3v13h5'], file: ['M5 2h9l5 5v15H5Z', 'M14 2v6h5M8 13h8M8 17h5'], video: ['m9 7 8 5-8 5Z', 'M3 3h18v18H3Z'], audio: ['M9 18V5l11-2v13', 'M9 18c0 4-7 4-7 0s7-4 7 0Zm11-2c0 4-7 4-7 0s7-4 7 0Z'], download: ['M12 3v12m-5-5 5 5 5-5', 'M4 16v5h16v-5'], check: ['m5 12 4 4L20 5']
};
export function icon(name) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths[name] || paths.file) {
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', d);
        svg.append(p);
    }
    return svg;
}
export function decorate(root = document) {
    for (const target of root.querySelectorAll('[data-icon]'))
        target.replaceChildren(icon(target.dataset.icon));
}
/**
 * Creates an element. `text` and string children become text nodes, so archive content passed
 * this way is never parsed as HTML, and only a function given for an `on*` key is bound.
 * @param {string} tag
 * @param {object} [props] `class`, `text`, `dataset`, `on*` listeners, properties or attributes.
 * @param {...(Node|string|number|null|undefined)} children
 * @returns {HTMLElement}
 */
export function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
        if (value === null || value === undefined)
            continue;
        if (key === 'class')
            node.className = value;
        else if (key === 'text')
            node.textContent = value;
        else if (key.startsWith('on') && typeof value === 'function')
            node.addEventListener(key.slice(2).toLowerCase(), value);
        else if (key === 'dataset')
            Object.assign(node.dataset, value);
        else if (key in node && !key.startsWith('aria'))
            node[key] = value;
        else
            node.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
        if (child !== null && child !== undefined)
            node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
}
export function button(text, callback, cls = 'quiet-button') {
    return el('button', { type: 'button', class: cls, text, onclick: callback });
}
export function iconButton(name, label, callback, cls = 'icon-button') {
    return el('button', { type: 'button', class: cls, 'aria-label': label, title: label, onclick: callback }, icon(name));
}
export const $ = id => document.getElementById(id);
export const number = n => Number(n || 0).toLocaleString('en-GB');
export const initials = name => String(name || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(x => [...x][0]).join('').toUpperCase();
export const dateLabel = value => value ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(value.slice(0, 10) + 'T12:00:00Z')) : 'No dated records';
export const bytes = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MiB` : `${Math.ceil(n / 1024)} KiB`;
export function label(text, input) {
    return el('label', { class: 'form-label' }, text, input);
}
export function empty(title, text) {
    return el('div', { class: 'empty-state' }, el('strong', { text: title }), el('span', { text }));
}
/**
 * Text with each search term wrapped in `<mark>`. Terms are escaped before they form the
 * expression, and at most 50 terms and 100 marks are applied.
 * @returns {DocumentFragment}
 */
export function highlight(text, terms = []) {
    const fragment = document.createDocumentFragment();
    const escaped = terms.filter(Boolean).slice(0, 50).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!escaped.length) {
        fragment.append(document.createTextNode(text));
        return fragment;
    }
    const expression = new RegExp(escaped.join('|'), 'giu');
    let cursor = 0, count = 0;
    for (const match of text.matchAll(expression)) {
        if (count++ >= 100)
            break;
        fragment.append(document.createTextNode(text.slice(cursor, match.index)), el('mark', { text: match[0] }));
        cursor = match.index + match[0].length;
    }
    fragment.append(document.createTextNode(text.slice(cursor)));
    return fragment;
}
let toastTimer;
export function toast(text) {
    clearTimeout(toastTimer);
    $('toast').textContent = text;
    $('toast').hidden = false;
    toastTimer = setTimeout(() => {
        $('toast').hidden = true;
    }, 6500);
}
let modalReturn = null;
/** Opens the shared dialog and returns focus to the element that opened it when it closes. */
export function openModal(title, content) {
    const modal = $('modal');
    if (!modal.open)
        modalReturn = document.activeElement;
    $('modalTitle').textContent = title;
    $('modalBody').replaceChildren(content);
    if (!modal.open)
        modal.showModal();
    requestAnimationFrame(() => {
        (modal.querySelector('[autofocus]') || $('closeModal')).focus();
    });
}
export function closeModal() {
    const modal = $('modal');
    if (modal.open)
        modal.close();
}
/** Keeps Tab and Shift+Tab inside whichever dialog is open as a modal. */
export function initModal() {
    for (const dialog of document.querySelectorAll('dialog'))
        dialog.addEventListener('keydown', event => {
            if (event.key !== 'Tab' || !dialog.matches(':modal'))
                return;
            const nodes = [...dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],[tabindex="0"],video[controls],audio[controls]')].filter(n => n.getClientRects().length);
            if (!nodes.length) {
                event.preventDefault();
                dialog.focus();
                return;
            }
            const first = nodes[0], last = nodes.at(-1);
            if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
                event.preventDefault();
                last.focus();
            }
            else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
                event.preventDefault();
                first.focus();
            }
        });
    $('closeModal').onclick = closeModal;
    $('modal').addEventListener('close', () => {
        $('modalBody').replaceChildren();
        if (modalReturn?.isConnected)
            modalReturn.focus();
        modalReturn = null;
    });
}
export function pager(offset, total, limit, callback) {
    return el('div', { class: 'pager' }, el('button', { type: 'button', text: 'Previous', disabled: offset === 0, onclick: () => callback(Math.max(0, offset - limit)) }), el('span', { text: `${number(total ? offset + 1 : 0)}–${number(Math.min(offset + limit, total))} of ${number(total)}` }), el('button', { type: 'button', text: 'Next', disabled: offset + limit >= total, onclick: () => callback(offset + limit) }));
}
