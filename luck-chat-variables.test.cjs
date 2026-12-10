const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'luck-chat-variables.user.js'), 'utf8');

// Minimal DOM/event fixture. The input has React-style value tracking so using
// the ordinary JS setter would make the simulated game miss the changed text.
function setup({ titleText = '123.4 EPH2h 08m', initial = '', selection, hiddenTitle = false, storage = {} } = {}) {
    const listeners = new Map();
    const microtasks = [];
    const timers = new Map();
    let timerId = 0;
    const notices = [];
    const received = [];
    let document;

    class Element {
        constructor(tagName = 'div', parent = null) {
            this.tagName = tagName;
            this.parentElement = parent;
            this.style = {};
            this.isConnected = true;
            this.textContent = '';
        }
        closest(selector) {
            for (let node = this; node; node = node.parentElement) {
                if (selector === '#lll_battle_overviewPanel table'
                    && node.tagName === 'table' && node.closest('#lll_battle_overviewPanel')) return node;
                if (selector === '#lll_battle_overviewPanel' && node.id === 'lll_battle_overviewPanel') return node;
                if (selector === '.lll_popup_root' && node.className === 'lll_popup_root') return node;
            }
            return null;
        }
        querySelector(selector) { return this.childrenBySelector?.[selector] ?? null; }
        setAttribute() {}
        remove() { this.isConnected = false; }
    }

    class HTMLInputElement extends Element {
        constructor() {
            super('input');
            this._value = initial;
            this.trackedValue = initial;
            const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            Object.defineProperty(this, 'value', {
                get: descriptor.get,
                set(value) { this.trackedValue = String(value); descriptor.set.call(this, value); },
            });
            [this.selectionStart, this.selectionEnd] = selection ?? [initial.length, initial.length];
        }
        get value() { return this._value; }
        set value(value) { this._value = String(value); }
        focus() { document.activeElement = this; }
        setSelectionRange(start, end) {
            this.selectionStart = Math.min(start, this.value.length);
            this.selectionEnd = Math.min(end, this.value.length);
        }
        dispatchEvent(event) {
            event.target = this;
            emit(event);
            // A delegated game input listener runs after document capture.
            if (this.trackedValue !== this.value) {
                this.trackedValue = this.value;
                received.push(this.value);
            }
        }
    }

    const popup = new Element();
    popup.className = 'lll_popup_root';
    const panel = new Element('div', popup);
    panel.id = 'lll_battle_overviewPanel';
    const table = new Element('table', panel);
    const cell = new Element('td', table);
    const title = new Element('div', popup);
    title.style.display = hiddenTitle ? 'none' : 'block';
    const titleContent = new Element('div', title);
    titleContent.textContent = titleText;
    title.childrenBySelector = { '.lll_tab_pageTitleText': titleContent };
    popup.childrenBySelector = { '.lll_tab_pageTitle': title };
    const input = new HTMLInputElement();
    document = {
        activeElement: null,
        body: { appendChild: node => notices.push(node) },
        createElement: tag => new Element(tag),
        querySelector: () => input,
        addEventListener(type, listener, capture) {
            assert.equal(capture, true);
            listeners.set(type, [...(listeners.get(type) ?? []), listener]);
        },
    };
    function emit(event) {
        for (const listener of listeners.get(event.type) ?? []) listener(event);
    }
    const context = vm.createContext({
        document, Element, HTMLInputElement,
        localStorage: { getItem: key => storage[key] ?? null, setItem: (key, value) => { storage[key] = value; } },
        Event: class { constructor(type) { this.type = type; this.isTrusted = false; } },
        queueMicrotask: callback => microtasks.push(callback),
        setTimeout(callback, delay) {
            timers.set(++timerId, { callback, delay });
            return timerId;
        },
        clearTimeout: id => timers.delete(id),
    });
    vm.runInContext(source.replace('    observeBattleData();', `
    globalThis.teamApi = { summarizeTeam, receiveBattleData, getBattle: () => battle,
        fillTeamChat, teamValues, teamText, teamPriceReader, observeBattleData, addTeamToggle, addTeamFormat };
    observeBattleData();`), context);

    // Same ordering as the supplied plugin's ChatPanel.insertToInput:
    // native setter -> synthetic input -> old-length caret -> focus.
    function originalInsert(text) {
        const start = input.selectionStart;
        const end = input.selectionEnd;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, input.value.substring(0, start) + text + input.value.substring(end));
        input.dispatchEvent({ type: 'input', isTrusted: false });
        input.selectionStart = input.selectionEnd = start + text.length;
        input.focus();
    }
    function checkpoint() { while (microtasks.length) microtasks.shift()(); }
    function flush() {
        checkpoint();
        for (const [id, timer] of timers) {
            if (timer.delay === 0) { timers.delete(id); timer.callback(); checkpoint(); }
        }
    }
    function gesture(text, { type = 'dblclick', ctrlKey = false, enabled = true, target = cell } = {}) {
        emit({ type, ctrlKey, target });
        // Native UI dispatch may run microtasks BETWEEN event listeners.
        // The pending transaction must survive until the original target handler.
        checkpoint();
        if (enabled) originalInsert(text);
        flush();
    }
    return { input, received, notices, cell, panel, titleContent, emit, flush, gesture, originalInsert, Element,
        team: context.teamApi, context };
}

