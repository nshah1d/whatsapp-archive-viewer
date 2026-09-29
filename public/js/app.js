import { $, el, button, icon, iconButton, decorate, number, initials, dateLabel, bytes, label, empty, highlight, toast, openModal, closeModal, initModal, pager } from './ui/dom.js';
import { WorkerClient } from './client.js';
import { ServerAdapter, LocalAdapter } from './adapters.js';
import { Reader } from './ui/reader.js';
import { preferences, saveState, clearDeviceState, theme, setTheme, boundedSet } from './state.js';
import { LIMITS } from './core/limits.js';
import { aboutSection } from './ui/about.js';
// Every asynchronous flow records a generation number when it starts and checks it before
// changing the page, so a result that arrives after the reader has moved on is dropped.
let adapter = null, prefs = null, sources = [], entries = [], active = null, worker = null, pending = null, summary = null, openGeneration = 0, drawerGeneration = 0, searchTimer = null, globalWorker = null, globalGeneration = 0, drawerReturn = null, exportBusy = false, connectionGeneration = 0, refreshTimer = null;
const known = new Map();
const downloads = new Map();
let drawerTransition = 0;
let selectionAbort = null;
const drawer = $('drawer'), body = $('drawerBody');
const DATE_ORDERS = Object.freeze({ dmy: 'day, month, year', mdy: 'month, day, year', ymd: 'year, month, day' });
const dateReading = source => `Dates read as ${DATE_ORDERS[source.resolvedDateOrder] || source.resolvedDateOrder}${source.requestedDateOrder === 'auto' ? ', detected from the export' : ', as chosen'}`;
const PASSAGE_KINDS = Object.freeze({ PREAMBLE: 'Text before the first message', UNRECOGNISED_HEADER: 'A line that looks like a message header but is not one', INVALID_TIMESTAMP: 'A message header with a date that does not exist' });
const passages = n => `${number(n)} ${n === 1 ? 'passage' : 'passages'} not read as messages`;
const report = error => {
    if (error?.name !== 'AbortError')
        toast(error?.message || 'The operation could not be completed.');
};
const progress = text => {
    $('progress').hidden = !text;
    $('progress').textContent = text || '';
};
function persist() {
    if (prefs?.remember && !saveState(adapter.mode, prefs))
        toast('This browser could not save your reading preferences. The current session still works.');
}
function cancelWork() {
    selectionAbort?.abort();
    selectionAbort = null;
    openGeneration++;
    pending?.terminate();
    pending = null;
    globalGeneration++;
    globalWorker?.terminate();
    globalWorker = null;
}
const reader = new Reader({
    request: (op, args) => worker ? worker.request(op, args) : Promise.reject(new Error('Open a conversation first.')),
    release: owner => adapter?.release(owner), names: () => prefs?.names || [],
    isSaved: id => prefs?.bookmarks.some(b => b.entryId === active?.id && b.recordId === id),
    inspect: index => inspect(index), bookmark: record => bookmark(record), preview: asset => preview(asset),
    assetURL: (asset, owner) => adapter.assetURL(asset, { owner }), media: () => openDrawer('media'), error: report,
    position: anchor => {
        if (active && prefs) {
            boundedSet(prefs.positions, active.id, { id: anchor.id, index: anchor.index });
            persist();
        }
    }
});
function buildEntries() {
    const byId = new Map(sources.map(s => [s.id, s]));
    const ids = new Set(byId.keys());
    const groups = [...(adapter.groups || []), ...prefs.groups].filter(g => g.sourceIds.length > 1 && g.sourceIds.every(id => ids.has(id)));
    entries = [...groups.map(g => ({ ...g, group: true, modified: g.sourceIds.reduce((latest, id) => Math.max(latest, byId.get(id)?.modified || 0), 0) })), ...sources.map(s => ({ id: s.id, title: s.title, sourceIds: [s.id], modified: s.modified, size: s.size, group: false }))];
    renderLibrary();
}
function renderLibrary(limit = 200) {
    const q = $('contactSearch').value.toLocaleLowerCase('en-GB'), selected = entries.filter(e => e.title.toLocaleLowerCase('en-GB').includes(q));
    $('libraryCount').textContent = `${number(sources.length)} exports${entries.length > sources.length ? ` · ${entries.length - sources.length} joined ${entries.length - sources.length === 1 ? 'view' : 'views'}` : ''}`;
    const fragment = document.createDocumentFragment();
    for (const entry of selected.slice(0, limit)) {
        const detail = known.get(entry.id), time = detail?.last ? dateLabel(detail.last) : entry.group ? `${entry.sourceIds.length} exports` : bytes(entry.size);
        const item = button('', () => openEntry(entry), 'chat-item' + (active?.id === entry.id ? ' selected' : ''));
        item.setAttribute('aria-pressed', String(active?.id === entry.id));
        const colour = [...entry.title].reduce((a, c) => a + c.codePointAt(0), 0) % 4;
        item.append(el('span', { class: `avatar tone-${colour + 1}`, text: initials(entry.title), 'aria-hidden': 'true' }), el('span', { class: 'chat-summary' }, el('span', { class: 'chat-top' }, el('strong', { text: entry.title }), el('span', { class: 'small muted', text: time })), el('span', { class: 'chat-preview', text: detail ? detail.lastPreview : entry.group ? 'All exports, one conversation' : 'Conversation export · open to read' }), el('span', { class: 'chat-flags', text: entry.group ? 'Joined exports' : '' })));
        fragment.append(item);
    }
    if (selected.length > limit)
        fragment.append(button(`Show ${Math.min(200, selected.length - limit)} more conversations`, () => renderLibrary(limit + 200), 'history-button'));
    if (!selected.length) {
        fragment.append(empty('No conversations found', sources.length ? 'Try a different name.' : 'Open a folder or connect a directory-backed library.'));
        if (!sources.length)
            fragment.append(button('Open text exports', () => $('fileInput').click(), 'history-button'));
    }
    $('chatList').replaceChildren(fragment);
}
function resetReader() {
    worker?.terminate();
    worker = null;
    active = null;
    summary = null;
    reader.clear();
    for (const id of ['conversationHeader', 'conversationStrip', 'messageRegion', 'readerFooter'])
        $(id).hidden = true;
    $('welcome').hidden = false;
    $('readerNotice').hidden = true;
    $('shell').classList.remove('reading');
    closeDrawer();
}
/** Switches to a new library source, closing the previous one, and reopens the last conversation read in that mode. */
async function connect(next, { autostart = true } = {}) {
    const connection = ++connectionGeneration;
    const discovered = await next.catalogue();
    if (connection !== connectionGeneration) {
        next.release();
        return;
    }
    cancelWork();
    resetReader();
    adapter?.release();
    clearInterval(refreshTimer);
    adapter = next;
    prefs = preferences(next.mode);
    known.clear();
    sources = discovered;
    if (next.mode === 'server')
        refreshTimer = setInterval(() => refreshLibrary({ automatic: true }), 30000);
    buildEntries();
    $('libraryMode').textContent = next.mode === 'local' ? 'Local exports' : 'Conversation archive';
    $('connectionLabel').textContent = next.label;
    $('setupStatus').textContent = (next.warnings || []).join(' ') || 'Choose a conversation to start reading.';
    $('setupStatus').classList.remove('warning');
    if (autostart) {
        const entry = entries.find(e => e.id === prefs.lastEntry);
        if (entry)
            await openEntry(entry);
    }
}
async function serverConnect() {
    const next = new ServerAdapter();
    try {
        const status = await next.status();
        if (status.authenticated) {
            await connect(next);
            return;
        }
        showLogin(next);
    }
    catch (e) {
        $('setupStatus').textContent = 'The archive directory is unavailable. Open local exports, or check the private server configuration.';
        $('setupStatus').classList.add('warning');
        $('connectionLabel').textContent = 'Directory service not connected';
        renderLibrary();
    }
}
function showLogin(next) {
    const password = el('input', { type: 'password', autocomplete: 'current-password', required: true, autofocus: true, maxLength: 1024 });
    const message = el('p', { class: 'section-note', text: 'Sign in to read the configured archive. Local files remain available without signing in.' });
    const submit = el('button', { type: 'submit', class: 'primary-button', text: 'Open private library' });
    const form = el('form', { class: 'form-stack', onsubmit: async (e) => {
            e.preventDefault();
            submit.disabled = true;
            try {
                await next.login(password.value);
                password.value = '';
                closeModal();
                await connect(next);
            }
            catch (error) {
                message.textContent = error.message;
                password.value = '';
                password.focus();
            }
            finally {
                submit.disabled = false;
            }
        } }, message, label('Library password', password), submit);
    openModal('Your private library', form);
}
/**
 * Opens a conversation in a new worker. The current conversation stays on screen until every
 * source of the new one has parsed; only then are the workers swapped, so a failed or
 * superseded selection leaves the reader intact.
 */
