'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadDotEnv } = require('../src/config.js');

test('dotenv loader reads quoted values without replacing host environment values', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'clearskies-config-'));
  const file = path.join(directory, '.env');
  const names = ['CLEARSKIES_TEST_QUOTED', 'CLEARSKIES_TEST_PRESERVED'];
  const previous = names.map((name) => process.env[name]);

  try {
    fs.writeFileSync(
      file,
      '# ignored\nCLEARSKIES_TEST_QUOTED="value with spaces"\nCLEARSKIES_TEST_PRESERVED=file value\n',
    );
    delete process.env.CLEARSKIES_TEST_QUOTED;
    process.env.CLEARSKIES_TEST_PRESERVED = 'host value';

    loadDotEnv(file);
    assert.equal(process.env.CLEARSKIES_TEST_QUOTED, 'value with spaces');
    assert.equal(process.env.CLEARSKIES_TEST_PRESERVED, 'host value');
    assert.doesNotThrow(() => loadDotEnv(path.join(directory, 'missing.env')));
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
