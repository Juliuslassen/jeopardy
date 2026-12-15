// Run with a local jsdom installation: NODE_PATH=/path/to/node_modules node --test tests/rounds.cjs
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {JSDOM, VirtualConsole} = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const src = html.match(/<script>([\s\S]*?)<\/script>/)[1];
new Function(src);
const instrumented = html.replace('// ===== Startup =====', `
  window.__qa = {
    get game() { return game; }, set game(value) { game = value; },
    get editMode() { return editMode; }, set editMode(value) { editMode = value; },
    newGame, sampleGame, render, persist, storage, normalizeImported, importGame,
    exportGame, valueFor, snapshot, undo, goRound, finalData
  };
  // ===== Startup =====`);
const copy = value => JSON.parse(JSON.stringify(value));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const action = name => `[data-action="${name}"]`;
const tab = round => `${action('select-round')}[data-round="${round}"]`;
const cell = (row = 0) => `.board-cell[data-c="0"][data-row="${row}"]`;

// A transactional IndexedDB double exercises the real startup / write / reload path.
function fakeIDB() {
  const maps = {games: new Map(), media: new Map()};
  return {maps, open() {
    const request = {};
    setTimeout(() => {
      request.result = {
        createObjectStore() {}, close() {},
        transaction(name) {
          const tx = {objectStore() {
            function operation(result, mutate) {
              const req = {};
              setTimeout(() => {
                mutate?.();
                req.result = result;
                req.onsuccess?.();
                setTimeout(() => tx.oncomplete?.(), 0);
              }, 0);
              return req;
            }
            return {
              getAll: () => operation([...maps[name].values()].map(copy)),
              put: value => operation(value.id, () => maps[name].set(value.id, copy(value))),
              delete: id => operation(undefined, () => maps[name].delete(id))
            };
          }};
          return tx;
        }
      };
      request.onupgradeneeded?.();
      request.onsuccess?.();
    }, 0);
    return request;
  }};
}
async function create(t, idb) {
  const errors = [], blobs = new Map(), urls = new Set();
  let serial = 0;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errors.push(e.message));
  const dom = new JSDOM(instrumented, {
    url: 'https://jeopardy.test/', runScripts: 'dangerously', pretendToBeVisual: true,
    virtualConsole,
    beforeParse(w) {
      if (idb) w.indexedDB = idb;
      w.confirm = () => { throw Error('Native confirm() must never be used'); };
      w.URL.createObjectURL = blob => {
        const url = 'blob:qa-' + serial++;
        blobs.set(url, blob); urls.add(url); return url;
      };
      w.URL.revokeObjectURL = url => urls.delete(url);
      w.HTMLMediaElement.prototype.pause = function() {};
      w.HTMLMediaElement.prototype.load = function() {};
      w.HTMLMediaElement.prototype.canPlayType = () => 'probably';
      w.addEventListener('error', e => errors.push(e.message));
    }
  });
  t.after(() => { dom.window.close(); assert.deepEqual(errors, []); });
  const w = dom.window, d = w.document, qa = w.__qa;
  for (let i = 0; !qa.game && i < 200; i++) await pause(5);
  assert.ok(qa.game, 'Startup completed');
  const e = {
    w, d, qa, blobs, urls, dom,
    click(selector) {
      const button = d.querySelector(selector);
      assert.ok(button, 'Missing ' + selector);
      assert.equal(button.disabled, false, 'Enabled ' + selector);
      button.click();
    },
    input(selector, value, type = 'input') {
      const field = d.querySelector(selector);
      assert.ok(field, 'Missing ' + selector);
      field.value = value;
      field.dispatchEvent(new w.Event(type, {bubbles: true}));
    },
    submit(selector) {
      d.querySelector(selector).dispatchEvent(new w.Event('submit', {bubbles: true, cancelable: true}));
    },
    key(key) {
      d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown', {key, bubbles: true}));
    },
    fresh(count = 2) {
      qa.game = qa.newGame();
      while (qa.game.rounds.length < count) qa.game.rounds.push(copy(qa.game.rounds[0]));
      qa.game.rounds.length = count;
      qa.game.rounds.forEach((r, i) => { r.multiplier = i + 1; });
      qa.editMode = false;
      qa.render();
    },
    lastClue(r = qa.game.state.round) {
      qa.game.rounds[r].categories.forEach(c => c.clues.forEach(cl => cl.used = true));
      qa.game.rounds[r].categories[0].clues[0].used = false;
      qa.render();
    }
  };
  return e;
}

