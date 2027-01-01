import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import './scope.ts';
import { decide, denied, HOW } from '../hooks/parallel-prod-calls.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-parallel-prod-')));
fs.writeFileSync(path.join(base, '.agent-workspace'), '');
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** Each command is refused for the way it runs calls at once. */
function refuses(title: string, how: string, commands: string[]): void {
  void describe(title, () => {
    for (const command of commands) {
      void it(`refuses ${JSON.stringify(command)}`, () => {
        assert.equal(denied(command), how);
      });
    }
  });
}

function allows(title: string, commands: string[]): void {
  void describe(title, () => {
    for (const command of commands) {
      void it(`allows ${JSON.stringify(command)}`, () => {
        assert.equal(denied(command), null);
      });
    }
  });
}

const API = 'https://flows.example.com/api/v1/executions';

refuses('150 reads by id, six at a time', HOW.xargs, [`K=$(cat key); curl -s -H "X-API-KEY: $K" "${API}?limit=250" | jq -r '.data[].id' | head -150 | `
  + `xargs -I{} -P6 sh -c 'curl -s -H "X-API-KEY: '"$K"'" "${API}/{}?includeData=true" | jq -r .id 2>/dev/null || echo "{} unreadable"'`]);

allows('a single read whose & sits inside its quoted address', [`K=$(cat key); cd /tmp && curl -s -H "X-API-KEY: $K" "${API}?limit=250&includeData=true" > main.json; `
  + `jq -r '.data[] | [.id, (.error.message // empty | .[0:120])] | @tsv' main.json | awk -F'\\t' '$2!=""' | head -20; echo done`]);

refuses('xargs running more than one process, in every spelling', HOW.xargs, [`xargs -P 4 -I{} curl ${API}/{} < ids`,
  `xargs -P0 -I{} curl ${API}/{} < ids`, `xargs --max-procs=4 -I{} curl ${API}/{} < ids`,
  `xargs --max-procs 4 -I{} curl ${API}/{} < ids`, `echo ${API}/1 | xargs --max-args 1 -P 4 curl`, `xargs -tP4 -I{} curl ${API}/{} < ids`, `echo ${API}/1 | xargs -n 1 -P 4 curl`,
  `xargs -P "$N" -I{} curl ${API}/{} < ids`, `sudo xargs -P4 -I{} curl ${API}/{} < ids`,
  `bash -c 'xargs -P4 -I{} curl ${API}/{} < ids'`]);

allows('xargs with no command, which runs echo', [`echo ${API} | xargs -P`, `echo ${API} | xargs --max-procs`]);

refuses('GNU parallel with no command, which runs each input as one', HOW.parallel, [
  `parallel ::: "curl -s ${API}/1" "curl -s ${API}/2"`, `parallel -j4 ::: "curl -s ${API}/1"`,
  `printf '%s\\n' "curl -s ${API}/1" "curl -s ${API}/2" | parallel`, `grep ${API} cmds | parallel :::: -`,
  `parallel ::: "grep -c x a" :::: cmds # ${API}`.replace(' # ', ' ')]);

allows('GNU parallel running local inputs as commands', ["parallel ::: 'grep -c prod-box a' 'grep -c prod-box b'",
  "parallel ::: 'grep -c prod-box a' :::+ 'grep -c prod-box b'"]);

refuses('a case with more than one item, or a pattern in parentheses or on a line of its own, sent to the background beside a prod read',
  HOW.background, ['case $x in a|b) grep -l flows.example.com f;; esac & wait',
    "case $x in (a) grep -l flows.example.com f;; esac & wait", 'case $x in\n  a) grep -l flows.example.com f;;\nesac & wait']);

