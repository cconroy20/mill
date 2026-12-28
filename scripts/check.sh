#!/bin/sh
# The full check before a rebuild of the app: types, engine tests, every UI suite on the desktop app (one at a time), the app build
# and the desktop smoke test. Prints one line per step with its real exit code, then a summary, and exits with
# the number of failed steps. Usage: sh scripts/check.sh [--no-dist]
cd "$(dirname "$0")/.." || exit 99
# Optional local settings, such as the paths of private STEP files for the tests on real files (see README.md).
[ -f scripts/local.env ] && . scripts/local.env
fail=0
note() { echo "$1 $2"; [ "$2" -ne 0 ] && fail=$((fail + 1)); }
npx tsc --noEmit; note tsc $?
npm test > /tmp/mill-npmtest.log 2>&1; rc=$?
grep -E "^ℹ (pass|fail)|^✖" /tmp/mill-npmtest.log | sort -u
note engine-tests $rc
# The native kernel: built from native/src, then the same engine tests run on it.
npm run build:kernel > /tmp/mill-kernel-build.log 2>&1; note native-kernel-build $?
npm run test:native > /tmp/mill-npmtest-native.log 2>&1; rc=$?
grep -E "^ℹ (pass|fail)|^✖" /tmp/mill-npmtest-native.log | sort -u
note engine-tests-native $rc
for t in $(ls test/ui-*.mjs | grep -v "/ui-all\.mjs$"); do
  name=$(basename "$t" .mjs)
  node "$t" > "/tmp/mill-$name.log" 2>&1; rc=$?
  # A suite must exit 0 and must not print a failed step.
  if [ $rc -eq 0 ] && grep -q "^FAIL" "/tmp/mill-$name.log"; then rc=1; fi
  note "$name" $rc
done
if [ "$1" != "--no-dist" ]; then
  npm run dist > /tmp/mill-dist.log 2>&1; note dist $?
  touch release/mac-arm64/Mill.app
  node test/electron-smoke.mjs > /tmp/mill-electron-smoke.log 2>&1; rc=$?
  tail -2 /tmp/mill-electron-smoke.log
  note desktop-smoke $rc
  node test/electron-linked.mjs > /tmp/mill-electron-linked.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-linked.log
  note desktop-linked-parts $rc
  # The packaged app, which carries the kernel and its libraries inside itself.
  node test/electron-smoke.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-packaged.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-packaged.log
  note desktop-packaged-app $rc
  # The log of each launch: the start, the kernel, ready and quit; a start that did not finish and a crash, reported by the next launch.
  node test/electron-log.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-log.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-log.log
  note desktop-launch-log $rc
  # A SolidWorks assembly: its part files found beside it, read as features and placed (the parts are NIST parts).
  node test/electron-sldasm.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-sldasm.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-sldasm.log
  note desktop-sldasm $rc
  # Large STEP files read from disk into the geometry cache, saved, reopened, recovered and shared.
  node test/electron-geomcache.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-geomcache.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-geomcache.log
  note desktop-geometry-cache $rc
  # A scaled model made with helpers in processes of their own: the same file as without them, and a helper that stops.
  node test/electron-model.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-model.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-model.log
  note desktop-scaled-model $rc
  # The analysis with the gmsh that comes with the app: a bar held at one end bends as beam theory gives.
  node test/electron-analyze.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-analyze.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-analyze.log
  note desktop-analysis $rc
  # The analysis of an assembly: a steel bar held at one end, a rigid block on the other end and a rubber pad under that end.
  node test/electron-analyze-asm.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-analyze-asm.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-analyze-asm.log
  note desktop-analysis-asm $rc
  # The Claude box runs Claude Code with its tools: the steps shown, Stop, and a downloaded STEP file added (a stand-in for claude).
  node test/electron-claude.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-claude.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-claude.log
  note desktop-claude-tools $rc
  # Add Part > By part number: the vendor's page in a window of its own (a local stand-in), the STEP file downloaded there added.
  node test/electron-vendor.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-vendor.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-vendor.log
  note desktop-vendor-part $rc
  # Check for Updates: the newest release from a local stand-in for GitHub, the message box and the release page opened.
  node test/electron-updates.mjs release/mac-arm64/Mill.app/Contents/MacOS/Mill > /tmp/mill-electron-updates.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-updates.log
  note desktop-check-updates $rc
  # The built-in kernel still starts when the native one is switched off.
  MILL_KERNEL=wasm node test/electron-smoke.mjs > /tmp/mill-electron-wasm.log 2>&1; rc=$?
  tail -1 /tmp/mill-electron-wasm.log
  note desktop-builtin-kernel $rc
fi
echo "FAILED STEPS: $fail"
exit $fail