test('new defaults and one-round completion with enabled / empty / disabled Final', async t => {
  const e = await create(t), {qa, d} = e;
  assert.equal(qa.game.schema, 2);
  assert.deepEqual(copy(qa.newGame().rounds.map(r => [r.name, r.multiplier])), [['Jeopardy', 1], ['Double Jeopardy', 2]]);
  assert.equal(qa.newGame().final.enabled, true);
  assert.equal(qa.sampleGame().final.enabled, true);
  for (const [enabled, text, phase] of [[true, 'Final clue', 'final'], [true, '', 'done'], [false, 'Final clue', 'done']]) {
    e.fresh(1);
    Object.assign(qa.game.final, {enabled, text});
    e.lastClue(); e.click(cell()); e.click(action('close-clue'));
    assert.equal(qa.game.state.phase, phase);
    assert.equal(qa.game.state.round, 0);
    assert.ok(!d.querySelector('#app').textContent.includes('Double Jeopardy'));
    if (phase === 'final') {
      assert.equal(d.querySelector('.round-screen h1').textContent, 'Final Jeopardy!');
      e.click(action('begin-round'));
      assert.ok(d.querySelector('#finalWagerForm'));
    } else assert.ok(d.querySelector(action('play-again')));
  }
});

test('add rounds through six, x3 values, custom multiplier and Daily Double maximum', async t => {
  const e = await create(t), {qa, d} = e;
  e.fresh(); e.click(action('toggle-edit')); e.click(action('add-round'));
  assert.equal(qa.game.rounds.length, 3);
  assert.equal(qa.game.rounds[2].name, 'Round 3');
  assert.equal(qa.game.rounds[2].multiplier, 3);
  assert.equal(qa.game.state.round, 2); assert.equal(qa.game.state.phase, 'round');
  assert.deepEqual(Array.from({length: 5}, (_, i) => d.querySelector(cell(i)).firstChild.textContent), ['300', '600', '900', '1200', '1500']);
  for (const value of ['0', '11', '2.5', '']) {
    e.input('[data-round-multiplier]', value, 'change');
    assert.equal(qa.game.rounds[2].multiplier, 3);
  }
  e.input('[data-round-multiplier]', '10', 'change');
  assert.equal(d.querySelector(cell(4)).firstChild.textContent, '5000');
  e.input('[data-round-multiplier]', '3', 'change');
  Object.assign(qa.game.rounds[2].categories[0].clues[0], {dailyDouble: true, text: 'Wager clue'});
  e.click(action('toggle-edit')); e.click(cell());
  assert.equal(d.querySelector('#dailyWager').max, '1500');
  e.input('#dailyWager', '1501'); e.submit('#dailyForm');
  assert.equal(qa.game.state.active.stage, 'wager');
  e.input('#dailyWager', '1500'); e.submit('#dailyForm'); e.click(action('score-correct'));
  assert.equal(qa.game.teams[0].score, 1500);
  e.click(action('toggle-edit'));
  for (let i = 0; i < 3; i++) e.click(action('add-round'));
  assert.equal(qa.game.rounds.length, 6);
  assert.equal(qa.game.rounds[5].multiplier, 6);
  assert.equal(d.querySelector(action('add-round')).disabled, true);
  e.click(tab(2)); e.click(action('toggle-edit'));
  qa.game.teams[0].score = 2400;
  qa.game.rounds[2].categories[0].clues[0].used = false; qa.render(); e.click(cell());
  assert.equal(d.querySelector('#dailyWager').max, '2400');
});