refuses('a subshell, group, if or case sent to the background, and & inside a shell string, eval or ssh to a prod host',
  HOW.background, [`(curl -s ${API}/1; jq . f) & curl -s ${API}/2; wait`, `(curl -s ${API}/1; sleep 1) & curl -s ${API}/2; wait`,
    `{ curl -s ${API}/1; sleep 1; } & curl -s ${API}/2; wait`, `if true; then curl -s ${API}/1; fi & wait`,
    `case x in x) curl -s ${API}/1;; esac & wait`, `bash -c 'curl -s ${API}/1 & curl -s ${API}/2 & wait'`,
    `eval "curl -s ${API}/1 & curl -s ${API}/2"`, "ssh prod-box 'docker logs a & docker logs b & wait'",
    `x=$(date); (y=$(date); curl -s ${API}/1) & wait`, `(echo $(date); curl -s ${API}/1; true) & wait`,
    `{ echo }; curl -s ${API}/1; } & curl -s ${API}/2`, `{ echo if; curl -s ${API}/1; } & wait`,
    `case $x in a) { curl -s ${API}/1; } & ;; esac`, `for x in "$(curl -s ${API}/ids)"; do echo $x; done & curl -s ${API}/2; wait`,
    `for x in \`curl -s ${API}/ids\`; do echo $x; done & curl -s ${API}/2; wait`,
    `case "$(curl -s ${API}/1)" in a) echo;; esac & curl -s ${API}/2; wait`, '(scripts/read-db.sh) & scripts/read-db.sh',
    '(jq . f; scripts/read-db.sh)& scripts/read-db.sh q', 'ssh prod-box docker logs a \\& docker logs b',
    `eval curl -s ${API}/1 \\& curl -s ${API}/2`, "ssh prod-box docker logs a '&' docker logs b",
    `eval curl -s ${API}/1 "&" curl -s ${API}/2`, '(ls in\nscripts/read-db.sh) & scripts/read-db.sh',
    `cd /tmp; eval curl -s ${API}/1 '&' curl -s ${API}/2`, '(grep -c case notes && scripts/read-db.sh) & scripts/read-db.sh',
    'ssh prod-box "docker logs $(cat name) & curl -s localhost:5678/x"', `eval "curl -s ${API}/$(echo 1) & curl -s ${API}/2"`,
    `bash -c "curl -s ${API}/$(echo 1) & curl -s ${API}/2"`, "x=$(ssh prod-box 'docker logs a & docker logs b')",
    `(eval curl -s ${API}/1 '&' curl -s ${API}/2)`, `(cd /tmp) && eval curl -s ${API}/1 '&' curl -s ${API}/2`,
    `eval curl -s ${API}/$(echo 1) '&' curl -s ${API}/2`, '(echo case x in &&scripts/read-db.sh) & scripts/read-db.sh',
    '(echo case x in |scripts/read-db.sh) & scripts/read-db.sh', `eval "curl -s ${API}/$((1+1)) & curl -s ${API}/2"`,
    `case $x in a) eval curl -s ${API}/1 '&' curl -s ${API}/2;; esac`,
    "case $x in a) ssh prod-box 'docker logs a & docker logs b';; esac",
    `f() { eval curl -s ${API}/1 '&' curl -s ${API}/2; }; f`, `cd /tmp;eval curl -s ${API}/1 '&' curl -s ${API}/2`,
    '(echo case x in a|scripts/read-db.sh) & scripts/read-db.sh', `case $x in sh ) eval curl -s ${API}/1 '&' curl -s ${API}/2;; esac`,
    "exec -a ssh bash -c 'scripts/read-db.sh & scripts/read-db.sh'",
    `echo '$((' ; bash -c "echo '))' & curl -s ${API}/1 & curl -s ${API}/2"`,
    `echo '$((' ; eval "echo '))' & curl -s ${API}/1 & curl -s ${API}/2"`,
    `echo '$((' ; ssh prod-box "echo '))' & docker logs a & docker logs b"`,
    `echo "\\$((" ; bash -c 'echo "))" & curl -s ${API}/1 & curl -s ${API}/2'`,
    `for p in 1 2 3; do curl -s "${API}?cursor=$((p*50))" & done; wait`,
    `curl -s "${API}/$((page+1))" & curl -s ${API}/2; wait`]);

refuses('xargs -P with a substitution for its count', HOW.xargs, [`xargs -P $((2+2)) -I{} curl -s ${API}/{} < ids`,
  `xargs -P$((2+2)) -I{} curl -s ${API}/{} < ids`, `xargs -P $(nproc) -I{} curl -s ${API}/{} < ids`]);

refuses('& inside backticks, a heredoc a shell or an ssh to a prod host runs, and a coprocess', HOW.background, [
  `echo \`curl -s ${API}/1 &\``, `{ echo \`date\`; curl -s ${API}/1; } & curl -s ${API}/2; wait`,
  `sh <<EOF\ncurl -s ${API}/1 &\nwait\nEOF`, `bash <<'EOF'\nfor p in 1 2; do curl -s "${API}/$p" & done; wait\nEOF`,
  'ssh prod-box <<EOF\ndocker logs a & docker logs b\nEOF', `coproc curl -s ${API}/1`,
  `{ echo \\\`; curl -s ${API}/1; } & curl -s ${API}/2; wait`]);

