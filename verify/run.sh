#!/usr/bin/env bash
# verify/run.sh [sync] [revoke] [proverif] [kani], all by default. Each model has broken variants that must fail.
# PROVERIF   binary (default: on PATH)
# TLA2TOOLS  tla2tools.jar (default: verify/tla2tools.jar)
set -euo pipefail
cd "$(dirname "$0")"
PROVERIF=${PROVERIF:-proverif}
TLA2TOOLS=${TLA2TOOLS:-$PWD/tla2tools.jar}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fail=0

ok() { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fail=1; }

tlc() { # model config expected(pass|"invariant name")
    local out="$work/$2.out"
    java -XX:+UseParallelGC -cp "$TLA2TOOLS" tlc2.TLC -workers auto -noGenerateSpecTE \
        -metadir "$work/states" -config "tla/$2.cfg" "tla/$1.tla" >"$out" 2>&1 || true
    if [ "$3" = pass ]; then
        grep -q "No error has been found" "$out" && ok "tlc $2" || { bad "tlc $2"; tail -30 "$out"; }
    else
        grep -q "Invariant $3 is violated" "$out" && ok "tlc $2 violates $3" || { bad "tlc $2 should violate $3"; tail -30 "$out"; }
    fi
}

pv() { # file expected(true|false) [letfun flag value [query: only lines with this word]]
    local src="proverif/$1.pv" label="proverif $1"
    if [ $# -gt 2 ]; then
        src="$work/$1-$3.pv" label="proverif $1 with $3 = $4"
        sed -E "s/^letfun $3 = [a-z]+\./letfun $3 = $4./" "proverif/$1.pv" >"$src"
        grep -q "^letfun $3 = $4\.$" "$src" || { bad "$label: no letfun $3"; return; }
        [ $# -lt 5 ] || sed -i "/^query/{/$5/!d}" "$src"
    fi
    local out="$work/$(basename "$src").out"
    "$PROVERIF" -lib proverif/eider.pvl "$src" >"$out" 2>&1 || true
    local total others
    total=$(grep -c '^RESULT' "$out" || true)
    others=$(grep '^RESULT' "$out" | grep -vc " is $2\.$" || true)
    if [ "$total" -gt 0 ] && [ "$others" -eq 0 ]; then
        ok "$label: $total queries $2"
    else
        bad "$label: expected every query $2"
        grep -E '^RESULT|Error' "$out" || tail -20 "$out"
    fi
}

for part in ${*:-sync revoke proverif kani}; do
    case $part in
    sync)
        tlc Sync Sync pass
        tlc Sync SyncNoLock SyncCorrect
        tlc Sync SyncNoCursorCheck SyncCorrect
        tlc Sync SyncNonAtomic SyncCorrect
        tlc Sync SyncNoCas Ordered ;;
    revoke)
        tlc Revoke Revoke pass
        tlc Revoke RevokeNoLocks KeepsOne ;;
    proverif)
        pv vault true
        pv vault false leak_provider true
        pv auth true
        pv auth false check_rp false
        pv auth false once false attacker # other properties may hold, or not terminate
        pv auth false bind false Created
        pv relay true
        pv relay false leak_server_key true ;;
    kani)
        out="$work/kani.out"
        (cd .. && cargo kani -j --output-format terse) >"$out" 2>&1 || true # harnesses in parallel; -j needs terse
        if grep -qE '^Complete - [0-9]+ successfully verified harnesses, 0 failures' "$out"; then
            ok "kani: $(grep -oE '[0-9]+ successfully verified harnesses' "$out")"
        else
            bad "kani"
            grep -E 'VERIFICATION|Failed Checks|error' "$out" | tail -30
        fi ;;
    *) bad "unknown part $part (sync, revoke, proverif, kani)" ;;
    esac
done

exit "$fail"
