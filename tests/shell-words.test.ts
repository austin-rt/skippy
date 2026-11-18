import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { blankQuotes, commandIndex, expanded, fullPath, restoreHeredocs, splitHeredocs, type Words } from '../hooks/shell-words.ts';

interface ShellCase {
  line: string;
  commands: Words[];
}

// One table for this reader and shell_words.py's, so a case fixed in one fails the other until it is ported.
const isCases = (value: unknown): value is ShellCase[] =>
  Array.isArray(value) && value.every((c: unknown) => typeof c === 'object' && c !== null && 'line' in c && 'commands' in c);
const table: unknown = JSON.parse(fs.readFileSync(new URL('shell-words-cases.json', import.meta.url), 'utf8'));
if (!isCases(table) || table.length === 0) throw new Error('shell-words-cases.json holds no cases');
const CASES = table;

void describe('expanded, on the cases shell_words.py shares', () => {
  for (const { line, commands } of CASES) {
    void it(`reads ${JSON.stringify(line)}`, () => {
      assert.deepEqual(expanded(line), commands);
    });
  }
});

void describe('commandIndex', () => {
  const names = new Set(['cp']);

  void it('skips a leading !, assignments and shell keywords', () => {
    assert.equal(commandIndex(['!', 'A=1', 'then', 'cp', 'x'], names), 3);
  });

  void it('skips a runner and its options to the named command', () => {
    assert.equal(commandIndex(['sudo', '-u', 'x', 'cp', 'a'], names), 3);
  });

  void it('gives the length when every word is skipped', () => {
    assert.equal(commandIndex(['A=1', 'then'], names), 2);
  });

  void it('gives the length when a runner runs no named command', () => {
    assert.equal(commandIndex(['sudo', 'ls'], names), 2);
  });
});

void describe('blankQuotes', () => {
  void it('blanks a single-quoted span and keeps the length', () => {
    assert.deepEqual(blankQuotes(`a 'b' c`), ['a     c', []]);
  });

  void it('keeps a double-quoted span unless asked to blank it', () => {
    assert.deepEqual(blankQuotes('a "b" c'), ['a "b" c', []]);
  });

  void it('blanks a double-quoted span when asked', () => {
    assert.deepEqual(blankQuotes('a "b" c', true), ['a     c', []]);
  });

  void it('reads a $( inside double quotes as unquoted again', () => {
    assert.deepEqual(blankQuotes(`"$(echo 'x')"`, true), [' $(echo    ) ', []]);
  });

  void it('blanks an escaped pair inside double quotes when asked', () => {
    assert.deepEqual(blankQuotes('"a\\"b"', true), ['      ', []]);
  });

  void it('keeps an escaped quote outside quotes, which opens nothing', () => {
    assert.deepEqual(blankQuotes(`a\\'b`), [`a\\'b`, []]);
  });

  void it('gives the quotes still open at the end', () => {
    assert.deepEqual(blankQuotes(`"a $(b 'c`), [`"a $(b   `, ['"', '$(', "'"]]);
  });

  void it('starts inside the quotes it is given', () => {
    assert.deepEqual(blankQuotes(`b' c`, false, ["'"]), ['   c', []]);
  });
});

void describe('splitHeredocs', () => {
  void it('replaces a heredoc body with a marker word', () => {
    assert.deepEqual(splitHeredocs('cat <<EOF\nhello\nEOF\necho x'), ['cat  <<HEREDOC0 \necho x', ['hello']]);
  });

  void it('ends a heredoc at its quoted delimiter', () => {
    assert.deepEqual(splitHeredocs(`cat <<-'END'\na\n  END`), ['cat  <<HEREDOC0 ', ['a']]);
  });

  void it('opens no heredoc for a << inside quotes', () => {
    assert.deepEqual(splitHeredocs(`echo '<<EOF'`), [`echo '<<EOF'`, []]);
  });

  void it('opens no heredoc for a here-string', () => {
    assert.deepEqual(splitHeredocs('cat <<<EOF'), ['cat <<<EOF', []]);
  });

  void it('drops a comment that starts a word', () => {
    assert.deepEqual(splitHeredocs('echo a # b'), ['echo a ', []]);
  });

  void it('keeps a # inside a word', () => {
    assert.deepEqual(splitHeredocs(`echo a#b 'c'#d`), [`echo a#b 'c'#d`, []]);
  });

  void it('keeps a # on a line a quote from the line before still holds', () => {
    assert.deepEqual(splitHeredocs(`echo 'a\n# b'`), [`echo 'a\n# b'`, []]);
  });
});

void describe('restoreHeredocs', () => {
  void it('puts a heredoc body back after its marker', () => {
    assert.equal(restoreHeredocs('bash <<HEREDOC0 x', ['hi']), `bash <<'SKIPPY_HEREDOC_END' x\nhi\nSKIPPY_HEREDOC_END`);
  });

  void it('puts an empty body after a marker that has none', () => {
    assert.equal(restoreHeredocs('bash <<HEREDOC3', []), `bash <<'SKIPPY_HEREDOC_END'\n\nSKIPPY_HEREDOC_END`);
  });
});

void describe('expanded', () => {
  void it('gives a marker word typed with no heredoc an empty body', () => {
    assert.deepEqual(expanded(`cat '<<HEREDOC2' 'y<<HEREDOC2'`), [['cat', '<<', '', 'y<< ']]);
  });
});

void describe('fullPath', () => {
  void it('reads a relative path from the folder the command runs in', () => {
    assert.equal(fullPath('./m.txt', '/w'), '/w/m.txt');
  });

  void it('reads ~/ as the home folder', () => {
    assert.equal(fullPath('~/m.txt', '/w'), path.join(os.homedir(), 'm.txt'));
  });

  void it('reads ~ alone as the home folder', () => {
    assert.equal(fullPath('~', '/w'), os.homedir());
  });
});