allows('a local tool given a substitution, backticks, a heredoc or a coprocess beside a prod read', [
  'xargs -P $(nproc) grep -l flows.example.com < files', `cat \`ls\` & curl -s ${API}/healthz; wait`,
  'coproc grep -l flows.example.com f', `bash <<EOF\ncurl -s ${API}/healthz\nEOF`, 'ssh prod-box <<EOF\ndocker ps\nEOF',
  'ssh prod-box cat <<EOF\nx & y\nEOF', "ssh prod-box 'cat > f' <<EOF\nx & y\nEOF", 'ssh prod-box tee f <<EOF\nx & y\nEOF',
  "ssh prod-box sh -c 'cat > f' <<EOF\nx & y\nEOF"]);

refuses('a heredoc a shell on a prod host runs', HOW.background, ["ssh prod-box 'bash -s' <<EOF\ndocker logs a & docker logs b\nEOF",
  'ssh prod-box bash <<EOF\ndocker logs a & docker logs b\nEOF']);

void describe('a line of many eval or ssh words', () => {
  void it('is read in time, since each passes on every word after it', () => {
    const started = performance.now();
    assert.equal(denied(`${'eval '.repeat(20)}curl -s ${API}/1`), null);
    assert.equal(denied(`${'ssh prod-box '.repeat(20)}docker ps`), null);
    assert.ok(performance.now() - started < 1000);
  });
});

refuses('GNU parallel with no command reading its inputs from a file', HOW.parallel, [`echo ${API}/1 | parallel :::: cat`]);

allows('a local group, loop or if sent to the background beside a prod read, and plain or local work on a prod host', [
  `curl -s ${API}/healthz; { npm run dev; } & wait`, `curl -s ${API}/healthz; for f in *.png; do optipng $f; done & wait`,
  `curl -s ${API}/healthz; while true; do date; sleep 1; done & wait`, 'for f in a b; do grep -l flows.example.com $f; done & wait',
  'if grep -q flows.example.com f; then echo y; fi & wait', 'case $x in a) grep -l flows.example.com f;; esac & wait',
  `n="$((2*60))"; ssh prod-box "docker logs --since \${n}m app" > logs.txt; sleep 5 & wait`,
  "ssh prod-box 'grep x f & wait'", 'ssh prod-box docker ps', 'ssh prod-box', 'bash -c',
  `ssh dev-box 'curl -s a & curl -s b'; curl -s ${API}/healthz`,
  `for f in $(ls *.json); do jq . $f; done & curl -s ${API}/healthz; wait`, `bash -c 'curl -s ${API}/1?a=1\\&b=2'`,
  `eval "curl -s '${API}/1?a=1\\&b=2'"`, `eval 'curl -s ${API}/1?a=1\\&b=2'`, `eval "curl -s ${API}/1?a=1\\&b=2"`,
  "ssh prod-box curl -s 'localhost:5678/x?a=1\\&b=2'", 'ssh prod-box "curl -s localhost:5678/x?a=1\\&b=2"',
  'ssh prod-box "docker logs \\"$name\\" 2>&1 | tail -5"', 'ssh prod-box "docker logs $(cat name)"; curl -s localhost:5678/x & wait',
  'ssh prod-box "curl -s \\"localhost:5678/x?a=1&b=2\\""']);

allows('a local command run in parallel that only names a prod host', ['git ls-files | xargs -P4 grep -l flows.example.com',
  "rg -l 'app.example.com' | xargs -P8 -n1 wc -l", "xargs -P4 sh -c 'grep -c prod-box \"$1\"' _ < files",
  'parallel grep -l cms.example.com ::: a b', 'parallel -j 4 grep -l cms.example.com ::: a b', 'npm view stripe version & wait',
  "xargs -P4 -I{} grep -c 'curl https://flows.example.com' {} < files"]);

refuses('a call through a shell string', HOW.xargs, [`xargs -P4 -I{} bash -lc 'curl ${API}/{}' < ids`,
  `xargs -P4 -I{} sudo ssh prod-box docker logs {} < names`]);

