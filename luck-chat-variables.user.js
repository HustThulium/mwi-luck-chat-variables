// ==UserScript==
// @name         银河奶牛放置 - 康康运气消息扩展
// @namespace    Thulium/mwi-luck-chat-variables
// @author       Thulium
// @version      0.2.0
// @license      MIT
// @icon         data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2064%2064%22%3E%3Crect%20width%3D%2264%22%20height%3D%2264%22%20rx%3D%2216%22%20fill%3D%22%23424d8e%22%2F%3E%3Cg%20fill%3D%22none%22%20stroke%3D%22white%22%20stroke-width%3D%224%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2232%22%20r%3D%2219%22%2F%3E%3Cpath%20d%3D%22M32%2020v12l10%206%22%2F%3E%3C%2Fg%3E%3C%2Fsvg%3E
// @description  为康康运气补充全队掉落和运气概览、组队消息格式，以及 EPH 和战斗时长变量。需先安装康康运气－修复版。
// @homepageURL  https://github.com/HustThulium/mwi-luck-chat-variables
// @supportURL   https://github.com/HustThulium/mwi-luck-chat-variables/issues
// @updateURL    https://github.com/HustThulium/mwi-luck-chat-variables/releases/latest/download/luck-chat-variables.user.js
// @downloadURL  https://github.com/HustThulium/mwi-luck-chat-variables/releases/latest/download/luck-chat-variables.user.js
// @match        https://www.milkywayidle.com/*
// @match        https://test.milkywayidle.com/*
// @match        https://www.milkywayidlecn.com/*
// @match        https://test.milkywayidlecn.com/*
// @require      https://cdn.jsdelivr.net/npm/lz-string@1.5.0/libs/lz-string.min.js
// @grant        none
// @noframes
// @run-at       document-start
// ==/UserScript==

