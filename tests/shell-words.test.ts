import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import './scope.ts';
import { blankQuotes, commandIndex, commands, expanded, fullPath, inFolders, inlineCode, restoreHeredocs, splitHeredocs, type Words, writtenFiles } from '../hooks/shell-words.ts';

interface ShellCase {
  line: string;
  commands: Words[];
}

const isCases = (value: unknown): value is ShellCase[] =>
  Array.isArray(value) && value.every((c: unknown) => typeof c === 'object' && c !== null && 'line' in c && 'commands' in c);
const table: unknown = JSON.parse(fs.readFileSync(new URL('shell-words-cases.json', import.meta.url), 'utf8'));
if (!isCases(table) || table.length === 0) throw new Error('shell-words-cases.json holds no cases');
const CASES = table;

void describe('expanded, on the shared table of shell lines', () => {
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

  void it('closes an arithmetic $(( )) inside double quotes at its last )', () => {
    assert.deepEqual(blankQuotes('"$((1+1))" x', true), [' $((1+1))  x', []]);
    assert.deepEqual(blankQuotes('"$((1+(2)))', true), [' $((1+(2)))', ['"']]);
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

  void it('joins a continued line that goes on with a # inside a word', () => {
    assert.deepEqual(splitHeredocs('echo a\\\n#b \\\nc'), ['echo a#b c', []]);
  });

  void it('joins no line to a comment that ends in a backslash', () => {
    assert.deepEqual(splitHeredocs('echo a # b \\\nc'), ['echo a \nc', []]);
  });

  void it('joins the lines of a double-quoted span that holds a single quote', () => {
    assert.deepEqual(splitHeredocs('echo "a \\\nb\' \\\nc"'), ['echo "a b\' c"', []]);
  });

  void it('joins a line inside quotes the line before left open', () => {
    assert.deepEqual(splitHeredocs('echo "a\nb \\\nc"'), ['echo "a\nb c"', []]);
  });

  void it('keeps a backslash at the end of the last line', () => {
    assert.deepEqual(splitHeredocs('echo a\\'), ['echo a\\', []]);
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

void describe('commands', () => {
  void it('gives each command of a line, with no word for the ( and ) of a subshell', () => {
    assert.deepEqual(commands('a; (b && c) | d'), [['a'], ['b'], ['c'], ['d']]);
  });

  void it('joins a line continued with a backslash', () => {
    assert.deepEqual(commands('git \\\n  push'), [['git', 'push']]);
  });

  void it('moves a redirect in front of a command behind it', () => {
    assert.deepEqual(commands('2>/dev/null git push'), [['git', 'push', '2>/dev/null']]);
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

void describe('inFolders', () => {
  /** Each command but the cds, as its words, then @ and the folder it runs in. */
  const folders = (line: string): string[] => inFolders(line, '/w').map(([words, cwd]) => `${words.join(' ')} @ ${cwd}`);

  void it('runs each command after a cd in the folder the cd moved to', () => {
    assert.deepEqual(folders('cd /x && touch a; cd sub; echo b'), ['touch a @ /x', 'echo b @ /x/sub']);
  });

  const OPENED: [opener: string, line: string][] = [
    ['if', 'if cd /x; then touch a; fi'],
    ['then', 'if true; then cd /x && touch a; fi'],
    ['elif', 'if false; then true; elif cd /x; then touch a; fi'],
    ['else', 'if false; then true; else cd /x && touch a; fi'],
    ['while', 'while cd /x; do touch a; break; done'],
    ['until', 'until cd /x; do touch a; done'],
    ['do', 'for d in y; do cd /x; touch a; done'],
    ['{', '{ cd /x; touch a; }'],
    ['!', '! cd /x; touch a'],
  ];
  for (const [opener, line] of OPENED) {
    void it(`follows a cd after ${opener}, which opens a command`, () => {
      assert.equal(inFolders(line, '/w').find(([words]) => words.includes('touch'))?.[1], '/x');
    });
  }

  void it('reads a word named cd after a runner as an operand, keeping its command', () => {
    assert.deepEqual(folders('env touch cd new.py'), ['env touch cd new.py @ /w']);
  });

  void it('follows no cd that a subshell or a substitution holds, which moves nothing after it', () => {
    assert.deepEqual([folders('(cd /x; true); touch a'), folders('y=$(cd /x && pwd); touch a'), folders('y=`cd /x`; touch a'),
      folders('(true; cd /x); touch a'), folders('if true; then (cd /x); fi; touch a')].map((line) => line.at(-1)),
    ['touch a @ /w', 'touch a @ /w', 'touch a @ /w', 'touch a @ /w', 'touch a @ /w']);
  });

  void it('runs the commands in a subshell, a shell string or a heredoc fed to a shell from the folder its cd moved to', () => {
    assert.deepEqual([folders('(cd /x && touch a); touch b'), folders("bash -c 'cd /x && touch a'; touch b"),
      folders('sh <<EOF\ncd /x\ntouch a\nEOF\ntouch b')],
    [['touch a @ /x', 'touch b @ /w'], ['touch a @ /x', 'touch b @ /w'], ['touch a @ /x', 'touch b @ /w']]);
  });

  void it('runs the commands in a quoted substitution from the folder its cd moved to', () => {
    assert.deepEqual(folders('echo "$(cd /x && touch a)"'), ['touch a @ /x', 'echo $(cd /x && touch a) @ /w']);
  });

  void it('runs the substitution a cd takes its folder from in the folder before that cd', () => {
    assert.deepEqual(folders('cd /x && cd "$(touch a)"'), ['touch a @ /x']);
  });

  void it('starts a subshell or a shell string in the folder its line had reached', () => {
    assert.deepEqual([folders('cd /x; (cd y; touch a); touch b'), folders("cd /x; bash -c 'touch a'"), folders('cd /x; eval touch a')],
      [['touch a @ /x/y', 'touch b @ /x'], ['touch a @ /x'], ['touch a @ /x']]);
  });

  void it('keeps the folder past a ) that closes no subshell, such as a case pattern', () => {
    assert.deepEqual(folders('case y in a) cd /x;; esac; touch b').at(-1), 'touch b @ /x');
  });

  void it('moves the commands after an eval by a cd in it, since eval runs in the same shell', () => {
    assert.deepEqual(folders("eval 'cd /x'; touch a"), ['touch a @ /x']);
  });

  void it('leaves out a cd after a keyword too', () => {
    assert.deepEqual(folders('if true; then cd /x; fi'), ['if true @ /w', 'fi @ /x']);
  });

  void it('takes no quoted cd for a cd, so a subshell cd beside it still moves nothing after', () => {
    assert.deepEqual(folders('(cd /x); echo "; cd y"; touch a').at(-1), 'touch a @ /w');
  });

  void it('follows no cd after a semicolon inside backticks', () => {
    assert.deepEqual([folders('y=`true; cd /x`; touch a').at(-1), folders("y=`true; eval 'cd /x'`; touch a").at(-1)],
      ['touch a @ /w', 'touch a @ /w']);
  });

  void it('goes back to the folder before for cd -, and reads the folder past an option such as -P', () => {
    assert.deepEqual([folders('cd /x && cd /y && cd - && touch a'), folders('cd -P /x && touch a'), folders('cd -- x && touch a')],
      [['touch a @ /x'], ['touch a @ /x'], ['touch a @ /w/x']]);
  });

  void it('follows a top-level cd after a closed substitution', () => {
    assert.deepEqual(folders('y=`date`; cd /x && touch a').at(-1), 'touch a @ /x');
  });

  void it('follows no cd that a shell string or a heredoc runs, which moves nothing after it', () => {
    assert.deepEqual([folders("bash -c 'cd /x'; touch a").at(-1), folders('sh <<EOF\ncd /x\nEOF\ntouch a').at(-1)],
      ['touch a @ /w', 'touch a @ /w']);
  });

  void it('reads a cd with no folder as the home folder', () => {
    assert.deepEqual(folders('cd; touch a'), [`touch a @ ${os.homedir()}`]);
  });

  void it('fills the home folder in for $HOME and ${HOME}', () => {
    assert.deepEqual([folders('cd "$HOME/x"; touch a'), folders('cd ${HOME}; touch a')],
      [[`touch a @ ${os.homedir()}/x`], [`touch a @ ${os.homedir()}`]]);
  });

  void it('runs a quoted substitution from a quoted folder the line moved to', () => {
    assert.equal(folders('cd "/x" && y="$(touch a)"')[0], 'touch a @ /x');
  });

  const readBy = (line: string, fills?: boolean): Words | undefined => inFolders(line, '/w', fills)[0]?.[0];

  void it('leaves a variable in a substitution as it stands, since the line may have changed it in a way not read here', () => {
    assert.deepEqual(readBy('D=/x; if true; then D=/y; fi; echo "$(cat "$D/a b")"'), ['cat', '$D/a b']);
  });

  void it('fills a variable in a substitution with what the line has set by then, when asked', () => {
    assert.deepEqual(readBy('D=/x; echo "$(cat "$D/a b")"; D=/z', true), ['cat', '/x/a b']);
  });

  void it('fills a variable in a substitution of a shell string, an eval or another substitution too, when asked', () => {
    assert.deepEqual([`bash -c 'D=/x; echo "$(cat $D/a)"'`, `eval 'D=/x; echo "$(cat $D/a)"'`, 'echo "$(D=/x; echo "$(cat $D/a)")"'].map((line) => readBy(line, true)),
      [['cat', '/x/a'], ['cat', '/x/a'], ['cat', '/x/a']]);
  });

  void it('leaves a variable the line sets only later as it stands before a substitution, when asked to fill', () => {
    assert.deepEqual(inFolders('cat $D/a; D=/x; echo "$(date)"', '/w', true).map(([words]) => words)[1], ['cat', '$D/a']);
  });

  void it('fills a variable in the substitution that sets it anew with what it held before, when asked', () => {
    assert.deepEqual(['D=/x; D="$(cat "$D/a")"', 'D=/x && D=/y$(cat $D/a)'].map((line) => readBy(line, true)), [['cat', '/x/a'], ['cat', '/x/a']]);
  });

  void it('runs a substitution inside another one from a quoted folder the line moved to', () => {
    assert.equal(folders('cd "/x" && y="$(echo "$(touch "a (b)")")"')[0], 'touch a (b) @ /x');
    assert.equal(folders('y=$(cd /x && echo "$(touch "a (b)")")')[0], 'touch a (b) @ /x');
  });
});

void describe('inlineCode', () => {
  void it('joins the code of every -c, -e and heredoc, and leaves out an option with nothing after it', () => {
    assert.equal(inlineCode(['-c', 'a()', 'x.py', '<<', 'b()', '-e']), 'a() b()');
  });
});

void describe('writtenFiles', () => {
  void it('names the targets of > and >>, joined to them or apart, and the files tee is given', () => {
    assert.deepEqual(writtenFiles(['echo', 'x', '>', 'a', '>>', 'b', '>c']), ['a', 'b', 'c']);
    assert.deepEqual(writtenFiles(['tee', '-a', 'd']), ['d']);
  });

  void it('names the targets of 2>, >|, &> and >&', () => {
    assert.deepEqual(writtenFiles(['make', '2>a', '>|', 'b', '&>c', '>&d']), ['a', 'b', 'c', 'd']);
  });

  void it('names none for an output copied or closed, or a > with nothing after it', () => {
    assert.deepEqual(writtenFiles(['make', '2>&1', '>&-', '>']), []);
  });
});
