# runall.sh: every tools/*-test.js of Ortoo, one at a time.
#   bash tools/runall.sh <tag>          run all, outputs <out>/<suite>-<tag>.txt
#   bash tools/runall.sh <tag> --sum    only (re)write the summary from existing outputs
# <out> is ORTOO_TEST_OUT if set, else C:\temp (/c/temp). Runs from any folder:
# the repo is the folder above this script.
# Summary: <out>/<tag>-summary.txt, one line per suite: rc, seconds (from the run;
# with --sum taken from an earlier summary if there is one) and the total read by
# tools/suite-total.js (all the suites' formats, failing scenario names).
TAG=$1
[ -z "$TAG" ] && { echo "usage: runall.sh <tag> [--sum]"; exit 2; }
ROOT=$(cd "$(dirname "$0")/.." && pwd) || exit 2
cd "$ROOT" || exit 2
OUT=${ORTOO_TEST_OUT:-/c/temp}
mkdir -p "$OUT" || exit 2
SUM=$OUT/$TAG-summary.txt
tot() { node "$ROOT/tools/suite-total.js" "$1"; }
if [ "$2" = "--sum" ]; then
  OLD=$(cat "$SUM" 2>/dev/null)
  {
    echo "$TAG (summary rewritten $(date '+%Y-%m-%d %H:%M:%S'))"
    for f in $(ls tools/*-test.js | sort); do
      s=$(basename "$f" -test.js)
      [ -f "$OUT/$s-$TAG.txt" ] || { echo "$s | no output file"; continue; }
      rs=$(printf '%s\n' "$OLD" | grep -m1 "^$s rc=" | grep -o "rc=[0-9]* secs=[0-9]*")
      echo "$s ${rs:-rc=? secs=?} | $(tot "$OUT/$s-$TAG.txt")"
    done
  } > "$SUM.new" && mv "$SUM.new" "$SUM"
  cat "$SUM"
  exit 0
fi
echo "$TAG on $(git rev-parse --short HEAD), started $(date '+%Y-%m-%d %H:%M:%S')" > "$SUM"
for f in $(ls tools/*-test.js | sort); do
  s=$(basename "$f" -test.js)
  t0=$(date +%s)
  node "$f" > "$OUT/$s-$TAG.txt" 2>&1
  rc=$?
  t1=$(date +%s)
  echo "$s rc=$rc secs=$((t1-t0)) | $(tot "$OUT/$s-$TAG.txt")" >> "$SUM"
done
echo "finished $(date '+%Y-%m-%d %H:%M:%S')" >> "$SUM"