refuses('anything but a local tool run in parallel in a pipeline that names prod', HOW.xargs, [`echo ${API} | xargs -P4 sh`,
  `echo ${API} | xargs -P4 sh -c`, `echo ${API} | xargs -P4 -I{} python3 -c 'echo {}'`,
  "xargs -P4 -I{} sh scripts/read-db.sh db 'select {}' < ids", `xargs -P4 -I{} python3 fetch.py ${API}/{} < ids`,
  `xargs -P4 -I{} node fetch.js ${API}/{} < ids`, `xargs -P4 -I{} sh -c 'grep x {} | curl -d @- ${API}' < files`]);

refuses("GNU parallel's command as one quoted word", HOW.parallel, [`parallel 'curl -s ${API}/{}' ::: 1 2 3`,
  "parallel -j4 'ssh prod-box docker logs {}' ::: a b", `parallel --delay 1 curl ${API}/{} ::: 1 2`]);

allows('xargs running one process at a time', [`echo ${API}/1 | xargs --max-args 1 --no-run-if-empty -P1 curl`, `xargs -I{} curl ${API}/{} < ids`, `xargs -P1 -I{} curl ${API}/{} < ids`,
  `xargs -P 1 -I{} curl ${API}/{} < ids`, `xargs --max-procs 1 -I{} curl ${API}/{} < ids`, `xargs --max-procs=1 -I{} curl ${API}/{} < ids`,
  "xargs -n1 grep -P 'flows.example.com' < files", "xargs -I {} grep -P4 'flows.example.com' {} < files"]);

refuses('GNU parallel with more than one job, its default', HOW.parallel, [`parallel curl ${API}/{} ::: 1 2 3`,
  `parallel -j 4 curl ${API}/{} ::: 1 2 3`, `parallel --jobs=4 curl ${API}/{} ::: 1 2 3`]);

allows('GNU parallel with one job', [`parallel -j1 curl ${API}/{} ::: 1 2 3`, `parallel --jobs 1 curl ${API}/{} ::: 1 2 3`]);

refuses("curl's own parallel transfers", HOW.curl, [`curl --parallel ${API}/1 ${API}/2`, `curl -sZ ${API}/1 ${API}/2`]);

refuses('calls sent to the background', HOW.background, [`for i in 1 2 3; do curl ${API}/$i & done; wait`,
  `curl ${API}/1 & curl ${API}/2`]);

allows('& in an and-list, a redirect or an escaped query string', [`curl ${API}/1 2>&1 | head && curl ${API}/2 &> out`,
  `curl ${API}/1 |& head`, String.raw`curl -s ${API}?workflowId=x\&limit=5`]);

refuses('a call sent to the background through a shell string, beside a redirect, or by the Stripe CLI', HOW.background, [
  `sh -c 'curl ${API}/1' & wait`, `curl ${API}/1 2>&1 & wait`, 'stripe customers list & stripe charges list',
  `x=1; curl ${API}/1 & wait`]);

allows('a local job sent to the background beside one prod read', [`npm run dev & sleep 5; curl -s ${API}/healthz`,
  'grep -l flows.example.com f 2>&1 & wait', `grep x f & curl -s ${API}/1; wait`,
  'for f in a b; do grep -l flows.example.com $f; done 2>&1 & wait', '{ grep -l flows.example.com a; } > out.txt 2>&1 & wait']);

refuses('a whole pipeline, and-list, group or loop sent to the background, which bash runs as one job', HOW.background, [
  `curl -s ${API}/1 | jq .data & curl -s ${API}/2 | jq .data & wait`, `for i in 1 2 3; do curl -s ${API}/$i | jq .id & done; wait`,
  'ssh prod-box docker logs a | tail -5 & ssh prod-box docker logs b | tail -5 & wait',
  'stripe customers list | jq . & stripe charges list', `{ curl -s ${API}/1; } & curl -s ${API}/2; wait`,
  `curl -s ${API}/1 && grep x f & curl -s ${API}/2; wait`, `U=${API}; curl -s $U/1 & curl -s $U/2 & wait`]);

allows('local work run in parallel beside a plain prod read', [
  `curl -s ${API}/healthz; git ls-files '*.ts' | xargs -P4 npx prettier --check`,
  `curl -s ${API}/healthz; find . -name '*.png' | xargs -P8 -n1 optipng`,
  "parallel -j4 sh -c 'grep -l flows.example.com $1' _ ::: a b", 'parallel -N 1 grep -l flows.example.com ::: a b',
  "parallel 'grep -c prod-box' ::: a b", "parallel 'grep -c prod-box' :::: files",
  `curl -s ${API}/healthz && git ls-files | xargs -P4 npx prettier --check`, `D=build; curl -s ${API}/healthz; npm run dev -- --dir $D & wait`]);

