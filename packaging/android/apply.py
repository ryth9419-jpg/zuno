"""Adds Zuno's Android pieces to the project `tauri android init` generates (run from the repo root)."""
import pathlib, re, shutil, sys

root = pathlib.Path("src-tauri/gen/android/app/src/main")
package_dir = next(root.joinpath("java").rglob("MainActivity.kt")).parent
here = pathlib.Path(__file__).parent
shutil.copy(here / "MainActivity.kt", package_dir / "MainActivity.kt")
shutil.copy(here / "ZunoMedia.kt", package_dir / "ZunoMedia.kt")

# Zuno's ghost launcher icon (src-tauri/icons/android), in place of the default Tauri one.
icons = pathlib.Path("src-tauri/icons/android")
for source in icons.rglob("*"):
    if source.is_file():
        target = root / "res" / source.relative_to(icons)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(source, target)

# Android crops the icon's foreground to a shape and zooms it; the ghost filled the whole tile and
# lost its edges. An inset keeps it inside the visible area with a margin.
adaptive = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
  <background android:drawable="@color/ic_launcher_background"/>
  <foreground>
    <inset android:drawable="@mipmap/ic_launcher_foreground" android:inset="18%"/>
  </foreground>
</adaptive-icon>
"""
for name in ("ic_launcher.xml", "ic_launcher_round.xml"):
    (root / "res" / "mipmap-anydpi-v26" / name).write_text(adaptive)

manifest = root / "AndroidManifest.xml"
text = manifest.read_text()
permissions = [
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
    "android.permission.WAKE_LOCK",
    "android.permission.POST_NOTIFICATIONS",
]
for permission in permissions:
    if permission not in text:
        text = text.replace("<application", f'<uses-permission android:name="{permission}" />\n    <application', 1)
service = '<service android:name=".ZunoMediaService" android:exported="false" android:foregroundServiceType="mediaPlayback" />'
if "ZunoMediaService" not in text:
    text = text.replace("</application>", f"    {service}\n    </application>", 1)
# Saved songs and videos are served from a local http://127.0.0.1 server inside the app.
text = re.sub(r'android:usesCleartextTraffic="[^"]*"', 'android:usesCleartextTraffic="true"', text)
if "usesCleartextTraffic" not in text:
    text = text.replace("<application", '<application android:usesCleartextTraffic="true"', 1)
manifest.write_text(text)
print("patched", package_dir, manifest)