async function openEntry(entry, { index = null, recordId = null } = {}) {
    selectionAbort?.abort();
    const controller = new AbortController();
    selectionAbort = controller;
    const generation = ++openGeneration;
    pending?.terminate();
    pending = new WorkerClient();
    const nextWorker = pending;
    progress(`Opening ${entry.title}`);
    try {
        const descriptors = [];
        for (const id of entry.sourceIds) {
            if (generation !== openGeneration)
                return;
            const order = Object.hasOwn(prefs.dateOrders, id) ? prefs.dateOrders[id] : 'auto';
            descriptors.push(await adapter.descriptor(id, order, controller.signal));
        }
        if (generation !== openGeneration)
            return;
        if (descriptors.reduce((count, d) => count + (d.files?.length || 0), 0) > 100000)
            throw new Error('The selected sources exceed 100,000 attachment inventory entries.');
        const next = await nextWorker.request('load', { sources: descriptors, merge: entry.group }, p => progress(`Opening ${entry.title}: ${p.completed}/${p.total} exports · ${number(p.records)} records`));
        if (generation !== openGeneration)
            return;
        closeDrawer();
        worker?.terminate();
        reader.clear();
        adapter.release();
        worker = nextWorker;
        pending = null;
        active = entry;
        summary = next;
        known.set(entry.id, next);
        prefs.lastEntry = entry.id;
        persist();
        $('chatTitle').textContent = entry.title;
        $('conversationAvatar').textContent = initials(entry.title);
        $('chatSubtitle').textContent = `${number(next.messages)} messages · ${number(next.participantCount)} participants · ${entry.group ? 'joined exports' : 'read-only archive'}`;
        $('sourcePill').textContent = `${next.sources} ${next.sources === 1 ? 'export' : 'exports'}${next.coalesced ? ` · ${number(next.coalesced)} overlaps` : ''}`;
        $('welcome').hidden = true;
        for (const id of ['conversationHeader', 'conversationStrip', 'messageRegion', 'readerFooter'])
            $(id).hidden = false;
        $('shell').classList.add('reading');
        const warnings = [];
        if (next.unresolved)
            warnings.push(passages(next.unresolved));
        if (next.missingReferences)
            warnings.push(`${number(next.missingReferences)} missing attachment references`);
        if (next.nonMonotonic)
            warnings.push(`${number(next.nonMonotonic)} ${next.nonMonotonic === 1 ? 'message' : 'messages'} timed earlier than the one before`);
        $('readerNotice').replaceChildren(warnings.length ? el('span', { text: warnings.join(' · ') }) : '', warnings.length ? button('Review sources', () => openDrawer('sources'), 'text-button') : '');
        $('readerNotice').hidden = !warnings.length;
        let position = index;
        const remembered = Object.hasOwn(prefs.positions, entry.id) ? prefs.positions[entry.id] : null;
        if (recordId || position === null && remembered?.id) {
            const found = await worker.request('jump', { id: recordId || remembered.id });
            position = found.index;
            if (recordId && !found.found)
                toast('This message is absent from the current source version. Showing the latest record.');
        }
        await reader.set(next.records, position);
        renderLibrary();
    }
    catch (error) {
        nextWorker.terminate();
        if (pending === nextWorker)
            pending = null;
        if (generation !== openGeneration)
            return;
        if (['AMBIGUOUS_DATE', 'MIXED_DATE_ORDER'].includes(error.code)) {
            dateOrderDialog(error, entry);
        }
        else
            report(error);
    }
    finally {
        if (generation === openGeneration)
            progress('');
    }
}
function dateOrderDialog(error, entry) {
    const select = el('select', { autofocus: true }, el('option', { value: 'dmy', text: 'Day / month / year' }), el('option', { value: 'mdy', text: 'Month / day / year' }));
    const content = el('div', { class: 'form-stack' }, el('p', { text: `${error.details?.title || entry.title}: ${error.message}` }), label('Interpret this export as', select), el('p', { class: 'section-note', text: 'This changes the interpretation, never the original file. The selected order is included in exported data.' }), button('Use this date order', () => {
        boundedSet(prefs.dateOrders, error.details?.sourceId || entry.sourceIds[0], select.value);
        persist();
        closeModal();
        openEntry(entry);
    }, 'primary-button'));
    openModal('Choose the export date order', content);
}
/**
 * Re-reads the server catalogue. An automatic check runs every 30 seconds while the page is
 * visible. A changed open conversation is flagged, not reparsed, so the reader decides when
 * to reload it.
 */