refuses('each prod and vendor service', HOW.xargs, ['xargs -P4 -I{} ssh prod-box docker logs {} < names',
  'xargs -P4 -I{} ssh host1.example.com docker logs {} < names',
  'xargs -P4 -I{} ssh root@192.0.2.10 docker logs {} < names', 'xargs -P4 -I{} ssh prod-box-2 docker logs {} < names',
  'xargs -P4 -I{} curl https://app.example.com/api/v1/contacts/{} < ids', 'xargs -P4 -I{} curl https://cms.example.com/api/x/{} < ids',
  'xargs -P4 -I{} curl https://example.com/{} < paths', "xargs -P4 -I{} scripts/read-db.sh db 'select {}' < ids",
  'xargs -P4 -I{} aws ssm send-command --document-name prod-read --parameters {} < p',
  'xargs -P4 -I{} curl https://api.openai.com/v1/{} < p', 'xargs -P4 -I{} curl https://api.anthropic.com/v1/{} < p',
  'xargs -P4 -I{} curl https://api.stripe.com/v1/customers/{} < ids', 'xargs -P4 -I{} stripe customers retrieve {} < ids']);

allows('parallel calls to dev, test and local services, and names that are no host', [
  'xargs -P4 -I{} curl https://dev-flows.example.com/api/v1/executions/{} < ids',
  'xargs -P4 -I{} curl https://flows.acme.dev/api/v1/executions/{} < ids',
  'xargs -P4 -I{} curl https://test.example.com/{} < ids', 'xargs -P8 -I{} curl -s https://dev.example.com/pages/{} < ids',
  'xargs -P4 -I{} curl https://dev-2.example.com/{} < ids', 'xargs -P4 -I{} curl http://localhost:5678/api/v1/executions/{} < ids',
  'xargs -P4 -I{} mail-read --to team@example.com {} < ids', 'xargs -P4 -I{} grep -l pipestripe {} < files']);

const scripts = path.join(base, 'scripts');
const repository = path.join(base, 'repository');
for (const folder of [scripts, repository]) fs.mkdirSync(folder);
spawnSync('git', ['init', '-q', repository]);

/** Writes a script and gives its path. */
function script(file: string, code: string, folder = scripts): string {
  const full = path.join(folder, file);
  fs.writeFileSync(full, code);
  return full;
}

/** How decide says a line runs its calls at once, or null when it lets the line run. */
function how(command: string, cwd = base): string | null {
  const reason = decide({ tool_name: 'Bash', tool_input: { command }, cwd })?.hookSpecificOutput.permissionDecisionReason;
  return reason === undefined ? null : Object.values(HOW).find((way) => reason.includes(way)) ?? 'another way';
}

const AT_ONCE = `await Promise.all(ids.map((id) => fetch(\`${API}/\${id}\`)));`;
const IN_TURN = `for (const id of ids) await fetch(\`${API}/\${id}\`);`;
const reads = script('reads.mts', AT_ONCE);
const inTurn = script('in-turn.mts', IN_TURN);

/** Each line is refused, or runs, for the code it runs. */
function code(title: string, expected: string | null, lines: string[]): void {
  void describe(title, () => {
    for (const line of lines) {
      void it(`${expected === null ? 'allows' : 'refuses'} ${JSON.stringify(line.replaceAll(base, ''))}`, () => {
        assert.equal(how(line), expected);
      });
    }
  });
}

code('a script that reads prod several at a time', HOW.script, [`node ${reads}`, `cd ${scripts} && node reads.mts`,
  `D=${scripts}; node $D/reads.mts`, `npx tsx ${reads} --all`, `time-limit.sh 60 node --env-file .env ${reads}`, `K=1 ${reads}`]);

code('code on the line that reads prod several at a time', HOW.script, [`node -e '${AT_ONCE}'`, `node --input-type=module --eval '${AT_ONCE}'`,
  `node - <<'EOF'\n${AT_ONCE}\nEOF`]);

code('each way code sends calls at once', HOW.script, [
  `node ${script('settled.mjs', AT_ONCE.replace('all', 'allSettled'))}`,
  `node ${script('each.cjs', `ids.forEach(async (id) => { await fetch('${API}/' + id); });`)}`,
  `python3 ${script('gather.py', `await asyncio.gather(*[get("${API}/" + i) for i in ids])`)}`,
  `browser-python ${script('pool.py', `with ThreadPoolExecutor(8) as pool: pool.map(get, ["${API}/1", "${API}/2"])`)}`]);

