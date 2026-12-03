#!/usr/bin/env bash
# Rebuilds the modded Zuno AppImage from the official Zuno v1.5.0 release.
# Output: ~/AppImages/Zuno-1.5.0-mod.AppImage
# Needs: Node.js (on Bazzite: brew install node) and an internet connection.
set -e
cd "$(dirname "$(readlink -f "$0")")"
HERE="$PWD"

command -v node >/dev/null || { echo "Node.js is needed. On Bazzite run:  brew install node"; exit 1; }
[ -d node_modules/esbuild ] || npm install --no-save --no-audit --no-fund esbuild

mkdir -p work && cd work
ZUNO=Zuno_1.5.0_amd64.AppImage
[ -f "$ZUNO" ] || curl -fL -o "$ZUNO" https://github.com/noFAYZ/zuno/releases/download/v1.5.0/Zuno_1.5.0_amd64.AppImage
[ -f appimagetool.AppImage ] || curl -fL -o appimagetool.AppImage https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage
chmod +x "$ZUNO" appimagetool.AppImage

echo "Unpacking the official Zuno..."
rm -rf squashfs-root orig patched tool
./"$ZUNO" --appimage-extract >/dev/null
mv squashfs-root zuno-root
mkdir tool && (cd tool && ../appimagetool.AppImage --appimage-extract >/dev/null)

echo "Applying the mod..."
node "$HERE/tools/tauri-assets.mjs" extract zuno-root/usr/bin/zuno orig
node "$HERE/mod/apply-edits.mjs" orig patched "$HERE/mod/zuno-mod.js"
node "$HERE/tools/tauri-assets.mjs" patch zuno-root/usr/bin/zuno patched zuno.patched
cp zuno.patched zuno-root/usr/bin/zuno
cp "$HERE/appimage/AppRun" zuno-root/AppRun && chmod +x zuno-root/AppRun
rm -f zuno-root/.DirIcon && ln -s Zuno.png zuno-root/.DirIcon

echo "Packing the AppImage..."
OFFSET=$(./"$ZUNO" --appimage-offset)
head -c "$OFFSET" "$ZUNO" > runtime.bin
tool/squashfs-root/usr/bin/mksquashfs zuno-root fs.sqfs -comp zstd -b 128K -root-owned -noappend -quiet -no-progress
mkdir -p "$HOME/AppImages"
cat runtime.bin fs.sqfs > "$HOME/AppImages/Zuno-1.5.0-mod.AppImage"
chmod +x "$HOME/AppImages/Zuno-1.5.0-mod.AppImage"
rm -rf zuno-root orig patched tool fs.sqfs runtime.bin zuno.patched
echo "Done: $HOME/AppImages/Zuno-1.5.0-mod.AppImage"
