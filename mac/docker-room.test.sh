#!/bin/bash
# docker-room.test.sh: shims/docker, with a stand-in docker behind it on PATH and the VM's free memory fixed. DOCKER_ROOM_WAIT
# is 0, so a call with no room gives up at once with exit 3.
here=$(cd "$(dirname "$0")" && pwd); shims=$here/../shims
t=$(mktemp -d); trap 'kill $(jobs -p) 2>/dev/null; rm -r "$t"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$3], got [$2]"; fails=$((fails + 1)); fi; }
unset HEAVY_RUN_HELD DOCKER_ROOM_HELD
export HEAVY_LOCK=$t/lock HEAVY_HELD=$t/held DOCKER_ROOM_WAIT=0 T=$t
# The real docker's stand-in logs its words, runs on until $t/stop exists for a call that says so, and knows the images in
# $t/images and the projects that are up in $t/up, where a compose start that works adds its own.
mkdir "$t/bin" "$t/app" "$t/big app" "$t/web"
# shellcheck disable=SC2016
echo '#!/bin/bash
case "$*" in
  *config*"--format json") cat "$T/config.json"; exit;;
  *"ls -q") cat "$T/up" 2>/dev/null; exit;;
  "image inspect "*) [ "${0##*/}" = docker ] && grep -qxF "$3" "$T/images"; exit;;
esac
echo "${0##*/} $*" >> "$T/ran"
case "$*" in *long*) until [ -e "$T/stop" ] || [ ! -d "$T" ]; do sleep 0.1; done;; esac
case "${STATUS:-0} $*" in
  "0 compose -p "*" "[ru]*) echo "$3" >> "$T/up";;
  "0 compose "[rsu]*) echo shop >> "$T/up";;
