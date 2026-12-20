const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

const api = {
  actions: { setModAttribute: (gameId, modId, key, value) => ({ key, value }) },
  log: (level, message, data) => { throw new Error(`${message} ${JSON.stringify(data)}`); },
  util: { batchDispatch: (store, list) => list.forEach(store.dispatch) },
};
const load = Module._load;
Module._load = (name, ...rest) => (name === 'vortex-api' ? api : load(name, ...rest));
const { default: main } = require('./index.js');

// Installs "next" over "previous" the way Vortex does, and returns the final attributes.
async function update(previous, next) {
  let extractor;
  let installed;
  const mod = { state: 'installed', attributes: {} };
  main({
    registerAttributeExtractor: (priority, callback) => { extractor = callback; },
    once: callback => callback(),
    api: {
      events: { on: (name, callback) => { installed = callback; } },
      getState: () => ({ persistent: { mods: { game: { mod } } } }),
      store: { dispatch: ({ key, value }) => { mod.attributes[key] = value; } },
    },
  });
  mod.attributes = { ...next, customFileName: previous?.customFileName, ...await extractor({ previous }) };
  installed('game', 'archive', 'mod');
  assert.strictEqual(mod.attributes.cleanModNamesPrevious, undefined);
  return mod.attributes;
}

const cases = [
  // custom name, old file, old version, new file, new version, expected
  ['EpicLoot-0.14.13', 'EpicLoot-0.14.13.zip', '0.14.13', 'EpicLoot-0.16.2.zip', '0.16.2', 'EpicLoot-0.16.2'],
  ['Cyber Engine Tweaks - CET 1.37.1 - Scripting fixes', 'CET 1.37.1 - Scripting fixes', '1.37.1', 'CET 1.39.2 - Game version 2.51', '1.39.2', 'Cyber Engine Tweaks - CET 1.39.2 - Game version 2.51'],
  ['Address Library - All in one - v20 (1.16.236.0)', 'All in one - v20 (1.16.236.0)', '20', 'All in one - v22 (1.16.244.0)', '22', 'Address Library - All in one - v22 (1.16.244.0)'],
  ['My Mod 1.13', 'Main File', '1.13', 'Main File', '2.0', 'My Mod 2.0'],
  ['My Mod v2.0', 'Main File', '2.0.0', 'Main File', '2.1.0', 'My Mod v2.1.0'],
  ['My Mod v1.0', 'Main File', '1', 'Main File', '2', 'My Mod v2'],
  ['My Mod v3', 'Main File', '3', 'Main File', '4', 'My Mod v4'],
  ['Witcher 3 HUD', 'Main File', '3', 'Main File', '4', 'Witcher 3 HUD'],
  ['Sheath for 1.6.629 and newer', 'Main File', '1.6', 'Main File', '1.7', 'Sheath for 1.6.629 and newer'],
  ['Mod 11.1 1.1b', 'Main File', '1.1', 'Main File', '1.2', 'Mod 11.1 1.1b'],
  ['Just my name', 'Foo 1.0', '1.0', 'Foo 2.0', '2.0', 'Just my name'],
  ['Foo 1.0', 'Foo 1.0', '1.0', 'Foo 1.0', '1.0', 'Foo 1.0'],
  ['Foo 1.0', undefined, undefined, undefined, undefined, 'Foo 1.0'],
  ['Cash $& 1.0', 'Cash $& 1.0', '1.0', 'Cash $& 2.0', '2.0', 'Cash $& 2.0'],
];
for (const [custom, oldFile, oldVersion, newFile, newVersion, expected] of cases) {
  test(`${custom} -> ${expected}`, async () => {
    const result = await update(
      { customFileName: custom, logicalFileName: oldFile, version: oldVersion },
      { logicalFileName: newFile, version: newVersion });
    assert.strictEqual(result.customFileName, expected);
  });
}

test('automatic names still follow updates', async () => {
  const result = await update(
    { customFileName: 'Foo-1.0', cleanModNamesAutoName: 'Foo-1.0', logicalFileName: 'Foo-1.0.zip', version: '1.0' },
    { logicalFileName: 'Foo-2.0.zip', version: '2.0' });
  assert.strictEqual(result.customFileName, 'Foo-2.0');
});

test('fresh install is cleaned', async () => {
  const result = await update(undefined, { logicalFileName: 'Foo-1.0.zip', version: '1.0' });
  assert.strictEqual(result.customFileName, 'Foo-1.0');
});
