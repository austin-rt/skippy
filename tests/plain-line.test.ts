import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FILLED, LOOSE, plainCommands } from '../hooks/plain-line.ts';

/** The lines of a list that are read, where every one of them should be refused. */
const readAnyway = (lines: string[]): string[] => lines.filter((line) => plainCommands(line) !== null);

/** The first word of each command read. */
const names = (line: string): string[] | undefined => plainCommands(line)?.flatMap((words) => words.slice(0, 1));

void describe('a shell line in plain forms', () => {
  void it('is read as its words, apart at spaces and tabs', () => {
    assert.deepEqual(plainCommands(' gh  pr\tcreate '), [['gh', 'pr', 'create']]);
  });

  void it('is read as its commands, apart at each operator and line break', () => {
    assert.deepEqual(plainCommands('a && b || c; d | e\nf'), [['a'], ['b'], ['c'], ['d'], ['e'], ['f']]);
  });

  void it('has no command when it is empty', () => {
    assert.deepEqual(plainCommands(''), []);
  });

  void it('keeps what quotes hold as one word, joined to what touches them', () => {
    assert.deepEqual(plainCommands(`a 'b "c"; d' "e 'f' > g" h"i j"'k'`), [['a', 'b "c"; d', "e 'f' > g", 'hi jk']]);
  });

  void it('keeps an empty word', () => {
    assert.deepEqual(plainCommands('a ""'), [['a', '']]);
  });

  void it('drops a backslash in double quotes only before what it escapes there', () => {
    assert.deepEqual(plainCommands(String.raw`a "\"\\\$\`" "b\nc"`), [['a', '"\\$`', String.raw`b\nc`]]);
  });

  void it('goes on after a backslash at a line\'s end', () => {
    assert.deepEqual(plainCommands('a \\\n  b\\\n c'), [['a', 'b', 'c']]);
  });

  void it('joins what a backslash at a line\'s end splits inside double quotes', () => {
    assert.deepEqual(plainCommands('a "b\\\nc"'), [['a', 'bc']]);
  });

  void it('leaves a name in braces and a # inside a word as they are', () => {
    assert.deepEqual(plainCommands('a repos/{owner}/{repo} @{u} b#c'), [['a', 'repos/{owner}/{repo}', '@{u}', 'b#c']]);
  });

  void it('marks what a variable fills in inside double quotes', () => {
    assert.deepEqual(plainCommands('a "b $X" "${X}c" "$?" "$1"'), [['a', `b ${FILLED}`, `${FILLED}c`, FILLED, FILLED]]);
  });

  void it('marks what a variable fills in outside them as able to be more words', () => {
    assert.deepEqual(plainCommands('a -t$X'), [['a', `-t${LOOSE}`]]);
  });

  void it('marks a ~ or an = that starts a word, and no other', () => {
    assert.deepEqual(plainCommands('a ~/b =c d=~'), [['a', `${FILLED}/b`, `${FILLED}c`, 'd=~']]);
  });

  void it('holds the commands of a substitution, quoted or not', () => {
    assert.deepEqual(names('a "$(b "$(c)")" $(d | e)'), ['c', 'b', 'd', 'e', 'a']);
  });

  void it('leaves out where each command writes', () => {
    assert.deepEqual(plainCommands('a >f b 2>&1 >> "g h" c >&2 &>i d &>>j 1>k'), [['a', 'b', 'c', 'd']]);
  });

  void it('leaves out a file it writes even where the shell is set to keep it', () => {
    assert.deepEqual(plainCommands('a >|f b 2>| g'), [['a', 'b']]);
  });

  void it('leaves out the body of a heredoc, up to its end word', () => {
    assert.deepEqual(plainCommands('a <<EOF >f\ngh $X ${Y} (\nEOF\nb'), [['a'], ['b']]);
  });

  void it('leaves out any body whose end word is quoted', () => {
    assert.deepEqual(plainCommands('a <<\'EOF\'\n`gh` $(gh) \\\nEOF\nb <<"END"\n${X:-y}\nEND\nc'), [['a'], ['b'], ['c']]);
  });

  void it('leaves out the bodies of two heredocs in the order they start', () => {
    assert.deepEqual(plainCommands('a <<ONE; b <<TWO\nTWO\nONE\nc\nTWO\nd'), [['a'], ['b'], ['d']]);
  });

  void it('finds an end word behind tabs only after <<-', () => {
    assert.deepEqual(plainCommands('a <<-EOF\n\tb\n\tEOF\nc'), [['a'], ['c']]);
  });

  void it('leaves out the body of a heredoc inside a substitution', () => {
    assert.deepEqual(names('a "$(b <<\'EOF\'\nit\'s "c\nEOF\n)"; d'), ['b', 'a', 'd']);
  });
});