esac
exit "${STATUS:-0}"' > "$t/bin/docker"
cp "$t/bin/docker" "$t/bin/docker-compose"; chmod +x "$t/bin"/*
export PATH=$shims:$t/bin:$PATH
free() { export LOAD_DOCKER_VM="printf '%s\n' 8110568 $(($1 * 1024)) 9000 none"; }  # the VM's free memory, in MB
# A start looks at the record once more up to a second after its call, which must not fall in the next case.
reset() { touch "$t/stop"; wait; while pgrep -qf "$shims/docker(-compose)? "; do sleep 0.1; done; rm -rf "$t/stop" "$t/lock" "$t/lock.docker" "$t/held" "$t/held.since"; : > "$t/ran"; : > "$t/images"; : > "$t/up"; free 8000; }
call() { (cd "$t" && "$@" >/dev/null 2>"$t/err"); printf %s $?; }  # exit status, 3 for a call with no room
ran() { wc -l < "$t/ran" | tr -d ' '; }
# Starts a call that goes on until $t/stop exists, and returns once docker has it.
going() { local n; n=$(ran); (cd "$t" && exec "$@") >/dev/null 2>&1 & until [ "$(ran)" -gt "$n" ]; do sleep 0.1; done; }
# What the claims on record hold: MB, seconds left or 0, whether only while the call lives, and what follows.
claims() { local f mb until lives after; for f in "$t/lock.docker/claims"/*; do
  [ -f "$f" ] && read -r mb until lives after < "$f" && echo "$mb $((until ? (until - $(date +%s) + 5) / 10 * 10 : 0)) $lives $after"; done; }
echo 'FROM node' > "$t/app/Dockerfile"
printf 'FROM node\nENV NODE_OPTIONS="--max-old-space-size=4096 --openssl-legacy-provider"\n' | tee "$t/big app/Dockerfile" > "$t/big.Dockerfile"

reset
check "a call that starts nothing runs with no memory free, with its words as given" \
  "$(free 0; call docker exec -it db psql -c "select 1") $(cat "$t/ran")" "0 docker exec -it db psql -c select 1"
reset
check "a call that starts something gives its own exit status" "$(STATUS=7 call docker run --rm alpine)" 7

# What each call needs, one MB short of it and with exactly it, beside the 512 MB kept free.
needs() { # name, MB, call
  local name=$1 mb=$2 short; shift 2
  reset; free $((mb + 511)); short=$(call "$@")
  reset; free $((mb + 512)); check "$name" "$short $(call "$@") $(ran)" "3 0 1"
}
needs "a container needs 1 GB" 1024 docker run --rm postgres:16
needs "a container started again needs 1 GB" 1024 docker start db
needs "a container needs 1 GB by docker's long form" 1024 docker container run postgres:16
needs "a call after docker's own options is read" 1024 docker --context colima run postgres:16
needs "an image build needs 2.0 GB" 2048 docker build -t app app
for form in "image build" "builder build" "buildx build" "buildx bake"; do
  # shellcheck disable=SC2086
  needs "docker $form is an image build" 2048 docker $form app
done
needs "a build whose Dockerfile gives Node 4 GB of heap needs 4.5 GB" 4608 docker build -t x "big app"
needs "a Dockerfile named by -f is read" 4608 docker build -f big.Dockerfile app
needs "a Dockerfile named by --file= is read" 4608 docker build --file=big.Dockerfile app
needs "a heap limit in a build argument is read" 2560 docker build --build-arg NODE_OPTIONS=--max-old-space-size=2048 app
needs "a heap limit under 1.5 GB leaves a build its 2 GB" 2048 docker build --build-arg NODE_OPTIONS=--max-old-space-size=512 app

echo '{"name":"shop","services":{"db":{"image":"postgres"},"api":{"build":{"context":"'"$t"'/app"}},"web":{"image":"shop-web:1","build":{"context":"'"$t"'","dockerfile":"big.Dockerfile"}},"job":{"build":{"context":"'"$t"'/app"}},"front":{"image":"nginx","depends_on":{"web":{"condition":"service_started"}}}}}' > "$t/config.json"
up() { printf '%s\n' "$@" > "$t/images"; call docker compose -f stack.yml up -d; }
needs "a compose start needs 1 GB where --no-build says it builds nothing" 1024 docker compose up -d --no-build
needs "a compose build needs what its Dockerfiles take together, each counted once" 6656 docker compose -p shop build
needs "a compose start with --build needs the same" 6656 docker compose up -d --build
needs "docker-compose is docker compose" 6656 docker-compose -f stack.yml build
reset; free 1536; check "a compose start whose images are all there builds nothing" "$(up shop-api shop-web:1 shop-job)" 0
reset; free 1536; printf '%s\n' shop-api shop-web:1 shop-job > "$t/images"
check "nor does one through docker-compose" "$(call docker-compose up -d)" 0
reset; free 5119; check "a compose start with one image missing needs that image's build" "$(up shop-api shop-job)" 3
reset; free 5120; check "and starts with room for it" "$(up shop-api shop-job)" 0
needs "a compose start of one service with no build needs 1 GB" 1024 docker compose up -d db
needs "a compose start needs the build of a service that the one it names depends on" 4608 docker compose up -d --build front
needs "a compose build of one service needs that one's alone" 2048 docker compose build api
for option in "--attach db" "--no-attach db" "--exit-code-from db" "--scale db=2"; do
  # shellcheck disable=SC2086
  needs "a service that $option gives is not the one to start" 6656 docker compose up --build $option
done
needs "docker compose scale is a compose start" 1024 docker compose scale db=2
needs "docker compose watch builds" 6656 docker compose watch
reset; sed -i '' 's/big.Dockerfile/huge.Dockerfile/' "$t/config.json"; echo 'ENV NODE_OPTIONS=--max-old-space-size=8192' > "$t/huge.Dockerfile"
check "a build that needs more than the VM has in all fails, and says so" "$(DOCKER_ROOM_WAIT=1 call docker compose build; cat "$t/err")" \
  "3docker: not run. a compose build needs 10.5 GB, and Docker's VM has 7.7 GB in all. Build fewer images in one call"
sed -i '' 's/huge.Dockerfile/big.Dockerfile/' "$t/config.json"

# Daemons of their own memory.
for other in "--context runners" "--context=runners" "-H ssh://dev" "--host=ssh://dev"; do
  # shellcheck disable=SC2086
  reset; free 0; check "docker $other runs at once" "$(call docker $other run x)" 0
done
reset; free 0; check "DOCKER_HOST names another daemon" "$(DOCKER_HOST=ssh://dev call docker run x)" 0
reset; free 0; check "DOCKER_CONTEXT names another daemon" "$(DOCKER_CONTEXT=runners call docker run x)" 0
reset; free 0; check "Colima's own socket names this one" "$(DOCKER_HOST=unix://$HOME/.colima/default/docker.sock call docker run x)" 3
mkdir -p "$t/wt/team-system/shims"; cp "$shims/docker" "$t/wt/team-system/shims/docker"
reset; check "a worktree's copy of this script is not taken for docker" "$(PATH=$shims:$t/wt/team-system/shims:$PATH call docker ps) $(ran)" "0 1"

# Whose stack is whose. The file's project is shop, session $$ calls, and launchd stands in for another running session, since
# reset waits for every job of this shell.
other=1; export HEAVY_SESSION=$$
has() { mkdir -p "$t/held"; echo "$2" >> "$t/held/$1"; echo "$2" >> "$t/up"; }  # session $1 holds project $2, which is up
down() { local rc; rc=$(call "$@"); echo "$rc $(ran)"; }  # exit status, and 1 when docker got the call
reset; has $other blog; check "a stack no session holds goes down while another session holds another" "$(down docker compose down)" "0 1"
reset; has $$ shop; check "a session's own stack goes down" "$(down docker compose down)" "0 1"
reset; has $other shop; check "a stack another session holds stays up" "$(down docker compose down; cat "$t/err")" \
  "4 0
docker: not run. Another session holds shop (pid $other), and only it takes it down."
for verb in stop kill "rm -s"; do
  # shellcheck disable=SC2086
  reset; has $other shop; check "a $verb of it is refused too" "$(down docker compose $verb)" "4 0"
done
reset; has $other shop; check "and through docker-compose" "$(down docker-compose down -v)" "4 0"
for flag in "-p blog" "-p Blog" "-pblog" "--project-name blog" "--project-name=blog"; do
  # shellcheck disable=SC2086
  reset; has $other blog; check "a stack named by $flag is that one" "$(down docker compose $flag down)" "4 0"
  # shellcheck disable=SC2086
  reset; has $other shop; check "and not the one in the file" "$(down docker compose $flag down)" "0 1"
done
reset; has $other blog; check "so is one named by COMPOSE_PROJECT_NAME" "$(COMPOSE_PROJECT_NAME=blog down docker compose down)" "4 0"
reset; has $other shop-old; check "a stack whose name begins with this one's is another" "$(down docker compose down)" "0 1"
reset; has 999999 shop; check "a stack whose session ended goes down" "$(down docker compose down)" "0 1"
reset; has $other shop; : > "$t/up"; check "a stack that is down by now is nobody's" "$(down docker compose down)" "0 1"
reset; has $other shop; rm "$t/up"; check "one that docker gives no answer about still is its session's" "$(down docker compose down)" "4 0"
reset; has $other shop; check "another daemon's stack is not on this record" "$(down docker --context runners compose down)" "0 1"
mv "$t/config.json" "$t/config.kept"; : > "$t/config.json"
reset; has $other blog; check "a stack compose cannot name stays up while another session holds one, and says how to name it" \
  "$(down docker compose down; cat "$t/err")" "4 0
docker: not run. Another session holds blog (pid $other), and only it takes it down. Name the project this call is for with -p."
reset; has $other "simulator A"; check "and goes down while they hold none" "$(down docker compose down)" "0 1"
mv "$t/config.kept" "$t/config.json"

holds() { cat "$t/held/$1" 2>/dev/null | tr '\n' ' '; }
start() { call docker compose "$@" --no-build >/dev/null; }
reset; start up -d; check "a stack is held by the session that starts it, from now" \
  "$(holds $$)$(($(date +%s) - $(cat "$t/held.since/$$") < 60))" "shop 1"
reset; start -p blog up; check "so is one started in the foreground" "$(holds $$)" "blog "
reset; start start; check "and one started again" "$(holds $$)" "shop "
reset; has $other shop; start up -d; check "a start of a stack that is up leaves it to its session" "$(holds $$)/$(holds $other)" "/shop "
reset; has $other shop; echo "simulator A" >> "$t/held/$other"; : > "$t/up"; start up -d
check "a start of one that went down takes it over" "$(holds $$)/$(holds $other)" "shop /simulator A "
reset; echo 100 > "$t/up"; mkdir -p "$t/held" "$t/held.since"; echo blog > "$t/held/$$"; echo 100 > "$t/held.since/$$"; start up -d
check "a second stack keeps the time of the first" "$(holds $$)$(cat "$t/held.since/$$")" "blog shop 100"
reset; start restart; check "and one a restart starts" "$(holds $$)" "shop "
reset; going docker compose -p long up -d --no-build; rm "$t/held/$$"; sleep 2.5
check "a stack taken out of the record before it is up goes back in" "$(holds $$)" "long "
rm "$t/held/$$"; echo long > "$t/held/$other"; sleep 2.5
check "but not once another session has it" "$(holds $$)/$(holds $other)" "/long "
reset; has $$ long; going docker compose -p long restart; : > "$t/held/$$"; sleep 2.5
check "a stack its session restarts goes back in too" "$(holds $$)" "long "
reset; HEAVY_SESSION=$other going docker compose -p blog up -d --no-build long; STATUS=1 start -p blog up -d; touch "$t/stop"; wait; sleep 1.5
check "a start that fails beside another session's leaves the stack to that one" "$(holds $$)/$(holds $other)" "/blog "
reset; STATUS=1 start up -d; sleep 1.5; check "a start that brings nothing up holds nothing, and leaves no mark" "$(holds $$)$(ls "$t/lock.docker/starting")" ""
reset; DOCKER_CONTEXT=runners start up -d; check "a stack of another daemon is held by nobody" "$(holds $$)" ""
unset HEAVY_SESSION

# What a call that goes on owes the next one.
reset; going docker build -t long app; free 4607
check "an image build owes its need while it runs" "$(claims) $(call docker build app)" "2048 0 1 0 3"
free 4608; check "a second one starts once both fit" "$(call docker build app)" 0
touch "$t/stop"; wait; free 2560
check "a build that ended owes nothing" "$(call docker build app) $(claims)" "0 2048 0 1 0"
reset; call docker compose up -d --no-build >/dev/null; free 2500
check "a compose start owes 1 GB for three minutes after its call ended" "$(claims) $(call docker run x)" "1024 180 0 0 3"
sed -i '' "1s/^1024 [0-9]*/1024 $(date +%s)/" "$t/lock.docker/claims"/*; free 1536
check "and nothing once they are up" "$(call docker run x)" 0
reset; call docker run -d x >/dev/null; free 1536
check "a detached container owes nothing" "$(call docker run x)" 0
reset; going docker run --name long x; free 2500
check "a container in the foreground owes 1 GB for its first three minutes" "$(claims) $(call docker run x)" "1024 180 1 0 3"
sed -i '' "1s/^1024 [0-9]*/1024 $(date +%s)/" "$t/lock.docker/claims"/*; free 1536
check "and nothing after them, while it runs on" "$(call docker run x)" 0
reset; going docker compose up --build --name long; claimed=$(claims); touch "$t/stop"; wait; free 2500
check "a compose start in the foreground owes its build for fifteen minutes at most, and then its stack" \
  "$claimed $(call docker run x) $(claims)" "6656 900 1 1024 3 1024 180 0 0"
reset; going docker compose up -d --build --name long
check "a detached one owes its build until its call ends" "$(claims)" "6656 0 1 1024"
reset; call docker compose up -d --no-build >/dev/null; sed -i '' "1s/^1024 [0-9]*/1024 $(($(date +%s) + 90))/" "$t/lock.docker/claims"/*
check "a start whose three minutes are half over owes half" \
  "$(free 1990; call docker run x) $(free 2048; call docker run x)" "3 0"
