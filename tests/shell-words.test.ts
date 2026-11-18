import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { blankQuotes, commandIndex, commands, expanded, fullPath, restoreHeredocs, splitHeredocs } from '../hooks/shell-words.ts';

void describe('commands', () => {
  void it('splits a line into commands at ;, &&, | and a newline', () => {
    assert.deepEqual(commands('a b; c && d | e\nf'), [['a', 'b'], ['c'], ['d'], ['e'], ['f']]);
  });

  void it('keeps an operator inside quotes as part of its word', () => {
    assert.deepEqual(commands(`echo 'a;b' "c|d"`), [['echo', 'a;b', 'c|d']]);
  });

  void it('takes a backslash before a quote inside double quotes as an escape', () => {
    assert.deepEqual(commands('echo "a\\"b"'), [['echo', 'a"b']]);
  });

  void it('keeps a backslash inside double quotes that escapes nothing', () => {
    assert.deepEqual(commands('echo "a\\nb"'), [['echo', 'a\\nb']]);
  });

  void it('takes a backslash outside quotes as an escape of the next character', () => {
    assert.deepEqual(commands('touch a\\ b.py'), [['touch', 'a b.py']]);
  });

  void it('keeps an empty quoted word', () => {
    assert.deepEqual(commands(`echo '' x`), [['echo', '', 'x']]);
  });

  void it('splits on spaces and operators when a quote is left open', () => {
    assert.deepEqual(commands('echo "a b; c'), [['echo', '"a', 'b'], ['c']]);
  });

  void it('splits on spaces and operators when the line ends in a backslash', () => {
    assert.deepEqual(commands('echo a\\'), [['echo', 'a\\']]);
  });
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
  void it('fills a variable from an earlier assignment in the line', () => {
    assert.deepEqual(expanded('F=a.py; touch $F'), [['touch', 'a.py']]);
  });

  void it('fills a variable from an assignment after a declaration', () => {
    assert.deepEqual(expanded('export F=b.py; touch ${F}'), [['touch', 'b.py']]);
  });

  void it('keeps a variable nothing in the line assigns', () => {
    assert.deepEqual(expanded('touch $G'), [['touch', '$G']]);
  });

  void it('reads the commands in a $( ) substitution', () => {
    assert.deepEqual(expanded('echo "$(touch a.py)"'), [['touch', 'a.py'], ['echo', '$(touch a.py)']]);
  });

  void it('reads no commands in a substitution inside single quotes', () => {
    assert.deepEqual(expanded(`echo '$(touch a.py)'`), [['echo', '$(touch a.py)']]);
  });

  void it('reads the commands in a backtick substitution', () => {
    assert.deepEqual(expanded('echo `touch a.py`'), [['touch', 'a.py'], ['echo', '`touch', 'a.py`']]);
  });

  void it('reads the commands an eval runs', () => {
    assert.deepEqual(expanded(`eval 'touch a.py'`), [['touch', 'a.py']]);
  });

  void it('reads the commands a shell runs with -c among its options', () => {
    assert.deepEqual(expanded(`bash -lc 'touch a.py'`), [['touch', 'a.py']]);
  });

  void it('keeps a shell run with no code to read as a command', () => {
    assert.deepEqual(expanded('bash script.sh'), [['bash', 'script.sh']]);
  });

  void it('reads the commands in a heredoc fed to a shell', () => {
    assert.deepEqual(expanded('bash <<EOF\ntouch a.py\nEOF'), [['touch', 'a.py']]);
  });

  void it('reads a heredoc inside a substitution with its body', () => {
    assert.deepEqual(expanded('x=$(bash <<EOF\ntouch a.py\nEOF\n)'), [['touch', 'a.py'], ['touch', 'a.py']]);
  });

  void it('keeps a shell whose code option ends the command', () => {
    assert.deepEqual(expanded('bash -c'), [['bash', '-c']]);
  });

  void it('keeps a runner that runs no shell or eval', () => {
    assert.deepEqual(expanded('sudo ls'), [['sudo', 'ls']]);
  });

  void it('gives a marker word typed with no heredoc an empty body', () => {
    assert.deepEqual(expanded(`cat '<<HEREDOC2' 'y<<HEREDOC2'`), [['cat', '<<', '', 'y<< ']]);
  });

  void it('keeps a heredoc fed to anything else as the words << and its body', () => {
    assert.deepEqual(expanded('cat <<EOF\ntouch a.py\nEOF'), [['cat', '<<', 'touch a.py']]);
  });

  void it('puts a heredoc body in place of a marker inside a word', () => {
    assert.deepEqual(expanded(`cat <<EOF\nbody\nEOF\necho 'y<<HEREDOC0'`), [['cat', '<<', 'body'], ['echo', 'y<< body']]);
  });

  void it('stops reading nested commands three levels down', () => {
    assert.deepEqual(expanded('eval eval eval eval touch a'), [['eval', 'touch', 'a']]);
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
