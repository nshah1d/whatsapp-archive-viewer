import { $, el, button, iconButton, dateLabel, number } from './dom.js';
// At most WINDOW messages are mounted at once. Scrolling near either edge loads STEP more, and
// past WINDOW the far side is dropped, so the page stays small at any conversation length.
const STEP = 55, WINDOW = 165;
/**
 * The conversation view. It renders a bounded window of messages from the worker and keeps
 * the reading position steady while the window moves, the viewport resizes or images load.
 * The position slider and date jump address the whole conversation, not only what is mounted.
 */
export class Reader {
    constructor(callbacks) {
        this.callbacks = callbacks;
        this.token = 0;
        this.records = [];
        this.total = 0;
        this.start = 0;
        this.busy = false;
        this.positionTimer = null;
        this.suppress = false;
        this.pinLatest = false;
        this.scroll = $('messages');
        this.list = $('messageList');
        this.scroll.addEventListener('scroll', () => this.onScroll(), { passive: true });
        for (const event of ['wheel', 'touchstart', 'pointerdown'])
            this.scroll.addEventListener(event, () => {
                this.pinLatest = false;
            }, { passive: true });
        $('olderMessages').onclick = () => this.extend('up');
        $('newerMessages').onclick = () => this.extend('down');
        $('latestMessages').onclick = () => this.jump(Math.max(0, this.total - 1));
        $('firstMessage').onclick = () => this.jump(0);
        $('lastMessage').onclick = () => this.jump(Math.max(0, this.total - 1));
        $('timelineRange').onchange = e => this.jump(Number(e.target.value));
        this.lastAnchor = null;
        this.viewport = '';
        this.resizeObserver = new ResizeObserver(() => {
            const size = `${this.scroll.clientWidth}:${this.scroll.clientHeight}`;
            if (size === this.viewport)
                return;
            this.viewport = size;
            if (!this.total || !this.scroll.clientWidth)
                return;
            const remembered = this.lastAnchor;
            requestAnimationFrame(() => {
                if (this.pinLatest)
                    this.scroll.scrollTop = this.scroll.scrollHeight;
                else if (remembered) {
                    const node = this.list.querySelector(`[data-index="${remembered.index}"]`);
                    if (node)
                        this.scroll.scrollTop += node.getBoundingClientRect().top - this.scroll.getBoundingClientRect().top - remembered.offset;
                }
                this.updatePosition();
            });
        });
        this.resizeObserver.observe(this.scroll);
        this.scroll.addEventListener('keydown', e => {
            if (e.target !== this.scroll)
                return;
            if (e.key === 'Home') {
                e.preventDefault();
                this.jump(0);
            }
            if (e.key === 'End') {
                e.preventDefault();
                this.jump(Math.max(0, this.total - 1));
            }
        });
    }
    clear() {
        this.token++;
        this.total = 0;
        this.records = [];
        this.busy = false;
        clearTimeout(this.positionTimer);
        this.list.replaceChildren();
        this.callbacks.release('window');
    }
    async set(total, index) {
        this.clear();
        this.total = total;
        $('timelineRange').max = Math.max(0, total - 1);
        await this.jump(index ?? Math.max(0, total - 1), { flash: false });
    }
    /** The first visible message and its offset from the top, used to hold the reading position. */
    anchor() {
        const top = this.scroll.getBoundingClientRect().top;
        const nodes = [...this.list.querySelectorAll('[data-index]')];
        const node = nodes.find(n => n.getBoundingClientRect().bottom > top + 8);
        return node ? { id: node.dataset.recordId, index: Number(node.dataset.index), offset: node.getBoundingClientRect().top - top } : null;
    }
    /**
     * Shows the message at `index` near the middle of the view, or pinned to the bottom when
     * it is the last. A newer jump or window change supersedes one still waiting for its page.
     */
    async jump(index, { flash = true } = {}) {
        if (!this.total) {
            this.list.replaceChildren(el('div', { class: 'empty-state', text: 'No valid messages were found. Review the source diagnostics.' }));
            return;
        }
        index = Math.min(this.total - 1, Math.max(0, Number(index) || 0));
        const token = ++this.token;
        this.busy = true;
        this.pinLatest = index === this.total - 1;
        try {
            const page = await this.callbacks.request('page', { start: Math.max(0, Math.min(index - 35, this.total - 80)), count: 80 });
            if (token !== this.token)
                return;
            this.render(page);
            const node = this.list.querySelector(`[data-index="${index}"]`);
            if (node) {
                this.suppress = true;
                const target = this.scroll.scrollTop + node.getBoundingClientRect().top - this.scroll.getBoundingClientRect().top - this.scroll.clientHeight / 2 + Math.min(node.offsetHeight / 2, 100);
                this.scroll.scrollTop = Math.max(0, target);
                if (index === this.total - 1)
                    this.scroll.scrollTop = this.scroll.scrollHeight;
                if (flash)
                    node.classList.add('focused');
                requestAnimationFrame(() => {
                    this.suppress = false;
                    this.updatePosition();
                });
            }
        }
        catch (e) {
            if (e.name !== 'AbortError')
                this.callbacks.error(e);
        }
        finally {
            if (token === this.token)
                this.busy = false;
        }
    }
    async extend(direction) {
        if (this.busy || !this.total)
            return;
        if (direction === 'up' && this.start === 0)
            return;
        if (direction === 'down' && this.start + this.records.length >= this.total)
            return;
        this.busy = true;
        const token = ++this.token, anchor = this.anchor();
        let start = direction === 'up' ? Math.max(0, this.start - STEP) : this.start;
        let end = direction === 'down' ? Math.min(this.total, this.start + this.records.length + STEP) : this.start + this.records.length;
        if (end - start > WINDOW) {
            if (direction === 'up')
                end = start + WINDOW;
            else
                start = end - WINDOW;
        }
        try {
            const page = await this.callbacks.request('page', { start, count: end - start });
            if (token !== this.token)
                return;
            this.render(page);
            const node = anchor ? this.list.querySelector(`[data-index="${anchor.index}"]`) : null;
            this.suppress = true;
            if (node)
                this.scroll.scrollTop += node.getBoundingClientRect().top - this.scroll.getBoundingClientRect().top - anchor.offset;
            requestAnimationFrame(() => {
                this.suppress = false;
                this.updatePosition();
            });
        }
        catch (e) {
            if (e.name !== 'AbortError')
                this.callbacks.error(e);
        }
        finally {
            if (token === this.token)
                this.busy = false;
        }
    }
    render(page) {
        this.callbacks.release('window');
        this.records = page.records;
        this.start = page.start;
        const fragment = document.createDocumentFragment();
        let day = null, imageBudget = 40;
        for (const record of this.records) {
            const currentDay = record.wallTime.slice(0, 10);
            if (day !== currentDay) {
                fragment.append(el('div', { class: 'day-divider' }, el('span', { text: dateLabel(currentDay) })));
                day = currentDay;
            }
            // A message is the reader's own only when its sender exactly matches a name set in Settings.
            const sent = record.sender && this.callbacks.names().includes(record.sender), saved = this.callbacks.isSaved(record.id);
            const row = el('article', { class: `message${sent ? ' sent' : ''}`, role: 'listitem', 'aria-posinset': record.index + 1, 'aria-setsize': this.total, dataset: { index: record.index, recordId: record.id }, tabIndex: -1 });
            if (record.kind === 'system') {
                row.append(el('div', { class: 'system-message' }, record.text, button('Source', () => this.callbacks.inspect(record.index), 'text-button')));
                fragment.append(row);
                continue;
            }
            const senderTone = Array.from(record.sender || '').reduce((n, c) => n + c.codePointAt(0), 0) % 4;
            const bubble = el('div', { class: 'message-bubble' }, el('span', { class: `message-sender${sent ? '' : ` sender-colour-${senderTone}`}`, text: sent ? `${record.sender} · you` : record.sender }));
            // Attachment markers are shown as the attachment itself, not repeated as text.
            const displayText = record.assets.length ? record.text.replace(/<attached:\s*[^<>\r\n]+>/gi, '').split('\n').filter(line => !line.trim().toLowerCase().endsWith(' (file attached)')).join('\n').trim() : record.text;
            const text = el('div', { class: 'message-text', dir: 'auto', text: displayText });
            if (displayText)
                bubble.append(text);
            for (const asset of record.assets.slice(0, 3)) {
                if (asset.missing) {
                    bubble.append(el('div', { class: 'attachment-missing', text: `Attachment absent from this export: ${asset.name}` }));
                    continue;
                }
                const attachment = button('', () => this.callbacks.preview(asset), 'attachment');
                if (asset.kind === 'image' && imageBudget-- > 0) {
                    const image = el('img', { class: 'attachment-image', alt: asset.name, loading: 'lazy', decoding: 'async' });
                    attachment.append(image);
                    const renderToken = this.token;
                    this.callbacks.assetURL(asset, 'window').then(url => {
                        if (renderToken === this.token && image.isConnected)
                            image.src = url;
                    }).catch(() => {
                        if (image.isConnected)
                            image.replaceWith(el('span', { text: 'Open attachment' }));
                    });
                    image.onload = () => {
                        if (renderToken === this.token && this.pinLatest) {
                            this.scroll.scrollTop = this.scroll.scrollHeight;
                            this.updatePosition();
                        }
                    };
                    image.onerror = () => {
                        image.replaceWith(el('span', { text: 'Preview unavailable. Open to download.' }));
                    };
                }
                else
                    attachment.append(el('span', { text: asset.kind === 'video' ? 'Play video' : asset.kind === 'audio' ? 'Play voice note' : 'Open file' }));
                attachment.append(el('span', { class: 'attachment-caption', text: asset.name }));
                bubble.append(attachment);
            }
            if (record.assets.length > 3)
                bubble.append(button('More attachments', () => this.callbacks.media(), 'text-button'));
            if (record.textLength > record.text.length)
                bubble.append(button(`Read full message (${number(record.textLength)} characters)`, () => this.callbacks.inspect(record.index), 'text-button'));
            const actions = el('span', { class: 'message-actions' }, iconButton('bookmark', saved ? 'Remove saved message' : 'Save message', () => this.callbacks.bookmark(record), 'message-action' + (saved ? ' saved' : '')), iconButton('info', 'Message details and source', () => this.callbacks.inspect(record.index), 'message-action'));
            const meta = el('div', { class: 'message-meta' }, actions);
            if (saved)
                meta.append(el('span', { class: 'saved-indicator', text: 'Saved' }));
            if (record.originCount > 1)
                meta.append(button(`${record.originCount} sources`, () => this.callbacks.inspect(record.index), 'origin-count'));
            meta.append(el('time', { dateTime: record.wallTime, text: record.wallTime.slice(11, 16) }));
            bubble.append(meta);
            row.append(bubble);
            fragment.append(row);
        }
        this.list.replaceChildren(fragment);
        $('olderMessages').hidden = this.start === 0;
        $('newerMessages').hidden = this.start + this.records.length >= this.total;
    }
    refreshSaved() {
        const focused = document.activeElement, article = focused?.closest('[data-index]'), index = article?.dataset.index, buttons = article ? [...article.querySelectorAll('button')] : [], buttonIndex = buttons.indexOf(focused);
        const anchor = this.anchor();
        this.render({ start: this.start, records: this.records });
        if (anchor) {
            const node = this.list.querySelector(`[data-index="${anchor.index}"]`);
            if (node)
                this.scroll.scrollTop += node.getBoundingClientRect().top - this.scroll.getBoundingClientRect().top - anchor.offset;
        }
        this.updatePosition();
        if (index !== undefined && buttonIndex >= 0)
            this.list.querySelector(`[data-index="${index}"]`)?.querySelectorAll('button')[buttonIndex]?.focus({ preventScroll: true });
    }
    onScroll() {
        if (this.suppress)
            return;
        this.updatePosition();
        if (this.scroll.scrollTop < 180)
            this.extend('up');
        else if (this.scroll.scrollTop + this.scroll.clientHeight > this.scroll.scrollHeight - 180)
            this.extend('down');
    }
    updatePosition() {
        const atEnd = this.start + this.records.length >= this.total && this.scroll.scrollHeight - this.scroll.scrollTop - this.scroll.clientHeight < 32;
        $('latestMessages').hidden = !this.total || atEnd;
        const anchor = this.anchor();
        if (!anchor)
            return;
        this.lastAnchor = anchor;
        const record = this.records.find(r => r.index === anchor.index);
        $('timelineRange').value = anchor.index;
        $('positionLabel').textContent = `${number(anchor.index + 1)} of ${number(this.total)} entries · read-only`;
        $('dateLabel').textContent = record ? dateLabel(record.wallTime) : '';
        clearTimeout(this.positionTimer);
        this.positionTimer = setTimeout(() => this.callbacks.position(anchor), 350);
    }
}