test('rename rounds and Final inline, escape names, retain edits on reload / schema-2 import', async t => {
  const idb = fakeIDB(), e = await create(t, idb), {qa, d} = e;
  e.click(action('toggle-edit')); e.click(action('add-round'));
  const name = 'Kids <img src=x onerror=alert(1)> & friends';
  e.input('[data-round-name]', name);
  assert.equal(d.querySelector(tab(2)).textContent, name);
  assert.equal(d.querySelector('.round-label').textContent, name);
  assert.equal(d.querySelector('.round-tabs img'), null);
  e.click(tab('final')); e.input('[data-round-name]', 'Last chance');
  assert.equal(qa.game.final.name, 'Last chance');
  e.click(action('toggle-final')); assert.equal(qa.game.final.enabled, false);
  e.click(tab(2)); e.input('[data-round-multiplier]', '7', 'change');
  await qa.persist();
  const reload = await create(t, idb);
  assert.equal(reload.qa.game.rounds[2].name, name);
  assert.equal(reload.qa.game.rounds[2].multiplier, 7);
  assert.equal(reload.qa.game.state.phase, 'round'); assert.equal(reload.qa.game.state.round, 2);
  assert.equal(reload.qa.game.final.name, 'Last chance'); assert.equal(reload.qa.game.final.enabled, false);
  const imported = qa.normalizeImported(copy(qa.game));
  assert.equal(imported.schema, 2); assert.equal(imported.rounds.length, 3);
  assert.equal(imported.rounds[2].name, name); assert.equal(imported.rounds[2].multiplier, 7);
  assert.equal(imported.state.phase, 'round'); assert.equal(imported.state.round, 2);
  assert.equal(imported.final.name, 'Last chance'); assert.equal(imported.final.enabled, false);
});

test('three-round transitions use names, visit all rounds, and undo restores phase', async t => {
  const e = await create(t), {qa, d} = e;
  e.fresh(3);
  qa.game.rounds[2].name = 'Kids round';
  qa.game.final.text = 'Final clue'; qa.game.final.name = 'Grand finale';
  for (let r = 0; r < 3; r++) {
    assert.equal(qa.game.state.phase, 'round'); assert.equal(qa.game.state.round, r);
    e.lastClue(); e.click(cell()); e.click(action('score-correct'));
    const phase = r === 2 ? 'final' : 'round';
    assert.equal(qa.game.state.phase, phase);
    assert.equal(qa.game.state.round, Math.min(2, r + 1));
    assert.equal(d.querySelector('.round-screen h1').textContent, (r === 2 ? 'Grand finale' : qa.game.rounds[r + 1].name) + '!');
    qa.undo(); // Undo the automatic transition.
    assert.equal(qa.game.state.phase, 'round'); assert.equal(qa.game.state.round, r);
    e.click(action('next-round')); e.click(action('begin-round'));
  }
  assert.equal(qa.game.teams[0].score, 600);
  e.submit('#finalWagerForm'); e.key('r'); e.click(action('final-right')); e.click(action('finish-final'));
  assert.equal(qa.game.state.phase, 'done'); assert.equal(qa.game.state.round, 2);
  qa.undo(); assert.equal(qa.game.state.phase, 'final'); assert.equal(qa.game.state.round, 2);
});

test('remove round: Cancel / Escape, middle and last deletion, scores kept, one-round minimum', async t => {
  const e = await create(t), {qa, d} = e;
  e.fresh(3); qa.game.teams[0].score = 700;
  qa.game.rounds[2].name = 'Keep me';
  e.click(action('toggle-edit')); e.click(tab(1));
  for (const method of ['cancel', 'escape']) {
    const before = copy(qa.game);
    e.click(action('remove-round')); await pause(0);
    assert.equal(d.activeElement.textContent, 'Cancel');
    if (method === 'escape') e.key('Escape'); else e.click('[data-default-focus]');
    assert.deepEqual(copy(qa.game), before);
  }
  e.click(action('remove-round')); e.click(action('confirm-action'));
  assert.equal(qa.game.rounds.length, 2); assert.equal(qa.game.state.round, 1);
  assert.equal(qa.game.rounds[1].name, 'Keep me'); assert.equal(qa.game.rounds[1].multiplier, 3);
  assert.equal(qa.game.teams[0].score, 700); assert.equal(qa.game.state.history.length, 0);
  assert.equal(qa.game.state.active, undefined); assert.equal(qa.game.state.finalSession, undefined);
  e.click(action('remove-round')); e.click(action('confirm-action'));
  assert.equal(qa.game.rounds.length, 1); assert.equal(qa.game.state.round, 0);
  assert.equal(d.querySelector(action('remove-round')).disabled, true);
  assert.equal(d.querySelectorAll(action('select-round')).length, 2);
});