async function refreshLibrary({ automatic = false } = {}) {
    const current = adapter;
    if (automatic && (adapter?.mode !== 'server' || document.hidden))
        return;
    if (!adapter) {
        await serverConnect();
        return;
    }
    if (adapter.mode === 'local') {
        $('folderInput').click();
        return;
    }
    if (!automatic)
        progress('Checking the archive directory');
    try {
        const previous = new Map(sources.map(s => [s.id, s.revision]));
        const discovered = await current.catalogue(!automatic);
        if (current !== adapter)
            return;
        sources = discovered;
        buildEntries();
        const changed = active?.sourceIds.some(id => sources.find(s => s.id === id)?.revision !== previous.get(id));
        if (changed) {
            $('readerNotice').hidden = false;
            $('readerNotice').replaceChildren(el('span', { text: 'This conversation changed on the server. Your current reading snapshot is retained.' }), button('Reload conversation', () => {
                const entry = entries.find(e => e.id === active.id);
                if (entry)
                    openEntry(entry);
                else
                    toast('This source was removed. Select another conversation.');
            }, 'text-button'));
        }
        if (!automatic)
            toast(`Library refreshed: ${number(sources.length)} exports. Unchanged open conversations were not reparsed.`);
    }
    catch (e) {
        if (automatic) {
            clearInterval(refreshTimer);
            toast('Automatic library checks stopped. Refresh to reconnect.');
        }
        else
            report(e);
    }
    finally {
        if (!automatic)
            progress('');
    }
}
/** Creates a joined view from exports the reader chooses. Folder or conversation names never join exports on their own. */
function joinExports() {
    if (!sources.length) {
        toast('Open an archive library first.');
        return;
    }
    const chosen = new Set(), search = el('input', { type: 'search', placeholder: 'Filter exports', autofocus: true }), name = el('input', { type: 'text', maxLength: 200, placeholder: 'Conversation name' }), list = el('div', { class: 'source-picker' }), count = el('p', { class: 'section-note', text: 'Choose exports from the same conversation. Names alone do not establish identity.' });
    function paint() {
        const filtered = sources.filter(s => s.title.toLowerCase().includes(search.value.toLowerCase()));
        list.replaceChildren(...filtered.slice(0, 300).map(s => {
            const check = el('input', { type: 'checkbox', checked: chosen.has(s.id), onchange: e => {
                    e.target.checked ? chosen.add(s.id) : chosen.delete(s.id);
                    count.textContent = `${chosen.size} exports selected. Same-source repeated messages will be preserved.`;
                } });
            return el('label', { class: 'checkbox-line' }, check, el('span', { text: `${s.title} · ${bytes(s.size)}` }));
        }));
        if (filtered.length > 300)
            list.append(el('p', { class: 'section-note', text: 'Showing 300 matching exports. Narrow the filter to find others; selections are retained.' }));
    }
    search.oninput = paint;
    paint();
    openModal('Join exports of one conversation', el('div', { class: 'form-stack' }, label('Name this joined view', name), label('Find an export', search), list, count, button('Create joined view', () => {
        if (chosen.size < 2) {
            toast('Choose at least two exports.');
            return;
        }
        if (prefs.groups.length >= 100) {
            toast('The device already stores 100 joined views. Remove an old joined view in settings first.');
            return;
        }
        const title = name.value.trim() || sources.find(s => s.id === [...chosen][0]).title;
        const group = { id: `group-${Date.now()}-${Math.random().toString(36).slice(2)}`, title, sourceIds: [...chosen] };
        prefs.groups.push(group);
        persist();
        buildEntries();
        closeModal();
        openEntry(entries.find(e => e.id === group.id));
    }, 'primary-button')));
}
function bookmark(record) {
    const index = prefs.bookmarks.findIndex(b => b.entryId === active.id && b.recordId === record.id);
    if (index >= 0)
        prefs.bookmarks.splice(index, 1);
    else {
        if (prefs.bookmarks.length >= 2000) {
            toast('The device has reached its 2,000 saved-message limit.');
            return;
        }
        prefs.bookmarks.push({ entryId: active.id, recordId: record.id, index: record.index, date: record.wallTime });
    }
    persist();
    reader.refreshSaved();
}
function savedMessages() {
    if (!prefs) {
        toast('Open an archive library first.');
        return;
    }
    const content = el('div', { class: 'form-stack' }, el('p', { class: 'section-note', text: 'Only message identifiers and dates are saved on this device. The conversation text stays in the source files.' }));
    for (const saved of prefs.bookmarks.slice(-200).reverse()) {
        const entry = entries.find(e => e.id === saved.entryId);
        if (!entry)
            continue;
        content.append(button(`${entry.title} · ${dateLabel(saved.date)} · message ${number(saved.index + 1)}`, () => {
            closeModal();
            openEntry(entry, { recordId: saved.recordId });
        }, 'search-result'));
    }
    if (!prefs.bookmarks.length)
        content.append(empty('No saved messages', 'Use the bookmark beside a message to return to it later.'));
    if (prefs.bookmarks.length > 200)
        content.append(el('p', { class: 'section-note', text: 'Showing the 200 most recently saved messages.' }));
    openModal('Saved messages', content);
}
function settings() {
    if (!prefs) {
        openModal('Reader settings', el('div', { class: 'form-stack' }, el('p', { text: 'Open an archive library to set your name and reading preferences.' }), button('Connect private server', () => {
            closeModal();
            serverConnect();
        }, 'primary-button'), aboutSection()));
        return;
    }
    const names = el('textarea', { rows: 4, value: prefs.names.join('\n'), maxLength: 10000 }), remember = el('input', { type: 'checkbox', checked: prefs.remember });
    const content = el('div', { class: 'form-stack' }, label('Your exact names in these exports, one per line', names), el('p', { class: 'section-note', text: 'Messages matching these full sender names appear on the right. Phone numbers and old names can be added separately. Matching is case-sensitive.' }), el('label', { class: 'checkbox-line' }, remember, 'Remember reading positions, names, date choices and joined views on this device'), button('Save settings', () => {
        prefs.names = names.value.split('\n').map(n => n.trim()).filter(Boolean).slice(0, 50);
        prefs.remember = remember.checked;
        if (prefs.remember)
            persist();
        else
            saveState(adapter.mode, { remember: false });
        reader.refreshSaved();
        closeModal();
    }, 'primary-button'));
    if (prefs.groups.length)
        content.append(button('Remove saved joined views', () => {
            prefs.groups = [];
            persist();
            buildEntries();
            closeModal();
            toast('Saved joined views removed. Source exports were not changed.');
        }, 'quiet-button'));
    content.append(button('Export this conversation', () => exportDialog(), 'quiet-button'), button('Clear this device and close the archive', async () => {
        connectionGeneration++;
        clearInterval(refreshTimer);
        cancelWork();
        resetReader();
        adapter.release();
        releaseDownloads();
        clearDeviceState();
        let note = 'Reader state cleared on this device. Source files were not changed.';
        if (adapter.mode === 'server') {
            try {
                const result = await adapter.logout();
                if (result.externalAuthenticationRemains)
                    note += ' Your web-server login remains active; sign out of that service separately.';
            }
            catch {
                note += ' Server sign-out failed. Close the browser session and check the private server.';
            }
        }
        sources = [];
        entries = [];
        prefs = null;
        adapter = null;
        known.clear();
        $('chatList').replaceChildren();
        $('libraryCount').textContent = 'No library open';
        $('connectionLabel').textContent = 'Reader closed';
        closeModal();
        toast(note);
    }, 'quiet-button'));
    if (adapter.mode !== 'server')
        content.append(button('Connect private server', () => {
            closeModal();
            serverConnect();
        }, 'text-button'));
    content.append(aboutSection());
    openModal('Reader settings', content);
}
async function inspect(index) {
    const current = worker;
    if (!current)
        return;
    try {
        const r = await current.request('detail', { index });
        if (worker !== current)
            return;
        const content = el('div', { class: 'form-stack' }, el('p', { class: 'section-note', text: `${r.sender || 'System record'} · ${r.wallTime.replace('T', ' ')} · ${r.precision} precision. Export-local time; no time zone was supplied.` }), el('div', { class: 'message-full', dir: 'auto', text: r.text }));
        if (r.originCount > r.origins.length)
            content.append(el('p', { class: 'section-note', text: `Showing ${r.origins.length} of ${r.originCount} source locations. A data export contains every location.` }));
        for (const origin of r.origins) {
            const details = el('details', { class: 'source-card' }, el('summary', { text: `${origin.source.title} · lines ${origin.startLine}–${origin.endLine}` }), el('p', { class: 'section-note', text: `${dateReading(origin.source)}. Text encoding: ${origin.source.encoding}.` }), el('pre', { class: 'message-full', text: origin.raw }), origin.rawTruncated ? el('p', { class: 'section-note', text: 'Showing the first 65,536 characters. A JSONL export holds the whole message.' }) : null);
            content.append(details);
        }
        content.append(button('Copy message text', async () => {
            try {
                await navigator.clipboard.writeText(r.text);
                toast('Message text copied.');
            }
            catch {
                toast('Clipboard access is unavailable on this origin. Select the text and copy it manually.');
            }
        }, 'quiet-button'));
        openModal('Message details', content);
    }
    catch (e) {
        report(e);
    }
}
async function preview(asset) {
    const current = adapter;
    current.release('modal');
    const panel = el('div', { class: 'form-stack' }, el('p', { class: 'section-note', text: `${bytes(asset.size)}${asset.references !== undefined ? ` · ${number(asset.references)} ${asset.references === 1 ? 'message' : 'messages'}` : ''}` }));
    openModal(asset.name, panel);
    const download = button('Download original file', async () => {
        try {
            const url = await current.assetURL(asset, { download: true, owner: 'download' });
            const a = el('a', { href: url, download: asset.name, rel: 'noopener' });
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => current.release('download'), 30000);
        }
        catch (e) {
            report(e);
        }
    }, 'quiet-button');
    panel.append(download);
    try {
        if (!['image', 'video', 'audio'].includes(asset.kind))
            throw new Error('This format is download-only. Active documents are never embedded.');
        const url = await current.assetURL(asset, { owner: 'modal' });
        if (!panel.isConnected)
            return;
        const media = asset.kind === 'image' ? el('img', { src: url, alt: asset.name, class: 'media-preview' }) : el(asset.kind, { src: url, controls: true, preload: 'metadata', class: 'media-player' });
        media.onerror = () => {
            if (media.isConnected)
                media.replaceWith(el('p', { class: 'section-note', text: 'The browser could not preview this file. Download the original to open it locally.' }));
        };
        panel.prepend(media);
        if (asset.firstIndex !== null && asset.firstIndex !== undefined)
            panel.append(button('Show this file in the conversation', () => {
                closeModal();
                reader.jump(asset.firstIndex);
            }, 'text-button'));
    }
    catch (e) {
        if (panel.isConnected)
            panel.prepend(el('p', { class: 'section-note', text: e.message }));
    }
}
function dateJump() {
    if (!worker)
        return;
    const input = el('input', { type: 'date', min: summary.first?.slice(0, 10), max: summary.last?.slice(0, 10), value: summary.last?.slice(0, 10), autofocus: true });
    openModal('Go to a date', el('form', { class: 'form-stack', onsubmit: async (e) => {
            e.preventDefault();
            try {
                const result = await worker.request('jump', { date: input.value });
                closeModal();
                reader.jump(result.index);
            }
            catch (error) {
                report(error);
            }
        } }, label('Conversation date', input), el('button', { type: 'submit', class: 'primary-button', text: 'Show conversation' })));
}
function openDrawer(tab = 'search', options = {}) {
    if (!worker && !options.global) {
        toast('Open a conversation first.');
        return;
    }
    if (!drawer.open)
        drawerReturn = document.activeElement;
    if (!drawer.open) {
        if (matchMedia('(max-width:1099px)').matches)
            drawer.showModal();
        else
            drawer.show();
    }
    $('shell').classList.add('with-drawer');
    renderDrawer(tab, options);
}
function closeDrawer() {
    if (drawer.open)
        drawer.close();
}
function disposeDrawer() {
    if (drawerTransition) {
        drawerTransition--;
        return;
    }
    drawerGeneration++;
    globalGeneration++;
    globalWorker?.terminate();
    globalWorker = null;
    clearTimeout(searchTimer);
    adapter?.release('drawer');
    body.replaceChildren();
    $('shell').classList.remove('with-drawer');
    if (drawerReturn?.isConnected)
        drawerReturn.focus();
    drawerReturn = null;
}
function renderDrawer(tab, options = {}) {
    const generation = ++drawerGeneration;
    globalGeneration++;
    globalWorker?.terminate();
    globalWorker = null;
    adapter.release('drawer');
    clearTimeout(searchTimer);
    body.replaceChildren();
    body.setAttribute('aria-labelledby', `tab-${tab}`);
    $('drawerTitle').textContent = options.global ? 'Search all conversations' : { search: 'Find a message', media: 'Media and files', insights: 'Conversation activity', sources: 'Archive details' }[tab];
    for (const b of drawer.querySelectorAll('[data-tab]')) {
        const selected = b.dataset.tab === tab;
        b.setAttribute('aria-selected', String(selected));
        b.tabIndex = selected ? 0 : -1;
    }
    if (tab === 'search')
        searchPanel(generation, options.global);
    if (tab === 'media')
        mediaPanel(generation);
    if (tab === 'insights')
        insightsPanel();
    if (tab === 'sources')
        sourcesPanel(generation);
}
function searchPanel(generation, global = false) {
    const input = el('input', { type: 'search', placeholder: global ? 'Search every export' : 'Search the whole conversation', maxLength: 512, 'aria-label': global ? 'Search every export' : 'Search conversation' });
    const results = el('div'), status = el('p', { class: 'search-summary', role: 'status', text: global ? 'Search reads exports one at a time. Sources are counted separately.' : 'Search covers all messages, including text outside the reading window.' });
    const help = el('p', { class: 'section-note', text: 'Try "launch plan", from:"Alex Morgan", after:2026-08-01, before:2026-08-31 or has:image. Dates include the selected day.' });
    let query = '', page = 0, requestSequence = 0;
    const run = async (offset = 0) => {
        if (generation !== drawerGeneration)
            return;
        const sequence = ++requestSequence, requestedQuery = input.value;
        query = requestedQuery;
        page = offset;
        if (global) {
            if (query.trim())
                await globalSearch(query, results, status, generation);
            return;
        }
        const current = worker;
        try {
            const data = await current.request('search', { query, offset, limit: 30 });
            if (generation !== drawerGeneration || sequence !== requestSequence || requestedQuery !== input.value || current !== worker || page !== offset)
                return;
            status.textContent = `${number(data.total)} matching ${data.total === 1 ? 'record' : 'records'}`;
            paintResults(results, data.records, () => active, query);
            results.append(pager(offset, data.total, 30, run));
        }
        catch (e) {
            if (generation === drawerGeneration)
                status.textContent = e.message;
        }
    };
    if (global) {
        const form = el('form', { onsubmit: e => {
                e.preventDefault();
                run();
            } }, label('Words or search operators', input), button('Search library', () => run(), 'primary-button'));
        body.append(form, status, help, results);
    }
    else {
        input.oninput = () => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => run(0), 180);
        };
        body.append(label('Words or search operators', input), status, help, results);
        run();
    }
    requestAnimationFrame(() => input.focus());
}
function paintResults(target, records, entryFor, query) {
    target.replaceChildren();
    const terms = query.split(/\s+/).filter(x => x && !x.includes(':')).map(x => x.replaceAll('"', ''));
    for (const record of records) {
        const entry = entryFor(record);
        const result = button('', () => {
            closeDrawer();
            if (entry?.id === active?.id)
                reader.jump(record.index);
            else if (entry)
                openEntry(entry, { recordId: record.id });
        }, 'search-result');
        result.append(el('span', { class: 'row-between' }, el('strong', { text: record.sender || 'System' }), el('span', { class: 'small muted', text: dateLabel(record.wallTime) })), el('span', { class: 'small muted', text: entry?.title || '' }), el('span', { dir: 'auto' }, highlight(record.text.slice(0, 700), terms)));
        target.append(result);
    }
    if (!records.length)
        target.append(empty('No matching messages', 'Try fewer words or a different date range.'));
}
/**
 * Searches every export one at a time in a short-lived worker, so memory holds one source at
 * a time. Up to 500 results are kept; a source that fails is reported and the search continues.
 */