(() => {
    'use strict';

    const CHAT_SELECTOR = '[class*="Chat_chatInputContainer"] form input';
    const TOKEN_PATTERN = /\{(eph|EPH|duration|time)\}/g;
    const OVERVIEW_SELECTOR = '#lll_battle_overviewPanel';
    const SETTINGS_SELECTOR = '.lll_div_settingPanelContent';
    const TEAM_FORMAT_KEY = 'thulium.luck-chat-variables.team-format';
    const TEAM_TOKENS = /\{([a-zA-Z.]+)\}/g;
    const SERVER_HOST = /^api(?:-test)?\.milkywayidle(?:cn)?\.com$/;
    const BATTLE_MESSAGE = /"type"\s*:\s*"(?:init_client_data|init_character_data|actions_updated|action_completed|new_battle)"/;
    const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!nativeValueSetter) return;

    let pendingInsert = null;
    let notice = null;
    let noticeTimer = null;
    let clientData;
    let actions = [];
    let battle;

    function readStorage(key) {
        try { return localStorage.getItem(key); } catch { return null; }
    }

    function readJson(key, compressed = false) {
        const raw = readStorage(key);
        if (!raw) return null;
        if (!compressed || raw.trimStart().startsWith('{')) {
            try { return JSON.parse(raw); } catch { /* A compressed value can also start with a brace. */ }
        }
        if (compressed && typeof LZString !== 'undefined') {
            try { return JSON.parse(LZString.decompressFromUTF16(raw)); } catch { /* No cached data. */ }
        }
        return null;
    }

    function updateActions(updates) {
        const previous = actions[0];
        const queue = new Map(actions.map(action => [action.id, action]));
        for (const action of updates) {
            if (action.isDone) queue.delete(action.id);
            else queue.set(action.id, action);
        }
        actions = [...queue.values()].sort((a, b) => Number(Boolean(b.partyID)) - Number(Boolean(a.partyID))
            || (a.ordinal ?? 0) - (b.ordinal ?? 0));
        if (previous?.id !== actions[0]?.id || previous?.actionHrid !== actions[0]?.actionHrid
            || previous?.difficultyTier !== actions[0]?.difficultyTier) battle = null;
    }

    function receiveBattleData(event) {
        const data = event.data;
        if (typeof data !== 'string' || !BATTLE_MESSAGE.test(data)) return;
        let message;
        try { message = JSON.parse(data); } catch { return; }
        switch (message.type) {
        case 'init_client_data':
            if (message.actionDetailMap) clientData = message;
            break;
        case 'init_character_data':
            actions = Array.isArray(message.characterActions) ? message.characterActions : [];
            battle = null;
            break;
        case 'actions_updated':
            if (Array.isArray(message.endCharacterActions)) updateActions(message.endCharacterActions);
            break;
        case 'action_completed':
            if (message.endCharacterAction) updateActions([message.endCharacterAction]);
            break;
        case 'new_battle': {
            const start = Date.parse(message.combatStartTime);
            const duration = (Date.now() - start) / 1000;
            const waves = (message.battleId || 1) - 1;
            const action = actions[0];
            if (!action?.actionHrid?.startsWith('/actions/combat/') || !Number.isFinite(duration)
                || duration <= 0 || !Number.isSafeInteger(waves) || waves < 0 || !Array.isArray(message.players)) {
                battle = null;
                break;
            }
            const roster = JSON.stringify(message.players.map(player => player?.character?.name ?? '').sort());
            const runKey = `${action.id}:${action.actionHrid}:${start}:${roster}`;
            battle = { action, players: message.players, duration, waves, runKey };
            break;
        }
        }
    }

    function observeBattleData() {
        if (typeof window === 'undefined' || typeof window.WebSocket !== 'function') return;
        // Leave the native socket and its prototype intact. Add a read-only listener
        // to new game sockets, alongside the original game's and add-ons' handlers.
        window.WebSocket = new Proxy(window.WebSocket, {
            construct(target, args, newTarget) {
                const socket = Reflect.construct(target, args, newTarget);
                try {
                    const url = new URL(socket.url);
                    if (SERVER_HOST.test(url.hostname) && url.pathname === '/ws') {
                        socket.addEventListener('message', receiveBattleData);
                    }
                } catch { /* Leave sockets owned by other extensions alone. */ }
                return socket;
            },
        });
    }

    function teamPriceReader(storage, client) {
        const market = storage?.marketData;
        const official = readJson('marketItemValues', true)?.marketItemValues;
        if (!Object.keys(market?.market ?? {}).length && !Object.keys(market?.serverValues ?? {}).length
            && !Object.keys(official ?? {}).length) return null;
        const config = storage?.config?.market;
        const prices = new Map();
        function marketQuote(hrid) {
            const bidAsk = market?.market?.[hrid]?.[0];
            const sides = [bidAsk?.ask, bidAsk?.bid].filter(value => Number.isFinite(value) && value > 0);
            return sides.length ? sides.reduce((a, b) => a + b) / sides.length : 0;
        }
        function officialQuote(hrid) {
            return market?.serverValues?.[hrid]?.[0] ?? official?.[hrid]?.[0];
        }
        function price(hrid) {
            if (hrid === '/items/coin') return 1;
            if (prices.has(hrid)) return prices.get(hrid);
            const cached = marketQuote(hrid);
            let value = officialQuote(hrid);
            if (hrid === '/items/cowbell') {
                const bag = '/items/bag_of_10_cowbells';
                const bagQuote = officialQuote(bag);
                value = config?.computeNonTradable === false ? 0 : (bagQuote > 0 ? bagQuote : marketQuote(bag)) / 10;
            } else if (client.openableLootDropMap?.[hrid] && hrid !== '/items/bag_of_10_cowbells' && cached > 0) {
                value = cached;
            } else if (!Number.isFinite(value) || value <= 0) {
                value = cached || 3 * (market?.vendor?.[hrid] ?? client.itemDetailMap?.[hrid]?.sellPrice ?? 0);
            }
            const tax = hrid === '/items/bag_of_10_cowbells' ? config?.cowbellTaxRate ?? 0.18 : config?.taxRate ?? 0.04;
            value = Math.floor(value * (config?.computeNetProfit === false ? 1 : 1 - tax));
            prices.set(hrid, value);
            return value;
        }
        return price;
    }

    // Uniform quantity followed by probabilistic rounding to an integer. Interior
    // integers have identical mass; only the two edges need individual weights.
    function quantityRanges(min, max, rate) {
        const ranges = [];
        const add = (first, last, mass) => {
            if (mass > 0 && first <= last) ranges.push({ first, last, mass });
        };
        if (max - min < 1e-8) {
            const base = Math.floor(min);
            add(base, base, rate * (1 - (min - base)));
            add(base + 1, base + 1, rate * (min - base));
            return ranges;
        }
        const first = Math.ceil(min);
        const last = Math.floor(max);
        const interior = Math.max(0, last - first - 1);
        const density = rate / (max - min);
        if (interior) add(first + 1, last - 1, density * interior);
        const integral = x => {
            if (x <= -1) return 0;
            if (x < 0) return (x + 1) ** 2 / 2;
            if (x < 1) return 1 - (1 - x) ** 2 / 2;
            return 1;
        };
        for (const n of new Set([Math.floor(min), first, last, Math.ceil(max)])) {
            add(n, n, density * (integral(max - n) - integral(min - n)));
        }
        return ranges;
    }

    function teamBattleModel(snapshot, client, price) {
        const zone = client.actionDetailMap?.[snapshot.action.actionHrid]?.combatZoneInfo;
        const difficulty = snapshot.action.difficultyTier ?? 0;
        if (!zone || snapshot.players.some(player => !player?.combatDetails?.combatStats
            || !player.totalLootMap || typeof player.totalLootMap !== 'object')) return null;

        const itemDrops = (table, isRare = false) => table.flatMap(item => {
            const unitPrice = price(item.itemHrid);
            return snapshot.players.map(player => {
                const stats = player.combatDetails.combatStats;
                const countMultiplier = (1 + (stats.combatDropQuantity || 0)) / snapshot.players.length
                    * (zone.isDungeon ? 5 : 1);
                const rateMultiplier = 1 + ((isRare ? stats.combatRareFind : stats.combatDropRate) || 0);
                const rate = Math.min(1, Math.max(0, (item.dropRate + difficulty * (item.dropRatePerDifficultyTier || 0))
                    * (1 + difficulty * 0.1) * rateMultiplier));
                const ranges = quantityRanges(item.minCount * countMultiplier, item.maxCount * countMultiplier, rate);
                const meanCount = ranges.reduce((sum, range) => sum + range.mass * (range.first + range.last) / 2, 0);
                return { hrid: item.itemHrid, unitPrice, ranges, meanCount };
            });
        });

        const monsters = new Map();
        function addMonster(hrid) {
            if (!monsters.has(hrid)) {
                const detail = client.combatMonsterDetailMap?.[hrid];
                if (!detail) return false;
                monsters.set(hrid, [...itemDrops(detail.dropTable ?? []), ...itemDrops(detail.rareDropTable ?? [], true)]);
            }
            return true;
        }
        if (zone.isDungeon) {
            if (!zone.dungeonInfo?.rewardDropTable) return null;
            monsters.set('dungeon', itemDrops(zone.dungeonInfo.rewardDropTable));
            return { monsters, bosses: ['dungeon'], bossCount: snapshot.waves, normalCount: 0, states: [] };
        }

        const fight = zone.fightInfo;
        const spawn = fight?.randomSpawnInfo;
        if (!spawn?.spawns?.length) return null;
        const totalRate = spawn.spawns.reduce((sum, monster) => sum + monster.rate, 0);
        if (!(totalRate > 0)) return null;
        const bosses = (fight.bossSpawns ?? []).map(monster => monster.combatMonsterHrid);
        for (const hrid of [...bosses, ...spawn.spawns.map(monster => monster.combatMonsterHrid)]) {
            if (!addMonster(hrid)) return null;
        }
        const bossCount = fight.battlesPerBoss > 0 ? Math.floor(snapshot.waves / fight.battlesPerBoss) : 0;

        // Each wave picks one shared monster roster for everyone. Build transitions
        // once, with children before parents, and reuse them for means and the CDF.
        const states = [];
        const byLimits = new Map();
        function addState(slots, strength) {
            const key = `${slots}:${strength}`;
            if (byLimits.has(key)) return byLimits.get(key);
            const edges = [];
            let stop = 0;
            for (const monster of spawn.spawns) {
                const probability = monster.rate / totalRate;
                if (slots <= 0 || monster.strength > strength) stop += probability;
                else edges.push({ hrid: monster.combatMonsterHrid, probability, child: addState(slots - 1, strength - monster.strength) });
            }
            const index = states.push({ edges, stop }) - 1;
            byLimits.set(key, index);
            return index;
        }
        if (!Number.isSafeInteger(spawn.maxSpawnCount) || spawn.maxSpawnCount < 1 || spawn.maxSpawnCount > 30
            || !Number.isFinite(spawn.maxTotalStrength) || spawn.maxTotalStrength < 1) return null;
        addState(spawn.maxSpawnCount, spawn.maxTotalStrength);
        return { monsters, bosses, bossCount, normalCount: snapshot.waves - bossCount, states };
    }

    function modelMoments(model, drops) {
        const monsters = new Map();
        for (const [hrid, rolls] of model.monsters) {
            let mean = 0;
            let variance = 0;
            let max = 0;
            for (const roll of rolls) {
                const p = roll.unitPrice;
                if (!p) continue;
                const e2 = roll.ranges.reduce((sum, {first, last, mass}) => {
                    const mid = (first + last) / 2;
                    const size = last - first + 1;
                    return sum + mass * (mid ** 2 + (size ** 2 - 1) / 12);
                }, 0);
                mean += roll.meanCount * p;
                variance += Math.max(0, e2 - roll.meanCount ** 2) * p ** 2;
                max += Math.max(0, ...roll.ranges.map(range => range.last)) * p;
            }
            monsters.set(hrid, { mean, variance, max });
        }
        const wave = [];
        for (const state of model.states) {
            let mean = 0;
            let second = 0;
            let max = 0;
            for (const edge of state.edges) {
                const monster = monsters.get(edge.hrid);
                const child = wave[edge.child];
                const combined = child.mean + monster.mean;
                mean += edge.probability * combined;
                second += edge.probability * (child.variance + monster.variance + combined ** 2);
                max = Math.max(max, child.max + monster.max);
            }
            wave.push({ mean, variance: Math.max(0, second - mean ** 2), max });
        }
        const normal = wave.at(-1) ?? { mean: 0, variance: 0, max: 0 };
        const wavesByMonster = new Map();
        const visits = Array(wave.length).fill(0);
        if (wave.length) visits[wave.length - 1] = model.normalCount;
        for (let i = wave.length - 1; i >= 0; i--) {
            for (const edge of model.states[i].edges) {
                const visitsFromEdge = visits[i] * edge.probability;
                visits[edge.child] += visitsFromEdge;
                wavesByMonster.set(edge.hrid, (wavesByMonster.get(edge.hrid) ?? 0) + visitsFromEdge);
            }
        }
        const totals = { mean: normal.mean * model.normalCount, variance: normal.variance * model.normalCount,
            max: normal.max * model.normalCount };
        for (const hrid of model.bosses) {
            const boss = monsters.get(hrid);
            totals.mean += boss.mean * model.bossCount;
            totals.variance += boss.variance * model.bossCount;
            totals.max += boss.max * model.bossCount;
            wavesByMonster.set(hrid, (wavesByMonster.get(hrid) ?? 0) + model.bossCount);
        }
        for (const [hrid, count] of wavesByMonster) {
            for (const roll of model.monsters.get(hrid)) {
                const entry = drops.get(roll.hrid) ?? { count: 0, expected: 0, price: roll.unitPrice };
                entry.expected += roll.meanCount * count;
                drops.set(roll.hrid, entry);
            }
        }
        return totals;
    }

    function complexProduct(a, b) {
        return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
    }

    function complexPower([real, imag], waves) {
        const phase = Math.atan2(imag, real) * waves;
        const magnitude = Math.min(1, Math.hypot(real, imag)) ** waves;
        return [magnitude * Math.cos(phase), magnitude * Math.sin(phase)];
    }

    function rollCharacteristic(roll, frequency) {
        const angle = (roll.unitPrice * frequency) % (2 * Math.PI);
        let real = 1;
        let imag = 0;
        for (const { first, last, mass } of roll.ranges) {
            if (last === 0) continue;
            const size = last - first + 1;
            const half = angle / 2;
            // Geometric sum of equally likely integer quantities in the range.
            const denom = Math.sin(half);
            if (Math.abs(denom) < 1e-12) continue;
            const weight = mass * Math.sin(size * half) / (size * denom);
            const center = (first + last) * half;
            real += weight * Math.cos(center) - mass;
            imag += weight * Math.sin(center);
        }
        return [real, imag];
    }

    function fftRealPart(real, imag) {
        const n = real.length;
        for (let i = 1, j = 0; i < n; i++) {
            let bit = n >> 1;
            for (; j & bit; bit >>= 1) j ^= bit;
            j ^= bit;
            if (i < j) {
                [real[i], real[j]] = [real[j], real[i]];
                [imag[i], imag[j]] = [imag[j], imag[i]];
            }
        }
        for (let size = 2; size <= n; size *= 2) {
            const half = size / 2;
            for (let offset = 0; offset < half; offset++) {
                const angle = -2 * Math.PI * offset / size;
                const cos = Math.cos(angle);
                const sin = Math.sin(angle);
                for (let left = offset; left < n; left += size) {
                    const right = left + half;
                    const re = real[right] * cos - imag[right] * sin;
                    const im = real[right] * sin + imag[right] * cos;
                    real[right] = real[left] - re;
                    imag[right] = imag[left] - im;
                    real[left] += re;
                    imag[left] += im;
                }
            }
        }
    }

    function teamPercentile(model, moments, income) {
        if (income > moments.max + 1e-7) return 1;
        if (moments.variance === 0) {
            const difference = income - moments.mean;
            return Math.abs(difference) < 1e-7 ? 0.5 : Number(difference > 0);
        }

        const n = 4096;
        // Use unit bins for small integer-valued supports. Otherwise balance
        // resolution against the upper tail, and leave space before the first bin.
        const upper = Math.max(income, Math.min(moments.max, moments.mean + 32 * Math.sqrt(moments.variance)));
        const priceStep = Math.max(1, upper / (n * 0.8));
        const pad = 8;
        const real = new Float64Array(n);
        const imag = new Float64Array(n);
        const wave = [];
        const monsterValues = new Map();
        real[0] = 1;
        for (let i = 1; i <= n / 2; i++) {
            const frequency = 2 * Math.PI * i / (n * priceStep);
            for (const [hrid, rolls] of model.monsters) {
                let value = [1, 0];
                for (const roll of rolls) {
                    if (roll.unitPrice && roll.ranges.length) value = complexProduct(value, rollCharacteristic(roll, frequency));
                }
                monsterValues.set(hrid, value);
            }
            let total = [1, 0];
            if (model.normalCount) {
                for (let j = 0; j < model.states.length; j++) {
                    const state = model.states[j];
                    let re = state.stop;
                    let im = 0;
                    for (const edge of state.edges) {
                        const [r, u] = complexProduct(monsterValues.get(edge.hrid), wave[edge.child]);
                        re += r * edge.probability;
                        im += u * edge.probability;
                    }
                    wave[j] = [re, im];
                }
                total = complexPower(wave.at(-1), model.normalCount);
            }
            if (model.bossCount) {
                let boss = [1, 0];
                for (const hrid of model.bosses) boss = complexProduct(boss, monsterValues.get(hrid));
                total = complexProduct(total, complexPower(boss, model.bossCount));
            }
            const offset = 2 * Math.PI * i * pad / n;
            const [re, im] = complexProduct(total, [Math.cos(offset), Math.sin(offset)]);
            // A smooth window limits ringing for off-grid prices. Integer grid
            // values use the unfiltered transform to preserve discrete ties.
            const weight = priceStep === 1 ? 1 : Math.exp(-0.5 * (2 * Math.PI * i / n) ** 2);
            real[i] = real[n - i] = weight * re;
            if (i < n / 2) { imag[i] = weight * im; imag[n - i] = -weight * im; }
        }
        fftRealPart(real, imag);
        const position = income / priceStep + pad;
        let mass = 0;
        let below = 0;
        for (let i = 0; i < n; i++) {
            const probability = Math.max(0, real[i]);
            mass += probability;
            below += probability * Math.min(1, Math.max(0, position - i + 0.5));
        }
        return mass > 0 ? below / mass : null;
    }

    function teamFoodCost(snapshot, price) {
        const edible = readJson('Edible_Tools')?.Combat_Data?.Combat_Player_Data;
        let rate = 0;
        let estimated = false;
        for (const player of snapshot.players) {
            const food = edible?.[player.character?.name]?.Food_Data?.Statistics;
            if (food?.Time > 0 && food.Food) {
                for (const [hrid, count] of Object.entries(food.Food)) {
                    if (Number.isFinite(count) && count > 0) rate += count * (price(hrid) || 500) / food.Time;
                }
                continue;
            }
            estimated = true;
            for (const food of player.combatConsumables ?? []) {
                const hrid = food?.itemHrid;
                if (typeof hrid !== 'string') continue;
                const stats = player.combatDetails.combatStats;
                if (hrid.endsWith('_coffee')) rate += (price(hrid) || 500) * (1 + (stats.drinkConcentration || 0)) / 300;
                else if (/(?:donut|cake)$/.test(hrid)) rate += (price(hrid) || 500) / 60;
            }
        }
        return { total: rate * snapshot.duration, estimated };
    }

    function summarizeTeam(snapshot, client, price) {
        const model = teamBattleModel(snapshot, client, price);
        if (!model) return null;
        const drops = new Map();
        let income = 0;
        for (const player of snapshot.players) {
            for (const item of Object.values(player.totalLootMap)) {
                if (!item?.itemHrid || !Number.isFinite(item.count) || item.count <= 0) continue;
                const entry = drops.get(item.itemHrid) ?? { count: 0, expected: 0, price: price(item.itemHrid) };
                entry.count += item.count;
                income += entry.price * item.count;
                drops.set(item.itemHrid, entry);
            }
        }
        const moments = modelMoments(model, drops);
        const luck = snapshot.waves > 0 ? teamPercentile(model, moments, income) : null;
        const cost = teamFoodCost(snapshot, price);
        return { income, expected: moments.mean, stddev: Math.sqrt(moments.variance), luck, drops, cost };
    }

    const teamText = {
        zh: {
            show: '切换到全队', hide: '返回队员概览', title: '全队', format: '组队消息格式',
            summary: '全队总计价值: {income}   全队每天收入: {income.daily}/d   全队期望日入: {income.daily.mean}/d   全队运气: {luck}',
            income: '总计价值', mean: '期望', incomeMean: '期望产值', stddev: '标准差', daily: '每天收入', dailyMean: '期望日入',
            profit: '每天利润', profitMean: '期望日利', luck: '全队运气', luckHint: '全队总掉落价值的估算分位',
            xp: '经验', xpTotal: '总计经验', deaths: '死亡次数',
            skills: { attack: '攻击', defense: '防御', intelligence: '智力', melee: '近战', stamina: '耐力', magic: '魔法', ranged: '远程' },
            more: '显示全部掉落',
            retry: '暂未取得完整的组队战斗或市场数据。请等下一场战斗并重新打开概览。',
            empty: '这轮战斗还没有掉落。', click: 'Ctrl + 单击统计表可填入聊天框', double: '双击统计表可填入聊天框',
            missing: '部分组队变量暂无数据，对应的占位符已保留。',
        },
        en: {
            show: 'Show team overview', hide: 'Show individual overview', title: 'Team', format: 'Team message format',
            summary: 'Team income: {income}   Team daily income: {income.daily}/d   Expected team daily income: {income.daily.mean}/d   Team luck: {luck}',
            income: 'Income', mean: 'mean', incomeMean: 'E[income]', stddev: 'std. dev.', daily: 'Daily Income', dailyMean: 'E[daily income]',
            profit: 'Daily Profit', profitMean: 'E[daily profit]', luck: 'Team Luck', luckHint: 'Estimated percentile of total team loot value',
            xp: ' EXP', xpTotal: 'Total EXP', deaths: 'Death Count',
            more: 'Show all drops',
            retry: 'Team battle or market data is unavailable. Wait for the next battle and reopen the overview.',
            empty: 'No loot in this run yet.', click: 'Ctrl-click the table to fill the chat box', double: 'Double-click the table to fill the chat box',
            missing: 'Some team variables have no data. Their placeholders were kept.',
        },
    };

    function teamLocale(storage) {
        const language = storage?.config?.general?.language;
        return language === 'en' || ((language !== 'zh') && /^en/i.test(readStorage('i18nextLng') ?? ''))
            ? teamText.en : teamText.zh;
    }

    function teamNumber(number) {
        if (!Number.isFinite(number)) return '—';
        const abs = Math.abs(number);
        if (abs < 1e4) return number.toFixed(0);
        const magnitude = Math.min(4, Math.floor(Math.log10(abs) / 3));
        return Number((number / 1000 ** magnitude).toPrecision(4)) + ' KMBT'[magnitude];
    }

    function teamValues(summary, snapshot) {
        const dailyScale = 86400 / snapshot.duration;
        const hours = Math.floor(snapshot.duration / 3600);
        const minutes = String(Math.floor(snapshot.duration / 60) % 60).padStart(2, '0');
        const duration = `${hours}h ${minutes}m`;
        const eph = (3600 * snapshot.waves / snapshot.duration).toFixed(1);
        const profit = summary.income - summary.cost.total;
        const profitMean = summary.expected - summary.cost.total;
        return {
            income: teamNumber(summary.income), 'income.mean': teamNumber(summary.expected), 'income.stddev': teamNumber(summary.stddev),
            'income.daily': teamNumber(summary.income * dailyScale), 'income.daily.mean': teamNumber(summary.expected * dailyScale),
            'income.daily.stddev': teamNumber(summary.stddev * dailyScale), profit: teamNumber(profit),
            'profit.mean': teamNumber(profitMean), 'profit.daily': teamNumber(profit * dailyScale),
            'profit.daily.mean': teamNumber(profitMean * dailyScale),
            luck: Number.isFinite(summary.luck) ? `${(summary.luck * 100).toFixed(2)}%` : null,
            eph, EPH: eph, duration, time: duration,
        };
    }

    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function fillTeamChat(values, locale) {
        const input = document.querySelector(CHAT_SELECTOR);
        if (!(input instanceof HTMLInputElement) || input.selectionStart === null || input.selectionEnd === null) return;
        let missing = false;
        const format = readStorage(TEAM_FORMAT_KEY) ?? locale.summary;
        const message = format.replace(TEAM_TOKENS, (token, key) => {
            if (!Object.hasOwn(values, key)) return token;
            if (values[key] !== null) return values[key];
            missing = true;
            return token;
        }).replace(/[\r\n]+/g, ' ');
        if (missing) showNotice(locale.missing);
        const caret = input.selectionStart + message.length;
        nativeValueSetter.call(input, input.value.slice(0, input.selectionStart) + message + input.value.slice(input.selectionEnd));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        input.setSelectionRange(caret, caret);
    }

    function teamItemIcon(hrid, sprite) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', '20');
        svg.setAttribute('height', '20');
        svg.setAttribute('aria-hidden', 'true');
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', `${sprite}#${hrid.split('/').pop()}`);
        svg.append(use);
        return svg;
    }

    function overviewColor(rank) {
        const p = Math.min(1, Math.max(0, Number.isFinite(rank) ? rank : 0.5));
        const hue = p * 0.34 * 6;
        const value = 1 - p * 0.25;
        const chroma = value * (0.9 - p * 0.25);
        const middle = chroma * (1 - Math.abs(hue % 2 - 1));
        const channels = hue < 1 ? [chroma, middle, 0] : hue < 2 ? [middle, chroma, 0] : [0, chroma, middle];
        return `rgb(${channels.map(channel => Math.round(255 * (channel + value - chroma))).join(', ')})`;
    }

    function teamActivity(snapshot, config, locale) {
        const experience = new Map();
        let deaths = 0;
        for (const player of snapshot.players) {
            for (const [skill, xp] of Object.entries(player.totalSkillExperienceMap ?? {})) {
                if (Number.isFinite(xp)) experience.set(skill, (experience.get(skill) ?? 0) + xp);
            }
            deaths += player.deathCount || 0;
        }
        let strongest = '';
        let max = 0;
        let total = 0;
        for (const [skill, xp] of experience) {
            total += xp;
            if (xp <= max) continue;
            max = xp;
            strongest = skill.split('/').pop();
        }
        const skillName = locale.skills?.[strongest] ?? (strongest.charAt(0).toUpperCase() + strongest.slice(1));
        const period = config?.overviewShowXpPerDay ? 86400 : 3600;
        const unit = period === 86400 ? '/d' : '/h';
        const xp = [];
        if (strongest) xp.push([skillName + locale.xp, teamNumber(max * period / snapshot.duration) + unit]);
        xp.push([locale.xpTotal, teamNumber(total * period / snapshot.duration) + unit]);
        return { xp, deathsPerHour: deaths * 3600 / snapshot.duration };
    }

    function teamOverviewTable(summary, values, snapshot, locale, config) {
        const legacy = config?.overviewUseLegacyUi ?? locale === teamText.zh;
        const showStdDev = config?.overviewShowStdDev ?? true;
        const luck = overviewColor(summary.luck);
        const average = overviewColor(summary.stddev > 0 ? 0.5 + (summary.income - summary.expected) / summary.stddev / 2 : 0.5);
        const table = element('table');
        table.dataset.thuliumTeamSummary = '';
        table.style.cssText = `font-weight:bold;line-height:${legacy ? 1.2 : 1.1};width:100%;`;

        function addRow(label, value, color, branch = '') {
            const row = table.insertRow();
            row.style.color = color;
            if (!legacy && branch) row.style.fontWeight = 'normal';
            const labelCell = row.insertCell();
            labelCell.style.textAlign = 'left';
            if (branch) {
                const connector = element('span', 'lll_text_noSelect', branch);
                connector.style.cssText = 'color:var(--border);font-family:sans-serif;';
                labelCell.append(connector);
            }
            labelCell.append(`${label}:\u2009`);
            const numberCell = row.insertCell();
            numberCell.style.textAlign = 'left';
            const [number, unit = ''] = value.match(/^(.*\d)([^\d]*)$/)?.slice(1) ?? [value];
            const numberText = element('span', null, number);
            numberText.style.margin = '0 -2px 0 0';
            numberCell.append(numberText);
            row.insertCell().textContent = unit;
            return row;
        }

        function gap(separator = false) {
            const cell = table.insertRow().insertCell();
            cell.colSpan = 3;
            const line = element('div', separator ? 'lll_separator' : null);
            line.style.cssText = separator ? 'margin:6px -3px;' : 'margin-top:3px;';
            cell.append(line);
        }

        const income = [locale.income, values.income, luck];
        const daily = [locale.daily, `${values['income.daily']}/d`, luck];
        const luckRow = [locale.luck, values.luck ?? '—', luck];
        const costMarker = summary.cost.estimated ? '≈ ' : '';
        const profitMean = `${costMarker}${values['profit.daily.mean']}/d`;
        const mean = (label, key, unit = '') => {
            addRow(legacy ? label : locale.mean, `${values[`${key}.mean`]}${unit}`, average, legacy ? '' : showStdDev ? '├' : '└');
            if (showStdDev) addRow(locale.stddev, `${values[`${key}.stddev`]}${unit}`, average, '└');
        };
        if (legacy) {
            addRow(...income);
            addRow(...daily);
            addRow(...luckRow).title = locale.luckHint;
            gap(true);
            mean(locale.incomeMean, 'income');
            mean(locale.dailyMean, 'income.daily', '/d');
            addRow(locale.profitMean, profitMean, average);
        } else {
            addRow(...luckRow).title = locale.luckHint;
            gap();
            addRow(...income);
            mean(locale.incomeMean, 'income');
            gap();
            addRow(...daily);
            mean(locale.dailyMean, 'income.daily', '/d');
            gap();
            addRow(locale.profit, `${costMarker}${values['profit.daily']}/d`, luck);
            addRow(locale.mean, profitMean, average, '└');
        }
        gap(true);
        const { xp, deathsPerHour } = teamActivity(snapshot, config, locale);
        for (const [label, value] of xp) addRow(label, value, '#ffc107');
        if (config?.overviewShowDeathCount) {
            gap(true);
            addRow(locale.deaths, `${deathsPerHour.toFixed(2)}/h`, overviewColor(1 - deathsPerHour));
        }
        return table;
    }

    const ORDINARY_DROP_COLOR = 'rgb(180, 180, 180)';

    function lootStyle(hrid, item, waves, partySize) {
        const frequency = waves ? item.expected * 10 / (waves * partySize) : 0;
        if (hrid.includes('_chest')) return 'color:#fff;';
        if (item.price <= 1000 || frequency >= 1) return `color:${ORDINARY_DROP_COLOR};`;
        if (hrid.endsWith('_aura') || /^\/items\/(revive|insanity|invincible)$/.test(hrid)) {
            return 'color:rgb(100, 219, 255);text-shadow:0 0 2px #0c3b6e,0 0 3px #40c9ec,0 0 5px #91e7fd;';
        }
        if (item.price >= 2e6) return 'color:#ff8888;text-shadow:0 0 1px #800000,0 0 2px #ff0000;';
        if (item.price >= 8e5) return 'color:rgb(255, 168, 68);';
        if (item.price >= 2.5e5) return 'color:rgb(229, 134, 255);';
        if (item.price >= 2e5 || (item.price >= 1e5 && frequency <= 0.02)
            || (item.price >= 5e4 && frequency <= 0.007)) return 'color:rgb(169, 213, 255);';
        if (item.price >= 3e4) return 'color:rgb(185, 241, 190);';
        return 'color:#fff;';
    }

    function teamLootList(panel, summary, snapshot, data, locale, config) {
        const showExpected = config?.overviewShowExpectDrop ?? false;
        const drops = [...summary.drops].filter(([, item]) => item.count > 0 || (showExpected && item.expected > 0));
        const sortWeight = item => item.price * (config?.overviewItemSortOrder === 'totalBid'
            ? (showExpected ? item.expected : item.count) : 1);
        drops.sort((a, b) => sortWeight(b[1]) - sortWeight(a[1]));

        const list = element('div');
        list.style.cssText = 'margin-top:10px;gap:8px;display:flex;flex-direction:column;';
        if (!drops.length) {
            const empty = element('div', null, locale.empty);
            empty.style.cssText = 'text-align:center;color:rgb(252, 255, 188);';
            list.append(empty);
            return list;
        }

        // Existing player rows carry the exact localized name and rarity color.
        const examples = new Map();
        for (const row of panel.querySelectorAll('.lll_div_item')) {
            const href = row.querySelector('use')?.getAttribute('href');
            if (href) examples.set(href.split('#')[1], row.lastElementChild);
        }
        const sprite = panel.querySelector('.lll_div_item use')?.getAttribute('href')?.split('#')[0]
            || document.querySelector('div[class^="Item_itemContainer"] use')?.getAttribute('href')?.split('#')[0];
        const shopping = window.MWITools?.shopping;
        const rowLimit = Math.max(1, config?.overviewItemMaxNumber ?? 10);
        const more = element('details');
        const moreLabel = element('summary', null, locale.more);
        moreLabel.style.cssText = 'cursor:pointer;font-size:14px;color:var(--card-title-text);';
        const rest = element('div');
        rest.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:8px;';
        more.append(moreLabel, rest);

        for (const [hrid, item] of drops) {
            const itemId = hrid.split('/').pop();
            const sample = examples.get(itemId);
            const itemName = data.itemDetailMap?.[hrid]?.name ?? itemId;
            const translated = !sample && locale === teamText.zh && shopping?.ready ? shopping.resolveItemName?.(hrid) : null;
            const name = sample?.textContent?.trim()
                || (typeof translated === 'string' && translated && !translated.startsWith('/') ? translated : itemName);
            const row = element('div', 'lll_div_item');
            row.title = `${name}\n${item.count.toLocaleString()} × ${teamNumber(item.price)} = ${teamNumber(item.count * item.price)}`;
            const count = teamNumber(item.count);
            const expected = item.expected < 1 ? item.expected.toFixed(2)
                : item.expected < 10 ? item.expected.toFixed(1) : teamNumber(item.expected);
            const quantity = element('span', null, showExpected && item.expected > 0 ? `${count} / ${expected}` : count);
            quantity.style.cssText = 'color:white;margin-right:3px;text-align:center;font-size:16px;line-height:1.2;';
            row.append(quantity);
            if (sprite) row.append(teamItemIcon(hrid, sprite));
            const label = element('span', null, name);
            const rarityStyle = lootStyle(hrid, item, snapshot.waves, snapshot.players.length);
            label.style.cssText = 'margin-left:3px;white-space:nowrap;font-size:16px;line-height:1.2;' + rarityStyle;
            if (sample?.style.color) label.style.color = sample.style.color;
            if (sample) label.style.textShadow = sample.style.textShadow;
            row.append(label);
            const ordinary = sample?.style.color ? sample.style.color === ORDINARY_DROP_COLOR
                : rarityStyle === `color:${ORDINARY_DROP_COLOR};`;
            if (list.children.length < rowLimit && (!ordinary || config?.overviewItemMinRarity === -1)) list.append(row);
            else rest.append(row);
        }
        if (rest.firstChild) list.append(more);
        return list;
    }

    function renderTeamPanel(panel, snapshot, card, locale, storage) {
        card.replaceChildren(element('div', 'lll_div_cardTitle large', locale.title));
        const data = clientData ??= readJson('initClientData', true);
        const price = data && teamPriceReader(storage, data);
        const summary = price && summarizeTeam(snapshot, data, price);
        if (!summary) {
            card.append(element('p', null, locale.retry));
            return;
        }
        const values = teamValues(summary, snapshot);
        const config = storage?.config?.battleDrop?.ui;
        const table = teamOverviewTable(summary, values, snapshot, locale, config);
        const chatGesture = ui => ui?.overviewInsertToChatAction ?? (window.innerWidth < 768 ? 'doubleClick' : 'ctrlClick');
        const action = chatGesture(config);
        if (action === 'ctrlClick' || action === 'doubleClick') table.style.cursor = 'pointer';
        if (action === 'ctrlClick') table.title = locale.click;
        if (action === 'doubleClick') table.title = locale.double;
        const share = event => {
            if (event.type === 'click' && !event.ctrlKey) return;
            const wanted = event.type === 'click' ? 'ctrlClick' : 'doubleClick';
            if (chatGesture(readJson('lll_data')?.config?.battleDrop?.ui) !== wanted) return;
            if (battle?.runKey !== snapshot.runKey) {
                showNotice(locale.retry);
                return;
            }
            fillTeamChat({ ...values, ...readStats(panel) }, locale);
        };
        table.addEventListener('click', share);
        table.addEventListener('dblclick', share);
        const content = element('div');
        content.style.fontSize = '16px';
        content.append(table, teamLootList(panel, summary, snapshot, data, locale, config));
        card.append(content);
    }

    function addTeamToggle(panel) {
        if (panel.querySelector('[data-thulium-team-toggle]')) return;
        const individuals = panel.firstElementChild;
        if (!individuals || individuals.children.length < 2) return;
        const snapshot = battle;
        const roster = new Set([...individuals.querySelectorAll('.lll_div_cardTitle')].map(node => node.textContent.trim()));
        const sameTeam = snapshot && roster.size === snapshot.players.length
            && snapshot.players.every(player => roster.has(player?.character?.name));
        const storage = readJson('lll_data');
        const locale = teamLocale(storage);
        const toggle = element('button', 'lll_tab_btn', locale.show);
        toggle.type = 'button';
        toggle.dataset.thuliumTeamToggle = '';
        toggle.setAttribute('aria-pressed', 'false');
        toggle.style.cssText = 'display:block;margin:0 auto 10px;padding:4px 12px;border:1px solid var(--border);'
            + 'border-radius:5px;background:var(--tab-button);color:var(--card-title-text);font-size:14px;';
        const card = element('div', 'lll_div_card');
        card.style.cssText = 'width:fit-content;max-width:100%;box-sizing:border-box;';
        card.hidden = true;
        card.style.display = 'none';
        const individualDisplay = individuals.style.display;
        toggle.addEventListener('click', () => {
            const show = card.hidden;
            individuals.hidden = show;
            individuals.style.display = show ? 'none' : individualDisplay;
            card.hidden = !show;
            card.style.display = show ? 'flex' : 'none';
            toggle.textContent = show ? locale.hide : locale.show;
            toggle.setAttribute('aria-pressed', String(show));
            if (show && !card.querySelector('table')) {
                if (sameTeam && battle?.runKey === snapshot.runKey) renderTeamPanel(panel, snapshot, card, locale, readJson('lll_data'));
                else card.replaceChildren(element('p', null, locale.retry));
            }
        });
        panel.prepend(toggle);
        panel.append(card);
    }

    function addTeamFormat(panel) {
        if (panel.querySelector('[data-thulium-team-format]')) return;
        // The battle settings are the only upstream settings panel that has the
        // message textarea and the three chat-insertion options.
        const original = panel.querySelector('textarea.lll_input');
        const action = [...panel.querySelectorAll('select')].find(select => select.querySelector('option[value="ctrlClick"]'));
        const originalRow = original?.closest('.lll_div_row');
        if (!action || !originalRow) return;
        const locale = teamLocale(readJson('lll_data'));
        const row = element('label', 'lll_div_row');
        row.dataset.thuliumTeamFormat = '';
        const label = element('span', 'lll_label', locale.format);
        const input = element('textarea', 'lll_input');
        input.style.cssText = original.style.cssText;
        input.placeholder = locale.summary;
        input.value = readStorage(TEAM_FORMAT_KEY) ?? locale.summary;
        input.title = '{income} {income.mean} {income.stddev} {income.daily} {income.daily.mean} {income.daily.stddev} '
            + '{profit} {profit.mean} {profit.daily} {profit.daily.mean} {luck} {eph} {time}';
        input.addEventListener('input', () => {
            try { localStorage.setItem(TEAM_FORMAT_KEY, input.value); } catch { /* The browser may block storage. */ }
        });
        row.append(label, input);
        originalRow.after(row);
    }

    function observeTeamUi() {
        if (typeof MutationObserver !== 'function') return;
        const selector = `${OVERVIEW_SELECTOR}, ${SETTINGS_SELECTOR}`;
        function attach(node) {
            if (node.matches(OVERVIEW_SELECTOR)) addTeamToggle(node);
            if (node.matches(SETTINGS_SELECTOR)) addTeamFormat(node);
        }
        const observer = new MutationObserver(records => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (!(node instanceof Element)) continue;
                    if (node.matches(selector)) attach(node);
                    node.querySelectorAll(selector).forEach(attach);
                }
            }
        });
        observer.observe(document, { childList: true, subtree: true });
        document.querySelectorAll(selector).forEach(attach);
    }

    // Read the title belonging to the clicked statistics panel. Never cache data
    // across popup openings, characters or battles.
    function readStats(panel) {
        const popup = panel.closest('.lll_popup_root');
        const title = popup?.querySelector('.lll_tab_pageTitle');
        if (!title || title.style.display === 'none') return {};
        const text = title.querySelector('.lll_tab_pageTitleText')?.textContent ?? '';
        const ephMatch = /(\d+(?:\.\d+)?)\s*EPH/.exec(text);
        if (!ephMatch || !Number.isFinite(Number(ephMatch[1]))) return {};

        const values = { eph: ephMatch[1], EPH: ephMatch[1] };
        // Adjacent title spans have no separator in textContent: "123.4 EPH1h 02m".
        const durationText = text.slice(ephMatch.index + ephMatch[0].length).trim();
        const durationMatch = /^(\d+)h\s*([0-5]?\d)m$/.exec(durationText);
        if (durationMatch && Number.isSafeInteger(Number(durationMatch[1]))) {
            values.duration = `${Number(durationMatch[1])}h ${durationMatch[2].padStart(2, '0')}m`;
            values.time = values.duration;
        }
        return values;
    }

    function showNotice(message) {
        if (!document.body) return;
        if (!notice?.isConnected) {
            notice = document.createElement('div');
            notice.setAttribute('role', 'status');
            notice.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);'
                + 'z-index:2147483647;max-width:85vw;padding:12px 18px;border:1px solid #d5aa5a;'
                + 'border-radius:8px;background:#302b24;color:#fff3d5;font-size:14px;'
                + 'line-height:1.5;box-shadow:0 4px 18px #0008;pointer-events:none;';
            document.body.appendChild(notice);
        }
        notice.textContent = message;
        clearTimeout(noticeTimer);
        noticeTimer = setTimeout(() => notice?.remove(), 6500);
    }

    function prepareInsert(event) {
        if (event.type === 'click' && !event.ctrlKey) return;
        if (!(event.target instanceof Element)) return;
        const table = event.target.closest('#lll_battle_overviewPanel table');
        if (table?.dataset?.thuliumTeamSummary !== undefined) return;
        const panel = table?.closest('#lll_battle_overviewPanel');
        if (!panel) return;

        const input = document.querySelector(CHAT_SELECTOR);
        if (!(input instanceof HTMLInputElement)) return;
        const start = input.selectionStart;
        const end = input.selectionEnd;
        if (start === null || end === null) return;

        const transaction = {
            input,
            prefix: input.value.slice(0, start),
            suffix: input.value.slice(end),
            values: readStats(panel),
        };
        pendingInsert = transaction;
        // Expire after this native event finishes, including when insertion is
        // disabled. A microtask is too early: browsers can run a checkpoint
        // between the document capture listener and the table target listener.
        setTimeout(() => {
            if (pendingInsert === transaction) pendingInsert = null;
        }, 0);
    }

    function fillVariables(event) {
        const transaction = pendingInsert;
        if (!transaction || event.target !== transaction.input || event.isTrusted) return;
        pendingInsert = null;

        const { input, prefix, suffix, values } = transaction;
        const original = input.value;
        if (original.length < prefix.length + suffix.length
            || !original.startsWith(prefix) || !original.endsWith(suffix)) return;

        const inserted = original.slice(prefix.length, original.length - suffix.length);
        let missing = false;
        const filled = inserted.replace(TOKEN_PATTERN, (token, key) => {
            if (values[key] !== undefined) return values[key];
            missing = true;
            return token;
        });
        if (missing) showNotice('消息变量扩展：未能读取 EPH 或战斗时长。请重新打开“康康运气”统计页后重试；未填充的占位符已保留。');
        if (filled === inserted) return;

        const result = prefix + filled + suffix;
        // Use the native setter, as the original script does. React receives
        // the final text through the SAME input event after this capture handler.
        nativeValueSetter.call(input, result);

        // The original handler moves the caret AFTER dispatchEvent returns using
        // the old text length. Restore it once that handler has finished.
        const caret = prefix.length + filled.length;
        queueMicrotask(() => {
            if (input.isConnected && document.activeElement === input && input.value === result) {
                input.setSelectionRange(caret, caret);
            }
        });
    }

    // Capture before the table's handlers and the game's delegated input handler.
    document.addEventListener('click', prepareInsert, true);
    document.addEventListener('dblclick', prepareInsert, true);
    document.addEventListener('input', fillVariables, true);
    observeBattleData();
    observeTeamUi();
})();