reset; mkdir -p "$t/lock.docker/claims"; printf '4608 0 1 0\nThu Jan  1 00:00:00 1970\n' > "$t/lock.docker/claims/1.0.$$"; free 1536
check "a claim whose pid is another process's by now owes nothing" "$(call docker run x)" 0
reset; going docker build -t long app
check "docker keeps the claim of the call that became it" "$(claims) $(pgrep -f 'bin/docker build -t long' | head -1)" "2048 0 1 0 $(basename "$t/lock.docker/claims"/* | sed 's/.*\.//')"

# Calls that wait: with DOCKER_ROOM_WAIT 1 they look again every second.
waiting() { local n; n=$(ls "$t/lock.docker/waiting" 2>/dev/null | wc -l); (cd "$t" && DOCKER_ROOM_WAIT=1 LOAD_DOCKER_VM="cat $t/vm" exec "$@") >/dev/null 2>>"$t/said" & waiter=$!
  until [ "$(ls "$t/lock.docker/waiting" 2>/dev/null | wc -l)" -gt "$n" ]; do sleep 0.1; done; }
vm() { printf '%s\n' 8110568 $(($1 * 1024)) 9000 none > "$t/vm.new"; mv "$t/vm.new" "$t/vm"; }
reset; vm 0; : > "$t/said"; waiting docker build -t first --secret=abc app; first=$waiter; waiting docker run second
free 2100; check "a call waits behind an earlier one that needs as little" "$(call docker start third; cat "$t/err")" \
  "3docker: waiting. NO ROOM in Docker's VM: a container that came earlier goes first"