async function globalSearch(query, target, status, drawerToken) {
    const generation = ++globalGeneration;
    globalWorker?.terminate();
    globalWorker = null;
    target.replaceChildren();
    const results = [], failures = [];
    let scanned = 0, totalMatches = 0;
    const start = performance.now();
    const cancel = button('Cancel search', () => {
        globalGeneration++;
        globalWorker?.terminate();
        globalWorker = null;
        status.textContent = `Cancelled after ${scanned}/${sources.length} exports. Results are incomplete.`;
    }, 'quiet-button');
    target.append(cancel);
    for (const source of sources) {
        if (generation !== globalGeneration || drawerToken !== drawerGeneration)
            return;
        const w = new WorkerClient();
        globalWorker = w;
        try {
            const order = Object.hasOwn(prefs.dateOrders, source.id) ? prefs.dateOrders[source.id] : 'auto';
            const descriptor = await adapter.descriptor(source.id, order);
            if (generation !== globalGeneration)
                return;
            await w.request('load', { sources: [descriptor], merge: false });
            const data = await w.request('search', { query, limit: Math.max(1, Math.min(100, 500 - results.length)) });
            totalMatches += data.total;
            for (const record of data.records)
                if (results.length < 500)
                    results.push({ ...record, entryId: source.id });
            scanned++;
        }
        catch (e) {
            if (e.name === 'AbortError')
                return;
            failures.push({ title: source.title, message: e.message });
            scanned++;
        }
        finally {
            w.terminate();
            if (globalWorker === w)
                globalWorker = null;
        }
        if (generation !== globalGeneration)
            return;
        status.textContent = `Searched ${scanned}/${sources.length} exports · ${number(totalMatches)} source matches`;
    }
    if (generation !== globalGeneration || drawerToken !== drawerGeneration)
        return;
    paintResults(target, results, r => entries.find(e => e.id === r.entryId), query);
    status.textContent = `${number(totalMatches)} source matches · ${scanned - failures.length}/${sources.length} exports searched successfully · ${((performance.now() - start) / 1000).toFixed(1)} s. Showing ${results.length}${totalMatches > 500 ? ' of ' + number(totalMatches) : ''}.`;
    if (totalMatches > 500)
        target.prepend(el('p', { class: 'section-note', text: 'The library preview shows the first 500 matching records. Narrow the search or open an individual conversation for its complete results.' }));
    for (const failure of failures.slice(0, 100))
        target.append(el('p', { class: 'section-note warning', text: `${failure.title}: ${failure.message}` }));
    if (failures.length > 100)
        target.append(el('p', { class: 'section-note warning', text: `${failures.length} sources failed; the first 100 diagnostics are shown.` }));
}
async function mediaPanel(generation) {
    let kind = '';
    const filters = el('div', { class: 'filter-row' }), results = el('div');
    for (const [value, text] of [['', 'All'], ['image', 'Photos'], ['video', 'Videos'], ['audio', 'Audio'], ['file', 'Files']])
        filters.append(button(text, () => {
            kind = value;
            for (const b of filters.children)
                b.classList.toggle('active', b.textContent === text);
            load(0);
        }, 'filter-chip' + (!value ? ' active' : '')));
    body.append(filters, el('p', { class: 'section-note', text: 'Each file belongs to the export it came from. Files with the same name in different exports are listed separately.' }), results);
    let request = 0;
    async function load(offset) {
        const sequence = ++request;
        try {
            const data = await worker.request('media', { kind, offset, limit: 30 });
            if (generation !== drawerGeneration || sequence !== request)
                return;
            adapter.release('drawer');
            const grid = el('div', { class: 'media-grid' });
            for (const asset of data.files) {
                const card = button('', () => preview(asset), 'media-card');
                if (asset.kind === 'image') {
                    const image = el('img', { class: 'media-thumb', alt: asset.name, loading: 'lazy' });
                    card.append(image);
                    adapter.assetURL(asset, { owner: 'drawer' }).then(url => {
                        if (generation === drawerGeneration && sequence === request && image.isConnected)
                            image.src = url;
                    }).catch(() => {
                        if (image.isConnected)
                            image.replaceWith(el('span', { class: 'media-thumb', text: 'Preview unavailable' }));
                    });
                    image.onerror = () => image.replaceWith(el('span', { class: 'media-thumb', text: 'Open file' }));
                }
                else if (asset.kind === 'video') {
                    // Metadata preload with a 0.1 s media fragment (https://www.w3.org/TR/media-frags/)
                    // shows the opening frame as the thumbnail without playing the video.
                    const frame = el('span', { class: 'media-thumb video-thumb' }), video = el('video', { muted: true, playsInline: true, preload: 'metadata', tabIndex: -1, 'aria-hidden': 'true' });
                    frame.append(video, icon('video'));
                    card.append(frame);
                    adapter.assetURL(asset, { owner: 'drawer' }).then(url => {
                        if (generation === drawerGeneration && sequence === request && video.isConnected)
                            video.src = url + '#t=0.1';
                    }).catch(() => {
                        if (frame.isConnected)
                            frame.replaceChildren('Preview unavailable');
                    });
                    video.onerror = () => {
                        if (frame.isConnected)
                            frame.replaceChildren('Video');
                    };
                }
                else
                    card.append(el('span', { class: 'media-thumb', text: asset.kind === 'audio' ? 'Voice note' : 'Document' }));
                card.append(el('span', { class: 'media-name', text: asset.name }), el('span', { class: 'small muted', text: `${bytes(asset.size)} · ${number(asset.references)} ${asset.references === 1 ? 'message' : 'messages'}` }));
                grid.append(card);
            }
            results.replaceChildren(data.files.length ? grid : empty('No files in this view', 'An export without media can still be read in full.'), pager(offset, data.total, 30, load));
        }
        catch (e) {
            if (generation === drawerGeneration)
                results.replaceChildren(el('p', { class: 'section-note', text: e.message }));
        }
    }
    load(0);
}
function insightsPanel() {
    const s = summary;
    if (!s)
        return;
    body.append(el('div', { class: 'metric-hero' }, el('strong', { text: number(s.messages) }), el('span', { text: 'messages' })), el('div', { class: 'metric-grid' }, ...[[s.participantCount, 'participants'], [s.activeDays, 'active days'], [s.media, 'media messages'], [s.links, 'messages with links']].map(([n, t]) => el('div', {}, el('strong', { text: number(n) }), el('span', { text: t })))));
    body.append(el('p', { class: 'section-note', text: `${dateLabel(s.first)} to ${dateLabel(s.last)}. ${number(s.system)} system records are excluded from activity and participant counts.` }));
    const activity = el('div', { class: 'activity-bars', 'aria-label': 'Messages per day over the last 30 archive days', role: 'img' });
    const max = Math.max(1, ...s.activity.map(a => a.count));
    for (const day of s.activity)
        activity.append(button('', async () => {
            const result = await worker.request('jump', { date: day.date });
            closeDrawer();
            reader.jump(result.index);
        }, 'bar-track'));
    [...activity.children].forEach((bar, i) => {
        bar.style.height = `${Math.max(3, s.activity[i].count / max * 100)}%`;
        bar.title = `${s.activity[i].date}: ${s.activity[i].count} messages`;
        bar.setAttribute('aria-label', bar.title);
    });
    body.append(el('h3', { text: 'Messages over the last 30 archive days' }), activity, el('p', { class: 'chart-axis', text: `${s.activity[0]?.date || ''} → ${s.activity.at(-1)?.date || ''}` }), el('h3', { text: 'Messages by participant' }));
    const top = s.participants.slice(0, 12), largest = Math.max(1, ...top.map(p => p.count));
    for (const p of top) {
        const fill = el('span', { class: 'bar-fill' });
        fill.style.width = `${p.count / largest * 100}%`;
        body.append(el('div', { class: 'participant' }, el('div', { class: 'row-between' }, el('span', { text: p.name }), el('strong', { text: number(p.count) })), el('div', { class: 'bar-track' }, fill)));
    }
    if (s.participantCount > 12)
        body.append(el('p', { class: 'section-note', text: `Showing the 12 most active participants of ${number(s.participantCount)}.` }));
    body.append(el('h3', { text: 'Activity by weekday and hour' }));
    const heat = el('div', { class: 'heatmap', role: 'img', 'aria-label': 'Activity by weekday, Monday to Sunday, and hour 00 to 23. Export-local time.' }), peak = Math.max(1, ...s.week.flat());
    for (let d = 0; d < 7; d++)
        for (let h = 0; h < 24; h++) {
            const count = s.week[d][h];
            heat.append(el('span', { class: `level-${count ? Math.max(1, Math.ceil(count / peak * 4)) : 0}`, title: `${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][d]} ${String(h).padStart(2, '0')}:00 · ${count} messages` }));
        }
    // The counts download leaves out participant names and the last message preview.
    body.append(el('div', { class: 'heatmap-wrapper' }, heat), el('p', { class: 'section-note', text: 'Rows run Monday to Sunday; columns run 00:00 to 23:00. These are export-local times, not converted time zones.' }), button('Export counts as JSON', () => downloadBlob(new Blob([JSON.stringify((({ participants, lastPreview, participantsShown, ...counts }) => counts)(s), null, 2)], { type: 'application/json' }), 'chronicle-counts.json'), 'quiet-button'));
}
async function sourcesPanel(generation) {
    if (!summary)
        return;
    const joined = summary.merge ? ` ${number(summary.coalesced)} that appear in more than one export are shown once, and an entry repeated inside a single export is always kept.` : '';
    body.append(el('p', { class: 'section-note', text: `${number(summary.inputRecords)} entries in ${summary.sources === 1 ? 'this export' : 'the exports'}${summary.merge ? `, ${number(summary.records)} after overlapping exports are joined` : ''}.${joined}` }));
    if (summary.merge)
        body.append(el('p', { class: 'section-note', text: 'Messages with attachments are never joined, because two files with the same name can hold different content.' }));
    const results = el('div');
    let ledgerRequest = 0;
    body.append(results, button('Export conversation data', exportDialog, 'primary-button'));
    async function load(offset) {
        const request = ++ledgerRequest;
        try {
            const data = await worker.request('ledger', { offset, limit: 10 });
            if (generation !== drawerGeneration || request !== ledgerRequest)
                return;
            results.replaceChildren();
            for (const s of data.sources) {
                const card = el('section', { class: 'source-card' }, el('h3', { text: s.title }), el('p', { class: 'source-meta', text: `${number(s.recordCount)} entries · ${number(s.lines)} lines · ${bytes(s.bytes)}` }), el('p', { class: 'section-note', text: `${dateReading(s)}. Text encoding: ${s.encoding}. ${passages(s.diagnosticCount)}.` }));
                card.append(button('Change date interpretation', () => dateOrderDialog({ message: 'Choose the date order to use when reopening this export.', details: { sourceId: s.id, title: s.title } }, active), 'text-button'));
                for (const [index, d] of s.diagnostics.slice(0, 10).entries())
                    card.append(button(`${PASSAGE_KINDS[d.code] || d.code} · lines ${d.startLine}–${d.endLine}`, async () => {
                        try {
                            const detail = await worker.request('diagnostic', { sourceId: s.id, index });
                            openModal('Text not read as messages', el('div', { class: 'form-stack' }, el('p', { class: 'section-note', text: `${s.title} · ${PASSAGE_KINDS[detail.code] || detail.code}` }), el('pre', { class: 'message-full', text: detail.raw }), detail.rawTruncated ? el('p', { class: 'section-note', text: 'Showing the first 65,536 characters. A JSONL export holds the whole passage.' }) : null));
                        }
                        catch (e) {
                            report(e);
                        }
                    }, 'text-button'));
                if (s.diagnosticCount > 10)
                    card.append(el('p', { class: 'section-note', text: 'The first 10 passages are shown here. A JSONL export holds every one.' }));
                results.append(card);
            }
            results.append(pager(offset, data.total, 10, load));
        }
        catch (e) {
            report(e);
        }
    }
    load(0);
}
function releaseDownloads() {
    for (const [url, timer] of downloads) {
        clearTimeout(timer);
        URL.revokeObjectURL(url);
    }
    downloads.clear();
}
function downloadBlob(blob, name) {
    if (downloads.size >= 4) {
        toast('Four downloads are still being prepared. Retry after they finish.');
        return;
    }
    const url = URL.createObjectURL(blob), link = el('a', { href: url, download: name });
    document.body.append(link);
    link.click();
    link.remove();
    downloads.set(url, setTimeout(() => {
        URL.revokeObjectURL(url);
        downloads.delete(url);
    }, 30000));
}
function exportDialog() {
    if (!worker) {
        toast('Open a conversation first.');
        return;
    }
    const format = el('select', {}, el('option', { value: 'jsonl', text: 'JSONL · every message with its source lines, and any text not read as messages' }), el('option', { value: 'csv', text: 'CSV · one row per message with its source lines' }));
    const acknowledge = el('input', { type: 'checkbox' }), run = button('Create export', async () => {
        if (!acknowledge.checked) {
            toast('Confirm that this export contains private conversation content.');
            return;
        }
        if (exportBusy)
            return;
        exportBusy = true;
        run.disabled = true;
        const current = worker;
        try {
            await current.request('exportStart', { format: format.value });
            const chunks = [];
            let size = 0;
            for (;;) {
                if (current !== worker)
                    throw new Error('The conversation changed. The export was cancelled.');
                const part = await current.request('exportNext');
                size += new TextEncoder().encode(part.text).length;
                if (size > LIMITS.exportBytes)
                    throw new Error('The browser export exceeds 64 MiB. Use the shared-core CLI for a larger export.');
                chunks.push(part.text);
                if (part.done)
                    break;
            }
            downloadBlob(new Blob(chunks, { type: format.value === 'csv' ? 'text/csv;charset=utf-8' : 'application/x-ndjson' }), `chronicle-export.${format.value}`);
            closeModal();
            toast('Conversation export created. Keep it with the same care as the original archive.');
        }
        catch (e) {
            report(e);
        }
        finally {
            exportBusy = false;
            run.disabled = false;
        }
    }, 'primary-button');
    openModal('Export conversation', el('div', { class: 'form-stack' }, label('Export format', format), el('p', { class: 'section-note', text: 'The export contains private message text, participant names and source locations. CSV cells are guarded against formula execution; import them as text.' }), el('label', { class: 'checkbox-line' }, acknowledge, 'I understand that this file contains conversation content.'), run));
}
// Interface wiring, run once when the module loads.
initModal();
decorate();
setTheme(theme());
$('chooseFiles').onclick = () => $('fileInput').click();
$('openFolder').onclick = () => $('folderInput').click();
for (const [id, allText] of [['folderInput', false], ['fileInput', true]])
    $(id).onchange = async (e) => {
        if (!e.target.files.length)
            return;
        progress('Reading the selected file catalogue');
        try {
            const next = await new LocalAdapter().init(e.target.files, { allText });
            await connect(next);
        }
        catch (error) {
            report(error);
        }
        finally {
            e.target.value = '';
            progress('');
        }
    };
