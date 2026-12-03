# --- Zuno mod: prefer the system's WebKitGTK / GTK / GStreamer --------------------------------
# The media plugins bundled in the AppImage (from the Ubuntu 22.04 build machine) cannot play
# YouTube video, so the music-video backdrop stays black with them. A desktop that has
# WebKitGTK 4.1 installed (Fedora, Bazzite, Arch, recent Ubuntu...) gets its own libraries
# instead. The system WebKit needs its DMA-BUF renderer kept on, or on NVIDIA the window only
# repaints under the mouse. Set ZUNO_BUNDLED_LIBS=1 to use the bundled libraries.
if [ -z "${ZUNO_BUNDLED_LIBS:-}" ]; then
  for libdir in /usr/lib64 /usr/lib/x86_64-linux-gnu /usr/lib; do
    if [ -e "$libdir/libwebkit2gtk-4.1.so.0" ] && [ -e "$libdir/libgstreamer-1.0.so.0" ] && [ -e "$libdir/libgtk-3.so.0" ]; then
      export LD_LIBRARY_PATH="$libdir${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
      export APPDIR="${APPDIR:-$this_dir}"
      export WEBKIT_DISABLE_DMABUF_RENDERER="${WEBKIT_DISABLE_DMABUF_RENDERER:-0}"
      echo "[zuno-mod] using system WebKitGTK/GStreamer from $libdir" >&2
      exec "$this_dir/usr/bin/zuno" "$@"
    fi
  done
  echo "[zuno-mod] system WebKitGTK 4.1 not found; using the bundled libraries" >&2
fi
# ----------------------------------------------------------------------------------------------