check "one that waits says what it needs, and what there is" "$(head -1 "$t/said")" \
  "docker: waiting. NO ROOM in Docker's VM: an image build needs 2.0 GB. The VM has 0.0 GB free, keeps 0.5 GB free and owes 0.0 GB to 0 docker calls going. Only containers taken down make room: docker stats --no-stream shows what each one holds"
want="[\"docker build in $(cd "$t" && pwd)\",0,\"NO ROOM in Docker's VM: an image build needs 2.0 GB. The VM has 0.0 GB free, keeps 0.5 GB free and owes 0.0 GB to 0 docker calls going. Only containers taken down make room: docker stats --no-stream shows what each one holds\"]"
check "heavy-queue.sh show lists it, with no word that could carry a secret" \
  "$(HEAVY_QUEUE=$t/queue.json bash "$here/heavy-queue.sh" show | jq -c '.queue[0] | [.what, .waited_minutes, .holds]')" "$want"
vm 1536; n=0; until [ "$(ran)" = 1 ] || [ $((n += 1)) = 100 ]; do sleep 0.1; done
check "a call goes past an earlier one that needs more" "$(cat "$t/ran")" "docker run second"
kill "$first"; wait "$first" 2>/dev/null
check "a call that is ended while it waits leaves no ticket and starts nothing" "$(ls "$t/lock.docker/waiting" | wc -l | tr -d ' ') $(ran)" "0 1"
reset; vm 0; sleep 100 & run=$!
HEAVY_RUN_HELD=$run waiting docker run x; kill "$run"; wait "$run" 2>/dev/null; vm 8000; wait "$waiter"
check "a call that waits ends with the run it is part of, and starts nothing" "$? $(ls "$t/lock.docker/waiting" | wc -l | tr -d ' ') $(ran)" "143 0 0"
reset; vm 0; waiting docker run first
check "a build that needs more than the VM has in all fails at once behind a call that waits" \
  "$(call docker build --build-arg NODE_OPTIONS=--max-old-space-size=8192 app; cut -d. -f1 "$t/err")" "3docker: not run"
