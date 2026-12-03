#!/bin/bash
# Runs a command under a time limit, so a hung test, mutation run or server ends itself and nothing ever needs a kill.
# macOS has no `timeout`. Usage: time-limit.sh <seconds> <command> [args...]
# Exits with the command's own status, or 124 when the limit ends it (as GNU timeout does). The command runs in its
# own process group, and the whole group is stopped, so a child it started does not outlive it.
# With TIME_LIMIT_PIDFILE=<file> set, the run writes its handle there, and `time-limit.sh stop <file>` ends that run early.
set -euo pipefail
if [ "${1:-}" = stop ]; then
  [ $# -eq 2 ] || { echo "usage: time-limit.sh stop <pidfile>" >&2; exit 2; }
  exec perl -e '
    my $file = shift @ARGV;
    open(my $fh, "<", $file) or do { print STDERR "time-limit: no run recorded in $file\n"; exit 1 };
    my ($pid, $start) = split /\t/, scalar(<$fh>); chomp $start; close $fh;
    my $now = `ps -o lstart= -p $pid 2>/dev/null`; chomp $now;
    # The pid is ours only while it still has the start time the run recorded, so a reused pid is never signalled.
    if ($now eq "" || $now ne $start) { unlink $file; print STDERR "time-limit: the run in $file has already ended\n"; exit 1; }
    kill "TERM", $pid;
    for (1 .. 50) { last unless kill 0, $pid; select(undef, undef, undef, 0.1); }
    if (kill 0, $pid) { print STDERR "time-limit: run $pid is still stopping\n"; exit 1; }
    unlink $file; print STDERR "time-limit: stopped the run in $file\n";
  ' "$2"
fi
if [ $# -lt 2 ] || ! [[ "$1" =~ ^[0-9]+$ ]] || [ "$1" -eq 0 ]; then
  echo "usage: time-limit.sh <seconds> <command> [args...]" >&2
  exit 2
fi
exec perl -e '
  my $secs = shift @ARGV;
  my $pidfile = $ENV{TIME_LIMIT_PIDFILE} // "";
  if ($pidfile ne "") {
    my $start = `ps -o lstart= -p $$`; chomp $start;
    open(my $fh, ">", $pidfile) or die "time-limit: cannot write $pidfile: $!\n";
    print $fh "$$\t$start\n"; close $fh;
  }
  END { unlink $pidfile if $pidfile ne "" && $$ == $main::wrapper; }
  $main::wrapper = $$;
  my $pid = fork;
  die "time-limit: fork failed: $!\n" unless defined $pid;
  if ($pid == 0) {
    setpgrp(0, 0);
    exec { $ARGV[0] } @ARGV;
    print STDERR "time-limit: cannot run $ARGV[0]: $!\n";
    exit 127;
  }
  # Ends the whole group: TERM, two seconds to exit, then KILL for whatever is left, a child that outlived its parent included.
  sub stop_group {
    kill "TERM", -$pid;
    for (1 .. 20) { last if waitpid($pid, 1) == $pid && !kill(0, -$pid); select(undef, undef, undef, 0.1); }
    kill "KILL", -$pid; waitpid($pid, 1);
  }
  $SIG{ALRM} = sub { stop_group(); print STDERR "time-limit: stopped $ARGV[0] after ${secs}s\n"; exit 124; };
  # Ending the wrapper ends the command too, so nothing it started is left running without a limit.
  for my $sig (qw(TERM INT HUP)) {
    $SIG{$sig} = sub { stop_group(); exit 128 + ($sig eq "TERM" ? 15 : $sig eq "INT" ? 2 : 1); };
  }
  alarm $secs;
  waitpid($pid, 0);
  my $status = $?;
  alarm 0;
  exit($status & 127 ? 128 + ($status & 127) : $status >> 8);
' "$@"