test('fills every new alias and duplicate before the game reads the input event', () => {
    const env = setup();
    env.gesture('EPH={eph}/{EPH}/{eph}, time={duration}/{time}, income=1M, luck=88.88%');
    const expected = 'EPH=123.4/123.4/123.4, time=2h 08m/2h 08m, income=1M, luck=88.88%';
    assert.equal(env.input.value, expected);
    assert.deepEqual(env.received, [expected]);
    assert.equal(env.notices.length, 0);
    assert.equal(env.input.selectionStart, expected.length);
});

test('Ctrl-click fills selected range, preserves surrounding tokens, restores caret', () => {
    const initial = '保留 {eph} [替换] 后缀 {duration}';
    const start = initial.indexOf('[替换]');
    const env = setup({ initial, selection: [start, start + '[替换]'.length] });
    env.gesture('{eph} EPH / {duration}', { type: 'click', ctrlKey: true });
    const inserted = '123.4 EPH / 2h 08m';
    assert.equal(env.input.value, '保留 {eph} ' + inserted + ' 后缀 {duration}');
    assert.equal(env.input.selectionStart, start + inserted.length);
    assert.equal(env.input.selectionEnd, env.input.selectionStart);
    assert.deepEqual(env.received, [env.input.value]);
});

test('does not process manual/other-plugin inserts, plain clicks, or clicks outside a table', () => {
    for (const options of [null, { type: 'click' }, { outside: true }]) {
        const env = setup();
        if (options === null) { env.originalInsert('{eph} {duration}'); env.flush(); }
        else env.gesture('{eph} {duration}', options.outside ? { target: env.panel } : options);
        assert.equal(env.input.value, '{eph} {duration}');
    }
});

test('disabled insertion expires before later manual or other-plugin input', () => {
    const env = setup();
    env.gesture('unused', { enabled: false });
    env.originalInsert('{eph}');
    env.flush();
    assert.equal(env.input.value, '{eph}');
});

test('trusted manual typing is not replaced even during a pending gesture', () => {
    const env = setup();
    env.emit({ type: 'dblclick', target: env.cell });
    env.input.value = '{eph}';
    env.emit({ type: 'input', target: env.input, isTrusted: true });
    env.flush();
    assert.equal(env.input.value, '{eph}');
});

test('missing/hidden/invalid titles retain tokens and show a notice', () => {
    for (const options of [{ titleText: '' }, { hiddenTitle: true }, { titleText: 'NaN EPH0h 00m' }]) {
        const env = setup(options);
        env.gesture('{eph} {duration}');
        assert.equal(env.input.value, '{eph} {duration}');
        assert.equal(env.notices.length, 1);
    }
});