test('Final off skips to standings even with a clue; disabling during final editing is respected', async t => {
  const e = await create(t), {qa, d} = e;
  e.fresh(1); qa.game.final.text = 'This clue stays saved';
  e.click(action('toggle-edit')); e.click(action('toggle-final'));
  assert.equal(d.querySelector(action('toggle-final')).textContent, 'Final Jeopardy: off');
  e.click(action('toggle-edit')); e.click(action('next-round'));
  assert.equal(qa.game.state.phase, 'done'); assert.ok(d.querySelector(action('play-again')));
  e.click(action('toggle-edit')); e.click(tab('final')); e.click(action('toggle-edit'));
  assert.equal(qa.game.state.phase, 'done'); assert.equal(qa.game.final.text, 'This clue stays saved');
});

test('schema-1 imports and IndexedDB saves migrate legacy Final / done, multipliers and undo snapshots', async t => {
  const e = await create(t);
  for (const [round, phase] of [[2, 'final'], [3, 'done']]) {
    const legacy = copy(e.qa.sampleGame());
    legacy.schema = 1; legacy.state = {round, history: []};
    legacy.rounds.forEach(r => delete r.multiplier);
    delete legacy.final.enabled; delete legacy.final.name;
    legacy.teams[0].score = 900;
    legacy.rounds[0].categories[0].clues[0].used = true;
    legacy.state.finalSession = {stage: 'answer', wagers: {}, results: {}, remaining: 12, timerRunning: false};
    const imported = e.qa.normalizeImported(legacy);
    assert.equal(imported.schema, 2); assert.equal(imported.state.phase, phase); assert.equal(imported.state.round, 1);
    assert.deepEqual(copy(imported.rounds.map(r => r.multiplier)), [1, 2]);
    assert.equal(imported.final.enabled, true); assert.equal(imported.final.name, 'Final Jeopardy');
    assert.equal(imported.teams[0].score, 900); assert.equal(imported.rounds[0].categories[0].clues[0].used, true);
    e.qa.game = copy(legacy);
    const before = copy(e.qa.snapshot()); delete before.phase; before.round = 2; before.transition = 2;
    legacy.state.history = [{label: 'Legacy change', before}];
    const idb = fakeIDB(); idb.maps.games.set(legacy.id, legacy);
    const loaded = await create(t, idb), g = loaded.qa.game;
    assert.equal(g.schema, 2); assert.equal(g.state.phase, phase); assert.equal(g.state.round, 1);
    assert.deepEqual(copy(g.rounds.map(r => r.multiplier)), [1, 2]);
    assert.equal(g.final.enabled, true); assert.equal(g.teams[0].id, legacy.teams[0].id);
    assert.equal(g.state.finalSession.remaining, 12); assert.equal(g.state.finalSession.stage, 'answer');
    assert.equal(idb.maps.games.get(g.id).schema, 2);
    loaded.qa.undo();
    assert.equal(loaded.qa.game.state.phase, 'final'); assert.equal(loaded.qa.game.state.round, 1);
    assert.equal(loaded.d.querySelector('.round-screen h1').textContent, 'Final Jeopardy!');
    // The full file import path accepts the old schema too.
    await e.qa.importGame({text: async () => JSON.stringify({schema: 1, game: legacy, media: {}})});
    assert.equal(e.qa.game.state.phase, phase); assert.equal(e.qa.game.schema, 2);
  }
});