kill "$waiter"; wait "$waiter" 2>/dev/null
reset; vm 0; waiting docker build app; vm 2560; wait "$waiter"
check "a call that waited starts once there is room" "$(cat "$t/ran")" "docker build app"

slot() { mkdir "$t/lock"; echo "$1" > "$t/lock/run"; }
reset; free 0; slot 4242; HEAVY_RUN_HELD=4242 call docker build app >/dev/null
check "a call that waits gives up its run's slot" "$([ -d "$t/lock" ] && echo held || echo free)" free
reset; free 0; slot 4242; HEAVY_RUN_HELD=77 call docker build app >/dev/null
check "and leaves another run's" "$([ -d "$t/lock" ] && echo held || echo free)" held
reset; slot 4242; HEAVY_RUN_HELD=4242 call docker build app >/dev/null
check "a call with room keeps its run's slot" "$([ -d "$t/lock" ] && echo held || echo free)" held
# What a call that goes on does to its run's slot, given up two seconds in here, and three seconds after a call that ended.
slot_after() { reset; slot 4242; (cd "$t" && HEAVY_CHECK_HOLD=2 HEAVY_RUN_HELD=4242 exec "$@") >/dev/null 2>&1 & sleep 4; lockstate; touch "$t/stop"; }
lockstate() { [ -d "$t/lock" ] && echo held || echo free; }
check "a container in the foreground gives it up, since it can run for hours" "$(slot_after docker run --rm long)" free
check "so does one whose own command has a -d" "$(slot_after docker run --rm postgres long -d /data)" free
check "so does one started again and attached to" "$(slot_after docker start -a long)" free
check "so does one of another daemon" "$(slot_after docker --context runners run long)" free
check "so does a compose start in the foreground" "$(slot_after docker compose -p long up --no-build)" free
check "a call that ends sooner, such as a detached container, keeps it" "$(slot_after docker run -dp 5432:5432 postgres)" held
check "a detached compose start keeps it however long it takes" "$(slot_after docker compose -p long up --no-build -d)" held
check "an image build keeps it however long it takes" "$(slot_after docker build -t long app)" held

reset; going docker build -t long app; free 3000
check "one that waits for a call that is going names no container to take down" "$(call docker run x; cat "$t/err")" \
  "3docker: waiting. NO ROOM in Docker's VM: a container needs 1.0 GB. The VM has 2.9 GB free, keeps 0.5 GB free and owes 2.0 GB to 1 docker calls going"

reset; export LOAD_DOCKER_VM="exit 124"
check "a VM that does not answer in time holds what needs its memory" "$(call docker run x; cat "$t/err")" \
  "3docker: waiting. NO ROOM in Docker's VM: it did not answer in 10 seconds"
reset; export LOAD_DOCKER_VM="exit 1"
check "a VM that is stopped holds nothing, so docker says what is wrong" "$(call docker run x)" 0
reset; free 0
check "a docker call inside one that has its room runs at once" "$(DOCKER_ROOM_HELD=1 call docker run x)" 0
check "with no docker behind it, it says so" "$(PATH=$shims:/usr/bin:/bin call docker run x; cat "$t/err")" "127docker: command not found"

reset
[ $fails = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