test('unavailable duration does not prevent filling available EPH', () => {
    const env = setup({ titleText: '55.0 EPHinvalid' });
    env.gesture('{eph} {duration}');
    assert.equal(env.input.value, '55.0 {duration}');
    assert.equal(env.notices.length, 1);
});

test('reads the current popup on every gesture instead of reusing previous data', () => {
    const env = setup({ titleText: '10.0 EPH0h 01m' });
    env.gesture('{eph}/{duration}');
    env.titleContent.textContent = '99.5 EPH12h 59m';
    env.gesture(' {eph}/{duration}');
    assert.equal(env.input.value, '10.0/0h 01m 99.5/12h 59m');
    env.titleContent.textContent = '';
    env.gesture(' {eph}');
    assert.ok(env.input.value.endsWith(' {eph}'));
    assert.equal(env.notices.length, 1);
});

test('unknown/original tokens are left for the original plugin', () => {
    const env = setup();
    env.gesture('{income} {profit.mean} {date} {Duration}');
    assert.equal(env.input.value, '{income} {profit.mean} {date} {Duration}');
    assert.equal(env.notices.length, 0);
});

test('a mismatched insertion is not rewritten', () => {
    const env = setup({ initial: 'before' });
    env.emit({ type: 'dblclick', target: env.cell });
    env.input.value = 'different {eph}';
    env.emit({ type: 'input', target: env.input, isTrusted: false });
    env.flush();
    assert.equal(env.input.value, 'different {eph}');
});

test('a different input cannot consume the prepared insertion', () => {
    const env = setup();
    env.emit({ type: 'dblclick', target: env.cell });
    env.emit({ type: 'input', target: new env.Element('input'), isTrusted: false });
    env.originalInsert('{eph}');
    env.flush();
    assert.equal(env.input.value, '123.4');
});

test('preserves newlines and handles an EPH replacement longer than its token', () => {
    const env = setup({ titleText: '12345.6 EPH100h 00m' });
    env.gesture('一行\n{eph}\n{duration}');
    assert.equal(env.input.value, '一行\n12345.6\n100h 00m');
    assert.equal(env.input.selectionStart, env.input.value.length);
    assert.equal(env.received.length, 1);
});

const fightHrid = '/actions/combat/test';
const coin = '/items/coin';
function fighter(name, count, dropStats = {}) {
    return { character: { name }, combatDetails: { combatStats: dropStats },
        totalLootMap: count ? { [coin]: { itemHrid: coin, count } } : {} };
}
function battleFixture(players, waves = 1) {
    const action = { id: 1, actionHrid: fightHrid, ordinal: 0, partyID: 1 };
    const snapshot = { action, players, waves, duration: 3600 };
    const spawn = { maxSpawnCount: 1, maxTotalStrength: 1,
        spawns: [{ combatMonsterHrid: 'big', strength: 1, rate: 1 }] };
    const client = { actionDetailMap: { [fightHrid]: { combatZoneInfo: { fightInfo: { randomSpawnInfo: spawn } } } },
        combatMonsterDetailMap: { big: { dropTable: [{ itemHrid: coin, minCount: 2, maxCount: 2, dropRate: 0.5 }] },
            small: { dropTable: [] } } };
    return { snapshot, client, spawn };
}