code("each way code loads a vendor's SDK", HOW.script, ["import Stripe from 'stripe';", "const Stripe = require('stripe');",
  "import OpenAI from 'openai';", "import Anthropic from '@anthropic-ai/sdk';", 'import anthropic', "const sdk = await import('openai');"]
  .map((load, k) => `node ${script(`sdk-${String(k)}.mts`, `${load}\nawait Promise.all(ids.map(read));`)}`));

const given = script('given.mts', 'await Promise.all(ids.map(read));');
const READS_INPUT = 'await Promise.all(urls.map((url) => fetch(url)));';
code('code given the prod host on the line', HOW.script, [`HOST=${API} node ${given}`, `A=${API}; node ${given} $A`,
  `export HOST=${API}; node ${given}`, `A=${API}; export A; node ${given}`, `A=${API}; export HOST=$A/1; node ${given}`,
  `printf '%s\\n' ${API}/1 ${API}/2 | node -e '${READS_INPUT}'`, `A=${API}; D=${scripts}; echo $A/1 | sort | node $D/given.mts`,
  `curl -s ${API} | jq -r '.data[] | "${API}/" + .id' | node ${given}`, `seq 1 50 | sed 's|^|${API}/|' | node ${given}`,
  `awk '{print "${API}/" $1}' ids | node ${given}`, `if true; then export A=${API}; fi; node ${given}`, `{ echo ${API}/1; } | node ${given}`,
  `cat <<'EOF' | node ${given}\n${API}/1\nEOF`, `echo ${API}/1 | while read url; do date; node ${given} "$url"; done`]);

code('a shell script that reads prod several at a time', HOW.script, [`bash ${script('reads.sh', `xargs -P4 -I{} curl ${API}/{} < ids`)}`]);

code('code that reads prod one at a time, or reads no prod service at once', null, [`node ${inTurn}`, `node -e '${IN_TURN}'`,
  `node ${script('local.mts', "await Promise.all(files.map(read)); import { bill } from './stripe.ts';")}`,
  `node ${script('time-limit.mts', `await Promise.race([fetch('${API}/1'), late]);`)}`,
  `bash ${script('in-turn.sh', `curl ${API}/1; curl ${API}/2`)}`]);

code('a line that only works on such a script, runs it as a test, or names none that is there', null, [`cat ${reads}`, `node --test ${reads}`,
  `npx eslint ${reads}`, 'node missing.mts', 'node folder.mts', 'echo done']);
fs.mkdirSync(path.join(base, 'folder.mts'));

const readsShell = script('reads-at-once.sh', `xargs -P4 -I{} curl ${API}/{} < ids`);
const readsPython = script('reads.py', `await asyncio.gather(*[get("${API}/" + i) for i in ids])`);

script('in-own-folder.sh', 'cd "$(dirname "$0")" && node reads.mts');
code('a script run through another command', HOW.script, [`bash time-limit.sh 60 node ${reads}`,
  `env K=1 ${reads}`, `timeout -k 5 60s ${reads}`, `nohup ${readsShell}`, `source ${readsShell}`, `. ${readsShell}`, `uv run ${readsPython}`,
  `npx jiti ${reads}`, `if true; then ${reads}; fi`, `bash ${script('runs-reads.sh', `cd ${scripts}\nnode reads.mts`)}`,
  `node --import ${inTurn} ${reads}`, `node --import=${inTurn} ${reads}`, `npx tsx --require=${inTurn} ${reads}`,
  `bun --preload ${inTurn} ${reads}`, `uv run --with pytest ${readsPython}`, `uv run --group test ${readsPython}`, `uv run -n ${readsPython}`,
  `uv run --group ruff ${readsPython}`, `uv run -w pytest ${readsPython}`, `uv run --no-group ruff ${readsPython}`, `uv run --extra mypy ${readsPython}`, `uv run --package black ${readsPython}`,
  `uv run bash ${readsShell}`, `uv run timeout 60 python ${readsPython}`, `uv run --index-url https://pypi.org/simple ${readsPython}`,
  `uv run python ${readsPython}`, `uv run coverage run ${readsPython}`, `deno run --check ${reads}`, `deno run -c deno.json ${reads}`, `bun -c bunfig.toml ${reads}`, `python3 -m cProfile ${readsPython}`, `python3 -m pdb -c continue ${readsPython}`, `uv run python -m pdb -c continue ${readsPython}`,
  `time-limit.sh 60 bash -c 'node ${reads}'`, `time-limit.sh 60 bash -lc 'cd ${scripts} && node reads.mts'`,
  `bash ${scripts}/in-own-folder.sh`, `bash ${script('beside.sh', 'node "$(dirname "${BASH_SOURCE[0]}")/reads.mts"')}`]);