$('refreshLibrary').onclick = refreshLibrary;
$('contactSearch').oninput = () => renderLibrary();
$('joinExports').onclick = joinExports;
$('settingsButton').onclick = settings;
$('savedMessages').onclick = savedMessages;
$('themeToggle').onclick = () => {
    const value = setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
    $('themeToggle').setAttribute('aria-label', value === 'light' ? 'Switch to dark theme' : 'Switch to light theme');
};
$('showChats').onclick = () => {
    $('shell').classList.remove('reading');
    closeDrawer();
    $('contactSearch').focus();
};
$('backToLibrary').onclick = () => {
    $('shell').classList.remove('reading');
    $('contactSearch').focus();
};
$('searchMessages').onclick = () => openDrawer('search');
$('showMedia').onclick = () => openDrawer('media');
$('showInsights').onclick = () => openDrawer('insights');
$('showSources').onclick = () => openDrawer('sources');
$('sourcePill').onclick = () => openDrawer('sources');
$('dateJumpButton').onclick = dateJump;
$('librarySearch').onclick = () => {
    if (!adapter || !sources.length) {
        toast('Open a library first.');
        return;
    }
    openDrawer('search', { global: true });
};
$('closeDrawer').onclick = closeDrawer;
drawer.addEventListener('close', disposeDrawer);
$('modal').addEventListener('close', () => {
    adapter?.release('modal');
});
for (const tab of drawer.querySelectorAll('[data-tab]'))
    tab.onclick = () => renderDrawer(tab.dataset.tab);
