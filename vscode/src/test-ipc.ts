import * as assert from 'assert';
import * as path from 'path';
import {
  resolveDaemonBinaryPath,
  SpellCheckerDaemonClient,
} from './daemonClient';

async function main(): Promise<void> {
  const extensionRoot = path.resolve(__dirname, '..');
  const binaryPath = resolveDaemonBinaryPath(extensionRoot);
  console.log(`Using Swift AppKit daemon binary: ${binaryPath}`);

  const client = new SpellCheckerDaemonClient({
    binaryPath,
    onLog: (msg) => console.log(`[IPC] ${msg}`),
  });

  try {
    const ready = await client.start();
    console.log(
      `Ready handshake received: pid=${ready.pid}, languages=${ready.availableLanguages.slice(0, 5).join(', ')}...`
    );
    assert.ok(ready.pid > 0, 'Daemon PID should be positive');
    assert.ok(
      Array.isArray(ready.availableLanguages),
      'availableLanguages should be an array'
    );

    // 1. Spell check text with intentional misspellings
    const spellRes = await client.checkText('Helo wrld from Swft', {
      mode: 'spell',
      language: 'en',
    });
    console.log('Spell check result:', JSON.stringify(spellRes, null, 2));
    assert.ok(
      spellRes.misspellings.length >= 2,
      'Expected misspellings for "Helo wrld from Swft"'
    );
    assert.ok(
      spellRes.misspellings.some((m) => m.word === 'Helo' && m.guesses.length > 0),
      'Expected guesses for "Helo"'
    );

    // 2. Correctly spelled text
    const cleanRes = await client.checkText('Hello world', {
      mode: 'spell',
      language: 'en',
    });
    console.log('Clean check result:', JSON.stringify(cleanRes, null, 2));
    assert.strictEqual(
      cleanRes.misspellings.length,
      0,
      'Expected 0 misspellings for "Hello world"'
    );

    // 3. Word completions
    const completeRes = await client.checkText('spel', {
      mode: 'complete',
      language: 'en',
    });
    console.log('Completion result:', JSON.stringify(completeRes, null, 2));
    assert.ok(
      completeRes.completions.length > 0,
      'Expected NSSpellChecker completions for "spel"'
    );

    console.log('ALL IPC + NSSpellChecker TESTS PASSED');
  } finally {
    await client.dispose();
  }
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
