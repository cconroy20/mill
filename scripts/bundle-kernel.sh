#!/bin/sh
# Makes a built Mill.app carry the native kernel's libraries inside the app, so that the app runs on a Mac
# without Homebrew. Copies every non-system library the kernel add-on needs (OpenCASCADE and what OpenCASCADE
# needs) into Contents/Resources/kernel-libs, points the add-on and the libraries at those copies, and signs
# the changed files again (an unsigned or altered library does not load on Apple silicon).
# Usage: sh scripts/bundle-kernel.sh release/mac-arm64/Mill.app
set -e
APP="$1"
RES="$APP/Contents/Resources"
NODE="$RES/millkernel.node"
LIBS="$RES/kernel-libs"
[ -f "$NODE" ] || { echo "no kernel add-on in $APP"; exit 1; }
mkdir -p "$LIBS"

# The libraries a file loads that are not part of macOS (some are named by @rpath, to be found beside the file).
deps() { otool -L "$1" | tail -n +2 | awk '{print $1}' | grep -v '^/usr/lib/' | grep -v '^/System/' | grep -v '^@loader_path' || true; }
# Where a library named in `$2` (as loaded by the file `$1`) is on this machine.
where() {
  case "$2" in
    @rpath/*)
      name=${2#@rpath/}
      # MILL_LIB_DIR names one more folder to look in (the build on GitHub takes OpenCASCADE from there).
      for dir in "$(dirname "$1")" $MILL_LIB_DIR /opt/homebrew/lib /usr/local/lib; do [ -f "$dir/$name" ] && { echo "$dir/$name"; return; }; done
      echo "cannot find $2 (needed by $1)" >&2; exit 1 ;;
    *) echo "$2" ;;
  esac
}

# Copy the whole set: each library found adds the libraries it needs.
todo=""
for lib in $(deps "$NODE"); do todo="$todo $(where "$NODE" "$lib")"; done
seen=""
while [ -n "$todo" ]; do
  next=""
  for lib in $todo; do
    base=$(basename "$lib")
    case " $seen " in *" $base "*) continue ;; esac
    seen="$seen $base"
    real=$(python3 -c "import os,sys; print(os.path.realpath(sys.argv[1]))" "$lib")
    cp "$real" "$LIBS/$base"
    chmod u+w "$LIBS/$base"
    for d in $(deps "$real"); do next="$next $(where "$real" "$d")"; done
  done
  todo="$next"
done

# Point every reference at the copies.
fix() {
  file="$1"; prefix="$2"
  for lib in $(deps "$file"); do install_name_tool -change "$lib" "$prefix/$(basename "$lib")" "$file" 2>/dev/null; done
}
install_name_tool -id "millkernel.node" "$NODE" 2>/dev/null
fix "$NODE" "@loader_path/kernel-libs"
for f in "$LIBS"/*.dylib; do
  install_name_tool -id "@loader_path/$(basename "$f")" "$f" 2>/dev/null
  fix "$f" "@loader_path"
done
for f in "$LIBS"/*.dylib "$NODE"; do codesign --force -s - "$f" 2>/dev/null; done
echo "kernel libraries in the app: $(ls "$LIBS" | wc -l | tr -d ' ') files, $(du -sh "$LIBS" | cut -f1)"
# Nothing may still point outside the app.
left=$(for f in "$LIBS"/*.dylib "$NODE"; do deps "$f"; done | grep -v 'millkernel.node$' | sort -u)
[ -z "$left" ] || { echo "still outside the app:"; echo "$left"; exit 1; }
# The libraries were added after the app was sealed, so the seal of the app no longer holds: on another Mac the
# app would be reported as damaged. Sign the whole app again (ad hoc: there is no developer certificate) and check.
codesign --force --deep --sign - "$APP" 2>/dev/null
codesign --verify --deep --strict "$APP" || { echo "the signature of the app does not verify"; exit 1; }
echo "app signed (ad hoc) and verified"
