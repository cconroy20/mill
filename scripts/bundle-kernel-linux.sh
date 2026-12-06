#!/bin/sh
# Linux: gathers the libraries the native kernel add-on needs (OpenCASCADE and what OpenCASCADE needs) into
# native/stage/kernel-libs, and points the add-on and the libraries at those copies, so that the packaged app
# runs on a machine without OpenCASCADE. The packaging step puts the folder beside the add-on in the app.
# Usage: sh scripts/bundle-kernel-linux.sh [folder with the OpenCASCADE libraries]
set -e
NODE=native/build/millkernel.node
LIBS=native/stage/kernel-libs
FROM="${1:-$CONDA_PREFIX/lib}"
[ -f "$NODE" ] || { echo "no kernel add-on at $NODE"; exit 1; }
rm -rf native/stage
mkdir -p "$LIBS"

# The libraries a file loads, as found on this machine. The C library and its companions stay with the system.
deps() {
  LD_LIBRARY_PATH="$FROM:$LD_LIBRARY_PATH" ldd "$1" | awk '/=> \// {print $3}' |
    grep -v -E '/(libc|libm|libdl|librt|libpthread|libresolv|libutil|ld-linux[^/]*)\.so' || true
}
todo=$(deps "$NODE")
seen=""
while [ -n "$todo" ]; do
  next=""
  for lib in $todo; do
    base=$(basename "$lib")
    case " $seen " in *" $base "*) continue ;; esac
    seen="$seen $base"
    cp -L "$lib" "$LIBS/$base"
    chmod u+w "$LIBS/$base"
    next="$next $(deps "$lib")"
  done
  todo="$next"
done
# The app's window toolkit has already loaded system libraries with the same names as some of these (libjpeg, for
# one), and a library is loaded only once under a name: the system copy would then stand in for the copy here, and
# may lack what the copy here has. So each staged library gets a name of its own (libmill_...), and every mention
# of the old name is changed to the new one. The C++ runtime keeps its name, as is the custom for add-ons.
renames=""
for f in "$LIBS"/*; do
  base=$(basename "$f")
  case "$base" in libstdc++.so*|libgcc_s.so*) continue ;; esac
  renames="$renames --replace-needed $base libmill_${base#lib}"
done
# One pass of patchelf over each file: the new name, the new names of what the file loads, and where to look
# (each file looks for the others beside itself).
patchelf --version
for f in "$LIBS"/*; do
  base=$(basename "$f")
  case "$base" in
    libstdc++.so*|libgcc_s.so*) patchelf --set-rpath '$ORIGIN' "$f" ;;
    *)
      new="libmill_${base#lib}"
      mv "$f" "$LIBS/$new"
      patchelf --set-soname "$new" $renames --set-rpath '$ORIGIN' "$LIBS/$new"
      ;;
  esac
done
patchelf $renames --set-rpath '$ORIGIN/kernel-libs' "$NODE"
echo "kernel libraries staged: $(ls "$LIBS" | wc -l) files, $(du -sh "$LIBS" | cut -f1)"
# Nothing may still be found outside the staged folder (other than the C library). The check is made on a copy of
# the add-on that sits beside the folder, as the add-on does in the packaged app.
cp "$NODE" native/stage/millkernel.node
left=$(ldd native/stage/millkernel.node | awk '/=> \// {print $3}' | grep -v "/$LIBS/" | grep -v -E '/(libc|libm|libdl|librt|libpthread|libresolv|libutil|ld-linux[^/]*)\.so' || true)
missing=$(ldd native/stage/millkernel.node | grep 'not found' || true)
rm native/stage/millkernel.node
[ -z "$left$missing" ] || { echo "not found in the staged folder:"; echo "$left"; echo "$missing"; exit 1; }