code('a script given by its name alone to a shell script, which may only work on it', null, [`time-limit.sh 60 ${reads}`,
  `${script('format.sh', 'npx prettier --write "$1"')} ${reads}`, `bash ${scripts}/format.sh ${reads}`]);

code('a script the line writes before it runs it', HOW.script, [
  `cat > ${scripts}/written.mts <<'EOF'\n${AT_ONCE}\nEOF\nnode ${scripts}/written.mts`,
  `cd ${scripts} && tee over.mts <<'EOF'\n${AT_ONCE}\nEOF\nnode over.mts`,
  `cd ${scripts}\ncat > late.mts <<'EOF'\n${AT_ONCE}\nEOF\ncat > late.sh <<'EOF'\nnode late.mts\nEOF\nbash late.sh`]);
script('over.mts', IN_TURN);

code('more ways code sends calls at once', HOW.script, [
  `node ${script('any.mts', AT_ONCE.replace('all', 'any'))}`,
  `node ${script('plain-each.mts', `ids.forEach((id) => fetch('${API}/' + id));`)}`,
  `node ${script('braces-each.mts', `ids.forEach((id) => { console.log('id)'); fetch('${API}/' + id); });`)}`,
  `node ${script('function-each.mts', `ids.forEach(function (id) {\n  fetch('${API}/' + id)\n})`)}`,
  `node ${script('unclosed-each.mts', `ids.forEach((id) => fetch('${API}/' + id)`)}`,
  `python3 ${script('processes.py', `with ProcessPoolExecutor(8) as pool: pool.map(get, ["${API}/1"])`)}`,
  `python3 ${script('multi.py', `from multiprocessing import Pool\nPool(8).map(get, ["${API}/1"])`)}`,
  `python3 ${script('threads.py', `for i in ids: threading.Thread(target=get, args=("${API}/" + i,)).start()`)}`,
  `node --eval='${AT_ONCE}'`]);

code('a script that reads prod once after a forEach that calls nothing', null, [
  `node ${script('then-reads.mts', `files.forEach((file) => read(file))\nconst found = await fetch('${API}/1')`)}`]);

code('a line that checks such a script, hands it to a tool or writes of it', null, [`node --check ${reads}`, `node -c ${reads}`,
  `bash -n ${readsShell}`, `uv run pytest ${readsPython}`, `uv run ruff check ${readsPython}`, `uv run --group dev isort ${readsPython}`,
  `uv add --script ${readsPython} httpx`, `uv remove --script ${readsPython} httpx`, `uv lock --script ${readsPython}`, `python3 -m pytest -m trace ${readsPython}`,
  `python3 -m coverage run -m pytest ${readsPython}`, `uv run pre-commit run --files ${readsPython}`, `uv run python -m mypy ${readsPython}`, `uv run python -c 'print(1)' ${readsPython}`,
  `deno check ${reads}`, `bun test ${reads}`, `python3 -c 'print(1)' ${readsPython}`, `python3 -m pytest ${readsPython}`, `node ${script('eslint.js', 'lint();')} ${reads}`, `node --import ${reads} ${inTurn}`,
  `gh issue create --body-file - <<'EOF'\n${AT_ONCE}\nEOF`, `cat > ${scripts}/kept.mts <<'EOF'\n${AT_ONCE}\nEOF`]);

code('a prod read beside a script that reads local files at once', null, [
  `curl -s ${API}/1 -o a.json; node ${script('summary.mts', 'await Promise.all(files.map(read));')}`,
  `A=${API}; curl -s "$A/1" -o a.json; node ${scripts}/summary.mts`,
  `{ curl -s ${API}/1 | jq . > a.json; node ${scripts}/summary.mts; }`,
  `curl -s ${API}/1 | jq . > a.json && node ${scripts}/summary.mts`, `curl -s ${API}/1 | node ${scripts}/summary.mts`,
  `grep -rl ${API} src | node ${scripts}/summary.mts`]);

// A chain of shell scripts, each running the next, whose last one runs a script that reads prod at once.
const chain = (links: number): string => {
  let last = `node ${reads}`;
  for (let k = 0; k < links; k += 1) last = `bash ${script(`chain-${String(links)}-${String(k)}.sh`, last)}`;
  return last;
};
code('a script run three shell scripts deep', HOW.script, [chain(3)]);
code('a script run deeper than the hook reads', null, [chain(4)]);

/** Writes a script in the repository and commits it. */
function commit(file: string, code: string): string {
  const full = script(file, code, repository);
  spawnSync('git', ['-C', repository, 'add', file]);
  spawnSync('git', ['-C', repository, '-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'core.hooksPath=/dev/null',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x']);
  return full;
}

void describe('a script in a repository', () => {
  void it('runs once git has it in a commit', () => {
    assert.equal(how(`node ${commit('committed.mts', AT_ONCE)}`), null);
  });

  void it('runs through a link to it', () => {
    const link = path.join(base, 'link.mts');
    fs.symlinkSync(commit('linked.mts', AT_ONCE), link);
    assert.equal(how(`node ${link}`), null);
  });

  void it('runs when a committed shell script writes it', () => {
    const writes = `cat > ${repository}/gen.mts <<'EOF'\n${AT_ONCE}\nEOF\nnode ${repository}/gen.mts`;
    assert.equal(how(`bash ${commit('writes.sh', writes)}`), null);
  });

  void it('is refused once it differs from the commit', () => {
    const file = commit('edited.mts', IN_TURN);
    script('edited.mts', AT_ONCE, repository);
    assert.equal(how(`node ${file}`), HOW.script);
  });

  void it('runs when it is a committed shell script that reads at once itself', () => {
    assert.equal(how(`bash ${commit('own.sh', `xargs -P4 -I{} curl ${API}/{} < ids\nnode -e '${AT_ONCE}'`)}`), null);
  });

  void it('is refused when a committed shell script runs it uncommitted', () => {
    script('uncommitted.mts', AT_ONCE, repository);
    assert.equal(how(`bash ${commit('runs.sh', `cd ${repository} && node uncommitted.mts`)}`), HOW.script);
  });

  void it('is refused while it is only added', () => {
    const file = script('added.mts', AT_ONCE, repository);
    spawnSync('git', ['-C', repository, 'add', 'added.mts']);
    assert.equal(how(`node ${file}`), HOW.script);
  });

  void it('is refused when the line writes over it first', () => {
    const file = script('committed.mts', AT_ONCE, repository);
    assert.equal(how(`cat > ${file} <<'EOF'\n${AT_ONCE}\nEOF\nnode ${file}`), HOW.script);
  });
});

void describe('the hook as a command', () => {
  void it('prints the deny for a refused call', () => {
    const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: `xargs -P4 -I{} curl ${API}/{} < ids` }, cwd: base });
    const hook = fileURLToPath(new URL('../hooks/parallel-prod-calls.ts', import.meta.url));
    assert.match(spawnSync('node', [hook], { input, encoding: 'utf8' }).stdout, /"permissionDecision":"deny"/u);
  });
});

