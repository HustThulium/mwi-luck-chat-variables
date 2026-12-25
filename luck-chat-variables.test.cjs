const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'luck-chat-variables.user.js'), 'utf8');
const recentLootKey = 'thulium.luck-chat-variables.recent-loot';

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
        querySelectorAll: () => [],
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
        localStorage: {
            getItem: key => storage[key] ?? null,
            setItem: (key, value) => { storage[key] = value; },
            removeItem: key => { delete storage[key]; },
        },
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
        getHistory: () => history, recentBattle, fillTeamChat, teamValues, teamText, teamPriceReader,
        observeBattleData, addTeamToggle, addTeamFormat };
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
    const client = { actionDetailMap: { [fightHrid]: { maxPartySize: 5, combatZoneInfo: { fightInfo: { randomSpawnInfo: spawn } } } },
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

test('three-player revenue, expectations and daily values agree with individual calculations at T3', () => {
    const { team } = setup();
    const hide = '/items/dragon_hide';
    const book = '/items/book';
    const players = [
        fighter('A', 200, { combatDropRate: 0.25, combatRareFind: 0.5 }),
        fighter('B', 150, { combatDropQuantity: 0.2 }),
        fighter('C', 100, { combatDropRate: 0.5, combatRareFind: 1 }),
    ];
    for (const [i, player] of players.entries()) {
        player.totalLootMap[hide] = { itemHrid: hide, count: 4 + i };
        if (i === 1) player.totalLootMap[book] = { itemHrid: book, count: 1 };
    }
    const { snapshot, client } = battleFixture(players, 10);
    snapshot.duration = 7200;
    snapshot.action.difficultyTier = 3;
    Object.assign(client.actionDetailMap[fightHrid], { maxPartySize: 5, maxDifficulty: 5 });
    client.combatMonsterDetailMap.big = {
        dropTable: [
            { itemHrid: coin, minCount: 30, maxCount: 60, dropRate: 1 },
            { itemHrid: hide, minCount: 3, maxCount: 3, dropRate: 0.17, dropRatePerDifficultyTier: 0.01 },
        ],
        rareDropTable: [{ itemHrid: book, minCount: 3, maxCount: 3, dropRate: 0.05 }],
    };
    const price = team.teamPriceReader({ marketData: {
        serverValues: { [hide]: { 0: 100 }, [book]: { 0: 1000 } },
        market: { [hide]: { 0: { bid: 35, ask: 45 } } },
    } }, client);
    // T3 multiplier 1.6. Player B gets 1.2 times the quantity, and the
    // different common and rare bonuses apply only to A and C.
    const actual = [200 + 4 * 96, 150 + 5 * 96 + 960, 100 + 6 * 96];
    const expected = [150 + 4 * 96 + 1.2 * 960, 180 + 3.84 * 96 + 0.96 * 960, 150 + 4.8 * 96 + 1.6 * 960];
    const summary = team.summarizeTeam(snapshot, client, price);
    const sum = values => values.reduce((total, value) => total + value, 0);
    close(summary.income, sum(actual));
    close(summary.expected, sum(expected));
    close(summary.drops.get(hide).expected, 12.64);
    close(summary.drops.get(book).expected, 3.76);
    for (const [i, player] of players.entries()) {
        const individual = team.summarizeTeam({ ...snapshot, players: [player], partySize: 3 }, client, price);
        close(individual.income, actual[i]);
        close(individual.expected, expected[i]);
    }
    const values = team.teamValues(summary, snapshot);
    assert.equal(values['income.daily'], '34.2K');
    assert.equal(values['income.daily.mean'], '63.64K'); // 5303.04 × 12 = 63636.48
});

test('uses the map difficulty and party limits, including gated and guaranteed dungeon rewards', () => {
    const { team } = setup();
    const { snapshot, client } = battleFixture([fighter('A', 1), fighter('B', 1)]);
    const rune = '/items/rune';
    const zone = { isDungeon: true, dungeonInfo: { rewardDropTable: [
        { itemHrid: coin, minCount: 1, maxCount: 1, dropRate: 1 },
        { itemHrid: rune, minCount: 1, maxCount: 1, dropRate: -0.1, dropRatePerDifficultyTier: 0.1 },
    ] } };
    client.actionDetailMap[fightHrid] = { combatZoneInfo: zone, maxPartySize: 3, maxDifficulty: 2 };
    snapshot.action.difficultyTier = 1;
    const summarize = () => team.summarizeTeam(snapshot, client, () => 1);
    close(summarize().drops.get(rune).expected, 0);
    snapshot.action.difficultyTier = 8;
    const stats = summarize();
    close(stats.drops.get(coin).expected, 3);
    close(stats.drops.get(rune).expected, 3 * 0.1 * 1.4);
    close(stats.expected, 3.42);
});

test('prices the contents of nested boxes and deducts untaxed keys once, only on the guaranteed box', () => {
    const { team } = setup();
    const chest = '/items/chest', extra = '/items/extra', key = '/items/key', entry = '/items/entry', loot = '/items/loot';
    const marketData = { serverValues: { [key]: { 0: 50 }, [entry]: { 0: 100 }, [chest]: { 0: 99999 } },
        market: { [chest]: { 0: { ask: 500 } }, [loot]: { 0: { ask: 110, bid: 90 } } } };
    const client = {
        itemDetailMap: { [chest]: { openKeyItemHrid: key }, [extra]: { openKeyItemHrid: key } },
        actionDetailMap: { [fightHrid]: { combatZoneInfo: { isDungeon: true, dungeonInfo: {
            keyItemHrid: entry, rewardDropTable: [
                { itemHrid: extra, minCount: 1, dropRate: 0.1 }, { itemHrid: chest, minCount: 1, dropRate: 1 },
            ],
        } } } },
        openableLootDropMap: {
            [chest]: [{ itemHrid: loot, minCount: 2, maxCount: 4, dropRate: 1 }],
            [extra]: [{ itemHrid: chest, minCount: 1, maxCount: 1, dropRate: 0.5 }],
        },
    };
    const net = team.teamPriceReader({ marketData }, client);
    const gross = team.teamPriceReader({ marketData, config: { market: { computeNetProfit: false } } }, client);
    close(net(chest), 3 * 96 - 50 - 100);
    close(net(extra), (3 * 96 - 50 - 100) / 2 - 50);
    close(gross(chest), 150);
    close(gross(extra), 25);
    assert.equal(marketData.market[chest][0].ask, 500);
});

test('matches cached source quotes, special equipment, shop currencies and non-tradable settings', () => {
    const { team } = setup({ storage: { marketItemValues: JSON.stringify({ marketItemValues: { '/items/b': { 0: 999 } } }) } });
    const token = '/items/task_token', box = '/items/gift', cape = '/items/sinister_cape';
    const cowbell = '/items/cowbell', bag = '/items/bag_of_10_cowbells';
    const client = {
        itemDetailMap: { [box]: { name: 'Gift' }, '/items/c': { sellPrice: 25 } },
        shopItemDetailMap: { item: { itemHrid: '/items/b', costs: [{ itemHrid: '/items/mark', count: 2 }] } },
        taskShopItemDetailMap: { gift: { name: 'Gift', cost: { itemHrid: token, count: 4 } } },
        openableLootDropMap: {
            [box]: [{ itemHrid: coin, minCount: 120, maxCount: 120, dropRate: 1 }],
            [bag]: [{ itemHrid: cowbell, minCount: 10, maxCount: 10, dropRate: 1 }],
        },
    };
    const marketData = { serverValues: { '/items/mirror_of_protection': { 0: 500 }, [bag]: { 0: 1000 } },
        market: { '/items/b': { 0: { ask: 200, bid: -1 } } } };
    const price = team.teamPriceReader({ marketData }, client);
    assert.equal(price('/items/b'), 192);
    assert.equal(price('/items/c'), 72);
    assert.equal(price('/items/mark'), 96);
    assert.equal(price(token), 28);
    assert.equal(price(cape), 480);
    assert.equal(price(cowbell), 96);
    assert.equal(price(bag), 960);
    marketData.serverValues[cape] = { 0: 700 };
    marketData.serverValues[cowbell] = { 0: 150 };
    const disabled = team.teamPriceReader({ marketData, config: { market: { computeNonTradable: false } } }, client);
    assert.equal(disabled(cape), 0);
    assert.equal(disabled(cowbell), 0);
    assert.equal(disabled(bag), 0);
    assert.equal(disabled(coin), 1);
});

test('handles negative chest values and a large fixed reward alongside small random drops', () => {
    const { team } = setup();
    const { snapshot, client } = battleFixture([fighter('A', 0)]);
    const box = '/items/box';
    snapshot.players[0].totalLootMap[box] = { itemHrid: box, count: 1 };
    client.actionDetailMap[fightHrid] = { maxPartySize: 1, combatZoneInfo: { isDungeon: true,
        dungeonInfo: { rewardDropTable: [
            { itemHrid: box, minCount: 1, maxCount: 1, dropRate: 1 },
            { itemHrid: coin, minCount: 1, maxCount: 1, dropRate: 0.5 },
        ] } } };
    for (const fixed of [-2000000, 2000000]) {
        const stats = team.summarizeTeam(snapshot, client, hrid => hrid === box ? fixed : 1);
        close(stats.expected, fixed + 0.5);
        close(stats.luck, 0.25, 1e-5);
    }
    client.actionDetailMap[fightHrid].combatZoneInfo.dungeonInfo.rewardDropTable.pop();
    const fixed = team.summarizeTeam(snapshot, client, () => -50);
    assert.equal(fixed.income, -50);
    assert.equal(fixed.expected, -50);
    assert.equal(fixed.luck, 1);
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

function overviewFixture({ enabled = true, at = new Date(2026, 3, 4, 9, 5).getTime(), runHours = 1 } = {}) {
    const storage = { [recentLootKey]: enabled ? '1' : null, lll_data: JSON.stringify({
        marketData: { market: { [coin]: { 0: { bid: 1, ask: 1 } } } },
        config: { battleDrop: { ui: { overviewInsertToChatAction: 'ctrlClick', overviewMsgFmt: '个人 {income} {time}', overviewUseLegacyUi: false,
            overviewItemMinRarity: -1, overviewShowXpPerDay: true, overviewShowDeathCount: true } } },
    }), 'thulium.luck-chat-variables.team-format': '组队 {income} {luck}' };
    const env = setup({storage});
    const settings = JSON.parse(storage.lll_data);
    const { snapshot, client } = battleFixture([fighter('A', 1), fighter('B', 1)]);
    for (const player of snapshot.players) {
        player.totalSkillExperienceMap = { '/skills/melee': 100 };
        player.deathCount = 1;
    }
    env.context.Date = class extends Date { static now() { return at; } };
    const battleMessage = { type: 'new_battle', combatStartTime: new Date(at - runHours * 3600000).toISOString(),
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
            if (selector === '[data-thulium-period-toolbar]') return this.children.find(node => 'thuliumPeriodToolbar' in node.dataset);
            if (selector === 'table') return this.children.find(node => node.tagName === 'table')
                ?? this.children.map(node => node.querySelector?.(selector)).find(Boolean);
            return null;
        },
        querySelectorAll(selector) {
            return selector === '.lll_div_cardTitle' ? this.children : [];
        },
        addEventListener(type, listener) { this[type] = listener; },
        focus() {},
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
    return { env, makeNode, storage, settings, snapshot, emitBattle, battleMessage };
}

test('keeps the original solo panel and team switch without recording or opening IndexedDB by default', () => {
    const { env, makeNode, emitBattle, battleMessage } = overviewFixture({ enabled: false });
    let opens = 0;
    env.context.indexedDB = { open() { opens++; } };
    emitBattle(battleMessage);
    assert.equal(env.team.getHistory(), undefined);
    assert.equal(opens, 0);
    const solo = makeNode('div', [makeNode('div', [{ textContent: 'A' }])]);
    env.team.addTeamToggle(solo);
    assert.equal(solo.children.length, 1);
    const group = makeNode('div', [makeNode('div', [{ textContent: 'A' }, { textContent: 'B' }])]);
    env.team.addTeamToggle(group);
    const toolbar = group.firstElementChild;
    assert.equal(toolbar.children.length, 1);
    toolbar.firstElementChild.click();
    group.querySelector('table').click({ type: 'click', ctrlKey: true });
    assert.equal(env.input.value, '组队 2 87.50%');
});

test('a popup uses the prices from when the player cards opened, including recent views and chat', async () => {
    const { env, makeNode, storage, settings, emitBattle, battleMessage } = overviewFixture();
    const gem = '/items/gem';
    const players = battleMessage.players;
    players[0].totalLootMap[gem] = { itemHrid: gem, count: 1 };
    emitBattle({ ...battleMessage, players });
    const open = () => {
        const panel = makeNode('div', [makeNode('div', [{ textContent: 'A' }, { textContent: 'B' }])]);
        env.team.addTeamToggle(panel);
        return panel;
    };
    const share = panel => {
        env.input.setSelectionRange(0, env.input.value.length);
        panel.querySelector('table').click({ type: 'click', ctrlKey: true });
        return env.input.value;
    };
    settings.marketData.serverValues = { [gem]: { 0: 100 } };
    storage.lll_data = JSON.stringify(settings);
    const panel = open();
    settings.marketData.serverValues[gem][0] = 200;
    storage.lll_data = JSON.stringify(settings);
    const [toggle, period] = panel.firstElementChild.children;
    toggle.click();
    assert.match(share(panel), /^组队 98 /);
    period.firstElementChild.value = '2';
    period.firstElementChild.change();
    await env.team.getHistory().ready;
    assert.match(share(panel), /^组队 98 .*【统计时段/);
    toggle.click();
    await env.team.getHistory().ready;
    assert.match(share(panel), /^个人 97 /);
    const reopened = open();
    reopened.firstElementChild.firstElementChild.click();
    assert.match(share(reopened), /^组队 194 /);
});

test('restarting on the same map with the same team isolates loot even when the action ID is reused', async () => {
    const at = new Date(2026, 3, 4, 14, 0).getTime();
    for (const reuseId of [true, false]) {
        const { env, emitBattle, battleMessage, snapshot } = overviewFixture({ at, runHours: 4 });
        const oldHistory = env.team.getHistory();
        await oldHistory.ready;
        const action = snapshot.action;
        emitBattle({ type: 'actions_updated', endCharacterActions: [{ ...action, isDone: true }] });
        assert.equal(env.team.getBattle(), null);
        emitBattle({ type: 'actions_updated', endCharacterActions: [{ ...action, id: reuseId ? action.id : action.id + 1 }] });

        const start = at + 1000;
        const now = start + 10 * 60000;
        env.context.Date = class extends Date { static now() { return now; } };
        emitBattle({ ...battleMessage, combatStartTime: new Date(start).toISOString(),
            players: [fighter('A', 7), fighter('B', 2)] });
        const current = env.team.getHistory();
        await current.ready;
        assert.notEqual(current.run, oldHistory.run);
        assert.deepEqual([...current.checkpoints.values()].map(point => point.at), [now]);
        const recent = env.team.recentBattle(env.team.getBattle(), 1, current.checkpoints.values());
        assert.equal(recent.start, start);
        assert.equal(recent.duration, 600);
        assert.equal(recent.players[0].totalLootMap[coin].count, 7);
        assert.equal(recent.players[1].totalLootMap[coin].count, 2);
    }
});

test('switches views and periods, and shares the stats displayed for the current period', async () => {
    const { env, makeNode, storage, settings, snapshot, emitBattle } = overviewFixture();
    const solo = makeNode('div', [{ textContent: 'A' }]);
    const soloPanel = makeNode('div', [solo]);
    env.team.addTeamToggle(soloPanel);
    assert.equal(soloPanel.children[0].children[0].tagName, 'label');
    assert.equal(soloPanel.firstElementChild.children.at(-1).textContent, '需保持游戏页面开启才能记录掉落');
    assert.equal(soloPanel.children[1], solo);

    const individualCards = makeNode('div', snapshot.players.map(player => ({ textContent: player.character.name })));
    individualCards.style.display = 'flex';
    const overview = makeNode('div', [individualCards]);
    env.team.addTeamToggle(overview);
    env.team.addTeamToggle(overview);
    const [toolbar, individuals, results] = overview.children;
    const [toggle, periodLabel, custom] = toolbar.children;
    assert.equal(toolbar.children.at(-1).textContent, '需保持游戏页面开启才能记录掉落');
    const select = periodLabel.firstElementChild;
    assert.equal(overview.children.length, 3);
    assert.equal(individuals, individualCards);
    assert.equal(select.value, '0');
    assert.equal(select.children.length, 26);
    assert.equal(select.children.at(-2).value, '24');
    toggle.click();
    assert.equal(individuals.style.display, 'none');
    assert.equal(results.hidden, false);
    const teamCard = results.firstElementChild.firstElementChild.firstElementChild;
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
    legacyOverview.firstElementChild.firstElementChild.click();
    const legacyTable = legacyOverview.querySelector('table');
    assert.ok(legacyTable.children[0].children[0].children.includes('总计价值:\u2009'));
    assert.ok(legacyTable.children[2].children[0].children.includes('全队运气:\u2009'));
    assert.ok(legacyTable.children[3].children[0].children[0].className === 'lll_separator');
    assert.ok(legacyTable.children.every(row => !row.children[0].children.includes('标准差:\u2009')));

    toggle.click();
    select.value = 'custom';
    select.change();
    assert.equal(custom.hidden, false);
    const [customHours, apply] = custom.children;
    customHours.value = '25';
    apply.click();
    assert.match(env.notices[0].textContent, /1 到 24/);
    assert.equal(results.hidden, true);
    customHours.value = '1.5';
    apply.click();
    await env.team.getHistory().ready;
    assert.equal(results.hidden, false);
    assert.equal(results.firstElementChild.firstElementChild.textContent, '08:05 至今 · 1h 00m · 1.0 EPH');
    const periodTable = results.querySelector('table');
    env.input.value = '';
    env.input.setSelectionRange(0, 0);
    periodTable.dblclick({type: 'dblclick'});
    const suffix = ' 【统计时段：08:05 至今，共计1小时0分钟】';
    assert.equal(env.input.value, '个人 1 1h 00m' + suffix);
    toggle.click();
    await env.team.getHistory().ready;
    assert.notEqual(results.querySelector('table'), periodTable);
    env.input.value = '';
    env.input.setSelectionRange(0, 0);
    results.querySelector('table').dblclick({ type: 'dblclick' });
    assert.equal(env.input.value, '组队 2 87.50%' + suffix);
    select.value = '0';
    select.change();
    assert.equal(results.firstElementChild.children.length, 1);
    assert.ok(results.querySelector('table'));
    env.input.value = '';
    env.input.setSelectionRange(0, 0);
    results.querySelector('table').dblclick({ type: 'dblclick' });
    assert.equal(env.input.value, '组队 2 87.50%');
    const beforeActionChange = env.received.length;
    emitBattle({ type: 'actions_updated', endCharacterActions: [{ ...snapshot.action, isDone: true }] });
    table.dblclick({type: 'dblclick'});
    assert.equal(env.received.length, beforeActionChange);
    assert.match(env.notices.at(-1).textContent, /暂未取得/);
    toggle.click();
    assert.equal(individuals.style.display, 'flex');
    assert.equal(results.hidden, true);
    assert.equal(toggle.attributes['aria-pressed'], 'false');
});

test('shows and shares the actual partial interval across midnight, preserving surrounding chat text', async () => {
    const at = new Date(2026, 3, 4, 0, 5, 20).getTime();
    const { env, makeNode, emitBattle, battleMessage } = overviewFixture({ at, runHours: 4 });
    const history = env.team.getHistory();
    await history.ready;
    const baseline = [...history.checkpoints.values()][0];
    const start = at - 11 * 60000 - 19000;
    history.checkpoints.set(Math.floor(start / 60000), { ...baseline, at: start });
    const players = battleMessage.players.map((player, index) => ({ ...player, ...fighter(player.character.name, 3 - index) }));
    emitBattle({ ...battleMessage, battleId: 4, players });
    const panel = makeNode('div', [makeNode('div', [{ textContent: 'A' }, { textContent: 'B' }])]);
    env.team.addTeamToggle(panel);
    const [toggle, period] = panel.firstElementChild.children;
    const select = period.firstElementChild;
    select.value = '1';
    select.change();
    await history.ready;
    const status = panel.children.at(-1).firstElementChild.firstElementChild;
    assert.equal(status.textContent, '23:54 至今 · 0h 11m · 10.6 EPH');
    assert.equal(status.firstElementChild.textContent, '记录未覆盖整个所选时段');
    const suffix = ' 【统计时段：23:54 至今，共计0小时11分钟】';
    env.input.value = '前[旧]后';
    env.input.setSelectionRange(1, 4);
    panel.querySelector('table').click({ type: 'click', ctrlKey: true });
    assert.equal(env.input.value, '前个人 2 0h 11m' + suffix + '后');
    assert.equal(env.input.selectionStart, env.input.value.length - 1);
    toggle.click();
    await history.ready;
    env.input.setSelectionRange(0, env.input.value.length);
    panel.querySelector('table').click({ type: 'click', ctrlKey: true });
    assert.match(env.input.value, /^组队 3 /);
    assert.ok(env.input.value.endsWith(suffix));
    assert.equal(env.received.length, 2);
});

test('uses the first checkpoint inside the time window and excludes earlier loot and bosses', () => {
    const env = setup();
    const { snapshot, client } = battleFixture([fighter('A', 15), fighter('B', 0)], 10);
    const now = 10_000_000;
    Object.assign(snapshot, { at: now, start: now - 7200000 });
    snapshot.players[0].totalSkillExperienceMap = { attack: 120 };
    snapshot.players[0].deathCount = 4;
    const checkpoint = (age, waves, coins) => ({
        at: now - age, waves, players: { A: { loot: { [coin]: coins }, xp: { attack: 70 }, deaths: 1 },
            B: { loot: {}, xp: {}, deaths: 0 } },
    });
    const before = checkpoint(3610000, 6, 3);
    const baseline = checkpoint(3500000, 8, 10);
    assert.equal(env.team.recentBattle(snapshot, 1, [before]), null);
    assert.equal(env.team.recentBattle(snapshot, 2, []), snapshot);
    const sliced = env.team.recentBattle(snapshot, 1, [checkpoint(3000000, 9, 11), before, baseline]);
    assert.equal(sliced.start, baseline.at);
    assert.equal(snapshot.start, now - 7200000);
    assert.equal(sliced.duration, 3500);
    assert.equal(sliced.waveOffset, 8);
    assert.equal(sliced.waves, 2);
    assert.equal(sliced.players[0].totalLootMap[coin].count, 5);
    assert.equal(sliced.players[0].totalSkillExperienceMap.attack, 50);
    assert.equal(sliced.players[0].deathCount, 3);
    assert.equal(snapshot.players[0].totalLootMap[coin].count, 15);
    const fight = client.actionDetailMap[fightHrid].combatZoneInfo.fightInfo;
    fight.battlesPerBoss = 5;
    fight.bossSpawns = [{ combatMonsterHrid: 'boss' }];
    client.combatMonsterDetailMap.boss = { dropTable: [{ itemHrid: coin, minCount: 20, maxCount: 20, dropRate: 1 }] };
    const stats = env.team.summarizeTeam({ ...sliced, players: sliced.players.slice(0, 1), partySize: 2 }, client, () => 1);
    assert.equal(stats.income, 5);
    assert.equal(stats.expected, 10.5);
});

test('adds a separate team format and a persistent opt-in at the bottom of battle settings only', async () => {
    const storage = {};
    const env = setup({storage});
    env.context.document.createElement = tagName => ({
        tagName, dataset: {}, style: {}, children: [],
        append(...nodes) { this.children.push(...nodes); },
        prepend(node) { this.children.unshift(node); },
        setAttribute(name, value) { this[name] = value; },
        addEventListener(type, callback) { this[type] = callback; },
    });
    const rows = [];
    const bottom = [];
    const original = { value: 'original', style: { cssText: 'width:250px;height:100px;' }, closest: () => ({ after: row => rows.push(row) }) };
    const panel = {
        querySelector(s) { return s === 'textarea.lll_input' ? original : rows.at(-1); },
        querySelectorAll() { return []; },
        append(node) { bottom.push(node); },
    };
    env.team.addTeamFormat(panel);
    assert.equal(rows.length, 0);
    assert.equal(bottom.length, 0);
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
    assert.equal(bottom.length, 1);
    const [row, hint, reminder] = bottom[0].children;
    const [label, checkbox] = row.children;
    assert.equal(label.textContent, '开启最近掉落数据统计');
    assert.equal(checkbox.type, 'checkbox');
    assert.equal(checkbox.checked, false);
    assert.match(hint.textContent, /持续记录.*掉落运气.*额外存储空间.*保持关闭/s);
    assert.equal(reminder.textContent, '需保持游戏页面开启才能记录掉落');
    const { snapshot } = battleFixture([fighter('A', 1)]);
    const emit = data => env.team.receiveBattleData({ data: JSON.stringify(data) });
    const nextBattle = () => emit({ type: 'new_battle', combatStartTime: new Date(Date.now() - 5000).toISOString(),
        battleId: 2, players: snapshot.players });
    emit({ type: 'init_character_data', characterActions: [snapshot.action] });
    nextBattle();
    assert.equal(env.team.getHistory(), undefined);
    checkbox.checked = true;
    checkbox.change();
    assert.equal(storage[recentLootKey], '1');
    nextBattle();
    await env.team.getHistory().ready;
    assert.equal(env.team.getHistory().checkpoints.size, 1);
    rows.length = bottom.length = 0;
    env.team.addTeamFormat(panel);
    const reopened = bottom[0].children[0].children[1];
    assert.equal(reopened.checked, true);
    reopened.checked = false;
    reopened.change();
    assert.equal(storage[recentLootKey], undefined);
    nextBattle();
    assert.equal(env.team.getHistory(), undefined);
});