function close(actual, expected, tolerance = 1e-7) {
    assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected}, got ${actual}`);
}

test('combines team loot and gear-adjusted drop rolls into a discrete percentile', () => {
    const env = setup();
    const { snapshot, client } = battleFixture([fighter('A', 1, { combatDropRate: 0.5 }), fighter('B', 0)]);
    const stats = env.team.summarizeTeam(snapshot, client, () => 1);
    assert.equal(stats.income, 1);
    assert.equal(stats.drops.get(coin).count, 1);
    close(stats.drops.get(coin).expected, 1.25);
    close(stats.expected, 1.25);
    close(stats.stddev, Math.sqrt(0.4375));
    // 0 has mass 1/8 and 1 has mass 1/2. Use the midpoint of the tie.
    close(stats.luck, 0.375);
});

test('treats a monster roster as shared by all members of a wave', () => {
    const env = setup();
    const { snapshot, client, spawn } = battleFixture([fighter('A', 1, { combatDropRate: 1 }), fighter('B', 1, { combatDropRate: 1 })]);
    spawn.spawns.push({ combatMonsterHrid: 'small', strength: 1, rate: 1 });
    const summarize = () => env.team.summarizeTeam(snapshot, client, () => 1);
    const stats = summarize();
    close(stats.expected, 1);
    close(stats.stddev, 1);
    close(stats.luck, 0.75); // Actual 2. Team earns either 0 or 2 with equal probability.
    snapshot.waves = 2;
    close(summarize().luck, 0.5); // The two wave-level rolls give 0, 2, 4 with probabilities 1/4, 1/2, 1/4.
});

test('estimates the same percentile when million-coin drops need a coarser FFT grid', () => {
    const env = setup();
    const { snapshot, client } = battleFixture([fighter('A', 1), fighter('B', 0)]);
    const stats = env.team.summarizeTeam(snapshot, client, () => 2_000_000);
    assert.equal(stats.income, 2_000_000);
    assert.equal(stats.expected, 2_000_000);
    close(stats.luck, 0.5, 0.01);
});

test('adds dungeon rewards for every member and leaves luck unavailable before the first completion', () => {
    const env = setup();
    const { snapshot, client } = battleFixture([fighter('A', 2), fighter('B', 2)]);
    client.actionDetailMap[fightHrid].combatZoneInfo = { isDungeon: true, dungeonInfo: { rewardDropTable: [
        { itemHrid: coin, minCount: 1, maxCount: 1, dropRate: 1 },
    ] } };
    const summarize = () => env.team.summarizeTeam(snapshot, client, () => 1);
    const stats = summarize();
    close(stats.expected, 5);
    close(stats.luck, 0.125); // Each reward rounds 2.5 to 2 or 3, P(sum = 4) = 1/4.
    snapshot.waves = 0;
    assert.equal(summarize().luck, null);
    delete snapshot.players[1].totalLootMap;
    assert.equal(summarize(), null);
});

test('reads only inbound game socket messages and invalidates a battle on action change', () => {
    const env = setup();
    class Socket extends EventTarget {
        constructor(url) { super(); this.url = url; }
        send(value) { this.sent = value; }
        receive(message) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })); }
    }
    Object.assign(env.context, { URL, window: { WebSocket: Socket } });
    env.team.observeBattleData();
    const socket = new env.context.window.WebSocket('wss://api.milkywayidle.com/ws?test=1');
    const other = new env.context.window.WebSocket('wss://example.com/ws');
    const { snapshot } = battleFixture([fighter('A', 1), fighter('B', 1)]);
    const initialization = { type: 'init_character_data', characterActions: [snapshot.action] };
    const incoming = { type: 'new_battle', battleId: 2, combatStartTime: new Date(Date.now() - 3000).toISOString(), players: snapshot.players };
    other.receive(initialization);
    other.receive(incoming);
    assert.equal(env.team.getBattle(), undefined);
    socket.receive(initialization);
    socket.receive(incoming);
    assert.equal(env.team.getBattle().waves, 1);
    assert.equal(env.team.getBattle().players.length, 2);
    const runKey = env.team.getBattle().runKey;
    socket.receive({ ...incoming, battleId: 3 });
    assert.equal(env.team.getBattle().runKey, runKey);
    socket.receive({ type: 'actions_updated', endCharacterActions: [{ ...snapshot.action, isDone: true }] });
    assert.equal(env.team.getBattle(), null);
    socket.send('original payload');
    assert.equal(socket.sent, 'original payload');
    assert.ok(socket instanceof Socket);
});

test('uses a separate saved team template and preserves selected chat text boundaries', () => {
    const env = setup({ initial: 'before [replace] after', selection: [7, 16], storage: {
        'thulium.luck-chat-variables.team-format': 'TEAM {income}/{income} {luck} {duration}\n{unknown}',
    } });
    env.team.fillTeamChat({ income: '2M', luck: null, duration: '1h 00m' }, env.team.teamText.en);
    const expected = 'before TEAM 2M/2M {luck} 1h 00m {unknown} after';
    assert.equal(env.input.value, expected);
    assert.deepEqual(env.received, [expected]);
    assert.equal(env.input.selectionStart, expected.indexOf(' after'));
    assert.equal(env.notices.length, 1);
});

test('switches a group overview to team stats, shares its template, and restores the individual cards', () => {
    const storage = { lll_data: JSON.stringify({
        marketData: { market: { [coin]: { 0: { bid: 1, ask: 1 } } } },
        config: { battleDrop: { ui: { overviewInsertToChatAction: 'ctrlClick', overviewUseLegacyUi: false,
            overviewItemMinRarity: -1, overviewShowXpPerDay: true, overviewShowDeathCount: true } } },
    }), 'thulium.luck-chat-variables.team-format': '组队 {income} {luck}' };
    const env = setup({storage});
    const settings = JSON.parse(storage.lll_data);
    const { snapshot, client } = battleFixture([fighter('A', 1), fighter('B', 1)]);
    for (const player of snapshot.players) {
        player.totalSkillExperienceMap = { '/skills/melee': 100 };
        player.deathCount = 1;
    }
    const battleMessage = { type: 'new_battle', combatStartTime: new Date(Date.now() - 3600000).toISOString(),
        battleId: 2, players: snapshot.players };
    const emitBattle = data => env.team.receiveBattleData({ data: JSON.stringify(data) });
    emitBattle({ type: 'init_client_data', ...client });
    emitBattle({ type: 'init_character_data', characterActions: [snapshot.action] });
    emitBattle(battleMessage);
    const makeNode = (tagName = 'div', children = []) => ({
        tagName, children, dataset: {}, style: {}, attributes: {},
        get firstElementChild() { return children[0]; },
        closest() { return null; },
        querySelector(selector) {
            if (selector === '[data-thulium-team-toggle]') return this.children.find(node => 'thuliumTeamToggle' in node.dataset);
            if (selector === 'table') return this.children.find(node => node.tagName === 'table')
                ?? this.children.map(node => node.querySelector?.(selector)).find(Boolean);
            return null;
        },
        querySelectorAll(selector) {
            return selector === '.lll_div_cardTitle' ? this.children : [];
        },
        addEventListener(type, listener) { this[type] = listener; },
        setAttribute(name, value) { this.attributes[name] = value; },
        prepend(node) { children.unshift(node); },
        append(...nodes) { children.push(...nodes); },
        replaceChildren(...nodes) { children.splice(0, children.length, ...nodes); },
        insertRow() { const row = makeNode('tr'); this.append(row); return row; },
        insertCell() { const cell = makeNode('td'); this.append(cell); return cell; },
    });
    env.context.document.createElement = makeNode;
    const getInput = env.context.document.querySelector;
    env.context.document.querySelector = s => s.startsWith('[class*="Chat_chatInputContainer"]') ? getInput() : null;
    env.context.window = { innerWidth: 1200 };
    const solo = makeNode('div', [{ textContent: 'A' }]);
    const soloPanel = makeNode('div', [solo]);
    env.team.addTeamToggle(soloPanel);
    assert.deepEqual(soloPanel.children, [solo]);

    const individualCards = makeNode('div', snapshot.players.map(player => ({ textContent: player.character.name })));
    individualCards.style.display = 'flex';
    const overview = makeNode('div', [individualCards]);
    env.team.addTeamToggle(overview);
    env.team.addTeamToggle(overview);
    const [toggle, individuals, teamCard] = overview.children;
    assert.equal(overview.children.length, 3);
    assert.equal(individuals, individualCards);
    toggle.click();
    assert.equal(individuals.style.display, 'none');
    assert.equal(teamCard.style.display, 'flex');
    const table = teamCard.querySelector('table');
    assert.equal(table.children[0].children[1].children[0].textContent, '87.50');
    assert.equal(table.children[0].children[2].textContent, '%');
    assert.equal(teamCard.children.at(-1).children[1].children[0].children[0].textContent, '2');
    assert.equal(table.children[3].children[0].children[0].textContent, '├');
    assert.ok(table.children.some(row => row.children[0].children.includes('总计经验:\u2009')
        && row.children[2].textContent === '/d'));
    assert.ok(table.children.at(-1).children[0].children.includes('死亡次数:\u2009'));
    table.click({type: 'click', ctrlKey: false});
    assert.equal(env.input.value, '');
    table.click({type: 'click', ctrlKey: true});
    assert.equal(env.input.value, '组队 2 87.50%');

    settings.config.battleDrop.ui.overviewInsertToChatAction = 'doubleClick';
    storage.lll_data = JSON.stringify(settings);
    table.click({type: 'click', ctrlKey: true});
    assert.equal(env.received.length, 1);
    table.dblclick({type: 'dblclick'});
    assert.equal(env.received.length, 2);

    settings.config.battleDrop.ui.overviewUseLegacyUi = true;
    settings.config.battleDrop.ui.overviewShowStdDev = false;
    storage.lll_data = JSON.stringify(settings);
    const legacyOverview = makeNode('div', [makeNode('div', snapshot.players.map(player => ({ textContent: player.character.name })))]);
    env.team.addTeamToggle(legacyOverview);
    legacyOverview.firstElementChild.click();
    const legacyTable = legacyOverview.querySelector('table');
    assert.ok(legacyTable.children[0].children[0].children.includes('总计价值:\u2009'));
    assert.ok(legacyTable.children[2].children[0].children.includes('全队运气:\u2009'));
    assert.ok(legacyTable.children[3].children[0].children[0].className === 'lll_separator');
    assert.ok(legacyTable.children.every(row => !row.children[0].children.includes('标准差:\u2009')));

    emitBattle({ type: 'actions_updated', endCharacterActions: [{ ...snapshot.action, isDone: true }] });
    table.dblclick({type: 'dblclick'});
    assert.equal(env.received.length, 2);
    assert.match(env.notices[0].textContent, /暂未取得/);
    toggle.click();
    assert.equal(individuals.style.display, 'flex');
    assert.equal(teamCard.style.display, 'none');
    assert.equal(toggle.attributes['aria-pressed'], 'false');
});

test('adds a persistent format field beside the original battle format only', () => {
    const storage = {};
    const env = setup({storage});
    env.context.document.createElement = tagName => ({
        tagName, dataset: {}, style: {}, children: [],
        append(...nodes) { this.children.push(...nodes); },
        addEventListener(type, callback) { this[type] = callback; },
    });
    const rows = [];
    const original = { value: 'original', style: { cssText: 'width:250px;height:100px;' }, closest: () => ({ after: row => rows.push(row) }) };
    const panel = {
        querySelector(s) { return s === 'textarea.lll_input' ? original : rows.at(-1); },
        querySelectorAll() { return []; },
    };
    env.team.addTeamFormat(panel);
    assert.equal(rows.length, 0);
    panel.querySelectorAll = () => [{ querySelector: () => ({}) }];
    env.team.addTeamFormat(panel);
    env.team.addTeamFormat(panel);
    assert.equal(rows.length, 1);
    const [caption, input] = rows[0].children;
    assert.equal(caption.textContent, '组队消息格式');
    assert.equal(input.style.cssText, original.style.cssText);
    assert.match(input.value, /全队运气: \{luck\}/);
    input.value = '全队 {eph}';
    input.input();
    assert.equal(storage['thulium.luck-chat-variables.team-format'], '全队 {eph}');
    assert.equal(original.value, 'original');
});