void describe('decide', () => {
  void it('denies a parallel prod call, quoting it and saying how to read instead', () => {
    const command = `xargs -P4 -I{} curl ${API}/{} < ids`;
    const reason = decide({ tool_name: 'Bash', tool_input: { command }, cwd: base })?.hookSpecificOutput.permissionDecisionReason ?? '';
    assert.ok(reason.includes(`denied \`${command}\`: it calls a prod or vendor service ${HOW.xargs}.`));
    assert.match(reason, /one at a time, in the smallest piece/u);
  });

  void it("reads a script from the hook's own folder when the call names none", () => {
    script('own-folder.mts', AT_ONCE);
    const from = process.cwd();
    process.chdir(base);
    try {
      assert.notEqual(decide({ tool_name: 'Bash', tool_input: { command: 'node scripts/own-folder.mts' } }), null);
    } finally {
      process.chdir(from);
    }
  });

  void it('gives no decision for another tool, an allowed command or a call outside an acme workspace', () => {
    const command = `xargs -P4 -I{} curl ${API}/{} < ids`;
    assert.deepEqual([decide({ tool_name: 'Read', tool_input: { command }, cwd: base }),
      decide({ tool_name: 'Bash', tool_input: { command: `curl ${API}/1` }, cwd: base }),
      decide({ tool_name: 'Bash', tool_input: { command }, cwd: os.tmpdir() }), decide({ tool_name: 'Bash', cwd: base })],
    [null, null, null, null]);
  });
});