test('reset in normal and edit mode: exact copy, Cancel focus, Escape / Cancel preserve state, confirm clears session', async t => {
  const e = await create(t), {qa, d} = e;
  for (const phase of ['round', 'final', 'done']) for (const editing of [false, true]) {
    e.fresh(3);
    qa.game.rounds[2].name = 'Kids round'; qa.game.final.text = 'Final clue';
    Object.assign(qa.game.rounds[2].categories[0].clues[0], {duel: true, duelLoserPays: true, imageId: 'image', audioId: 'audio'});
    qa.game.rounds.forEach(r => r.categories.forEach(c => c.clues.forEach(cl => cl.used = true)));
    qa.game.teams[0].score = -500; qa.game.teams[1].score = 1200;
    qa.goRound(2, false); if (phase !== 'round') qa.goRound(phase, false);
    if (phase === 'round') qa.game.state.active = {r: 2, c: 0, row: 0, stage: 'duel-splash', duelTeams: [], wrong: []};
    qa.finalData().remaining = 15; qa.game.state.transition = null;
    qa.editMode = editing; qa.render();
    assert.equal(d.querySelectorAll(action('reset-game')).length, 1);
    assert.equal(d.querySelector(action('reset-game')).previousElementSibling.dataset.action, 'undo');
    const before = copy(qa.game);
    for (const method of ['cancel', 'escape']) {
      e.click(action('reset-game')); await pause(0);
      assert.equal(d.querySelector('#dialogTitle').textContent, 'Reset the game?');
      assert.equal(d.querySelector('.modal p').textContent, 'All scores go back to 0 and every clue becomes playable again. Questions and teams are kept.');
      assert.equal(d.querySelectorAll('.modal button').length, 2);
      assert.equal(d.activeElement.textContent, 'Cancel');
      assert.equal(d.querySelector('.reset-confirm').textContent, 'Reset game');
      if (method === 'escape') e.key('Escape'); else e.click('[data-default-focus]');
      assert.equal(d.querySelector('.modal'), null); assert.deepEqual(copy(qa.game), before);
    }
    e.click(action('reset-game')); e.click(action('confirm-action'));
    assert.equal(qa.game.state.phase, 'round'); assert.equal(qa.game.state.round, 0);
    assert.equal(qa.game.state.history.length, 0); assert.equal(qa.game.state.active, undefined);
    assert.equal(qa.game.state.finalSession, undefined); assert.equal(qa.game.state.transition, undefined);
    assert.ok(qa.game.teams.every(team => team.score === 0));
    assert.ok(qa.game.rounds.every(r => r.categories.every(c => c.clues.every(cl => !cl.used))));
    const config = g => ({rounds: g.rounds.map(r => ({...r, categories: r.categories.map(c => ({...c, clues: c.clues.map(cl => ({...cl, used: false}))}))})), final: g.final, teams: g.teams.map(team => ({...team, score: 0}))});
    assert.deepEqual(copy(config(qa.game)), config(before));
    await qa.persist(); assert.equal(qa.storage.games.get(qa.game.id).state.phase, 'round');
  }
});

test('schema-2 export/import keeps 3 rounds, names, multipliers, Final switch and remaps media', async t => {
  const e = await create(t), {qa, w} = e;
  e.fresh(3); qa.game.rounds[2].name = 'Kids round'; qa.game.rounds[2].multiplier = 7;
  qa.game.final.enabled = false; qa.game.final.name = 'Grand finale';
  qa.game.rounds[2].categories[0].clues[0].imageId = 'image';
  await qa.storage.put('media', {id: 'image', name: 'photo.svg', type: 'image/svg+xml', blob: new w.Blob(['<svg/>'], {type: 'image/svg+xml'})});
  qa.goRound(2, false);
  let download;
  w.HTMLAnchorElement.prototype.click = function() { download = this.href; };
  await qa.exportGame();
  const json = await new Promise(resolve => {
    const reader = new w.FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(e.blobs.get(download));
  });
  const data = JSON.parse(json); assert.equal(data.schema, 2); assert.equal(data.game.schema, 2);
  await qa.importGame({text: async () => json});
  assert.equal(qa.game.rounds.length, 3); assert.equal(qa.game.rounds[2].name, 'Kids round');
  assert.equal(qa.game.rounds[2].multiplier, 7); assert.equal(qa.game.final.enabled, false);
  assert.equal(qa.game.final.name, 'Grand finale'); assert.equal(qa.game.state.phase, 'round');
  assert.equal(qa.game.state.round, 2);
  const id = qa.game.rounds[2].categories[0].clues[0].imageId;
  assert.notEqual(id, 'image'); assert.equal(qa.storage.media.get(id).name, 'photo.svg');
  for (const value of [0, 11, 1.5]) {
    data.game.rounds[0].multiplier = value;
    assert.throws(() => qa.normalizeImported(data.game), /whole numbers/);
  }
  data.game.rounds = []; assert.throws(() => qa.normalizeImported(data.game), /supported/);
  data.game.schema = 3; assert.throws(() => qa.normalizeImported(data.game), /supported/);
});