drawer.querySelector('[role="tablist"]').addEventListener('keydown', e => {
    const tabs = [...drawer.querySelectorAll('[data-tab]')], i = tabs.indexOf(document.activeElement);
    if (i < 0)
        return;
    let next;
    if (e.key === 'ArrowRight')
        next = (i + 1) % tabs.length;
    if (e.key === 'ArrowLeft')
        next = (i + tabs.length - 1) % tabs.length;
    if (e.key === 'Home')
        next = 0;
    if (e.key === 'End')
        next = tabs.length - 1;
    if (next !== undefined) {
        e.preventDefault();
        tabs[next].focus();
        renderDrawer(tabs[next].dataset.tab);
    }
});
document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!$('modal').open)
            openDrawer('search');
    }
    if (e.key === 'Escape' && drawer.open && !$('modal').open)
        closeDrawer();
});
window.addEventListener('pagehide', () => {
    clearInterval(refreshTimer);
    cancelWork();
    worker?.terminate();
    adapter?.release();
    releaseDownloads();
});
// A page restored from the back-forward cache has lost its workers and object URLs, so it reloads.
window.addEventListener('pageshow', e => {
    if (e.persisted)
        location.reload();
});
// Below 1100 px the panel is modal. Crossing the width reopens it in the other mode; the
// transition counter stops that close from disposing the panel's contents.
matchMedia('(max-width:1099px)').addEventListener('change', () => {
    if (!drawer.open)
        return;
    const focus = document.activeElement;
    drawerTransition++;
    drawer.close();
    requestAnimationFrame(() => {
        if (matchMedia('(max-width:1099px)').matches)
            drawer.showModal();
        else
            drawer.show();
        if (focus?.isConnected)
            focus.focus();
    });
});
serverConnect();