void describe('a shell line in any other form is not read, with', () => {
  void it('a pattern', () => {
    assert.deepEqual(readAnyway(['a *', 'a b?', 'a [b]', 'a b]']), []);
  });

  void it('a list or a group in braces', () => {
    assert.deepEqual(readAnyway(['a {b,c}', 'a {b,}', 'a {1..3}', '{ a; }', 'a }']), []);
  });

  void it('a subshell, a function or a list in parentheses', () => {
    assert.deepEqual(readAnyway(['(a)', 'a() b', 'a=(b)', 'a <(b)', 'a )']), []);
  });

  void it('a comment', () => {
    assert.deepEqual(readAnyway(['a # b', '#a', 'a\n#b']), []);
  });

  void it('backticks outside single quotes', () => {
    assert.deepEqual(readAnyway(['a `b`', 'a "`b`"']), []);
  });

  void it('a backslash outside quotes that ends no line', () => {
    assert.deepEqual(readAnyway(['a \\b', 'a b\\ c']), []);
  });

  void it('a word split over two lines', () => {
    assert.deepEqual(readAnyway(['a --dra\\\nft', 'a b\\\n\\\nc']), []);
  });

  void it('a quote left open', () => {
    assert.deepEqual(readAnyway(["a 'b", 'a "b', 'a "b\\']), []);
  });

  void it('a $ that is no plain variable or substitution', () => {
    assert.deepEqual(readAnyway(['a "$@"', 'a "$*"', "a $'b'", 'a $"b"', 'a "${X:-b}"', 'a "$((1))"', 'a "b $"']), []);
  });

  void it('a [ after a variable, which zsh may read as several words', () => {
    assert.deepEqual(readAnyway(['a "$XY[@]"', 'a "${X}[@]"', 'a "$1[@]"']), []);
  });

  void it('a variable that a backslash at a line\'s end follows, whose name or subscript goes on', () => {
    assert.deepEqual(readAnyway(['a "$X\\\nY"', 'a "$X\\\n[@]"']), []);
  });

  void it('a substitution left open', () => {
    assert.deepEqual(readAnyway(['a $(b', 'a "$(b"']), []);
  });

  void it('a command sent to the background', () => {
    assert.deepEqual(readAnyway(['a & b', 'a |& b']), []);
  });

  void it('a file or a word it reads', () => {
    assert.deepEqual(readAnyway(['a <f', 'a <<<b', 'a <>f']), []);
  });

  void it('a redirect to nowhere', () => {
    assert.deepEqual(readAnyway(['a >', 'a > && b']), []);
  });

  void it('a redirect with no command, for which zsh runs cat', () => {
    assert.deepEqual(readAnyway(['1>f <<EOF\nEOF\na', 'a; >f', '<<EOF\nEOF', 'a "$(>f)"']), []);
  });

  void it('a redirect zsh alone reads as >!', () => {
    assert.deepEqual(readAnyway(['a >! b', 'a >>! b', 'a &>! b']), []);
  });

  void it('a number the two shells may each take as part of a redirect', () => {
    assert.deepEqual(readAnyway(['a 12>f', 'a 3<<EOF\nEOF', 'a 1&>f']), []);
  });

  void it('a name in braces a shell may take as part of a redirect', () => {
    assert.deepEqual(readAnyway(['a {b}>f', 'a {b} >f', 'a {b}\\\n >f', 'a {b}']), []);
  });

  void it('a heredoc whose end word is missing, empty or partly quoted', () => {
    assert.deepEqual(readAnyway(['a <<EOF', 'a <<EOF\nb', 'a <<"EOF\nEOF', 'a <<EOF"X"\nEOF\nb\nEOFX', 'a <<\nb']), []);
  });

  void it('a body line that starts with the end word and is not it', () => {
    assert.deepEqual(readAnyway(['a <<EOF\nEOF)\nEOF', 'a <<\'EOF\'\n  EOF\nEOF']), []);
  });

  void it('an end word behind a tab with no <<- to allow it', () => {
    assert.deepEqual(readAnyway(['a <<EOF\n\tEOF']), []);
  });

  void it('a heredoc body the shell runs a command in', () => {
    assert.deepEqual(readAnyway(['$(b)', '`b`', '${X:-$(b)}', '$[1]', 'b\\'].map((body) => `a <<EOF\n${body}\nEOF`)), []);
  });

  void it('a substitution on the line a heredoc starts on', () => {
    assert.deepEqual(readAnyway(['a <<EOF "$(b)"\nEOF', 'a <<EOF "$(b\nEOF\n)"', 'a "$(b <<EOF)"\nEOF']), []);
  });
});
