# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

# /// script
# requires-python = ">=3.9"
# ///

"""Capture a screenshot storyboard of the payment checkout UI states.

    uv run browser/components/paymentcheckout/test/storyboard.py

Writes PNGs and an index.html to browser/components/paymentcheckout/storyboard/,
which is ignored by git. Extra arguments are passed to ./mach mochitest.
"""

import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

COMPONENT = Path(__file__).resolve().parent.parent
TOPSRCDIR = COMPONENT.parent.parent.parent
TEST = COMPONENT / "test" / "browser" / "browser_paymentcheckout_storyboard.js"
OUTPUT = COMPONENT / "storyboard"


def load_server():
    spec = importlib.util.spec_from_file_location(
        "paymentcheckout_serve", COMPONENT / "test" / "server" / "serve.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    server, port = load_server().start()
    env = dict(
        os.environ,
        MOZ_PAYMENTCHECKOUT_STORYBOARD=str(OUTPUT),
        MOZ_PAYMENTCHECKOUT_DEMO_PORT=str(port),
    )
    try:
        result = subprocess.run(
            [
                sys.executable,
                str(TOPSRCDIR / "mach"),
                "mochitest",
                # Hide the striped "remote control" URL bar shown under automation.
                "--setpref",
                "browser.chrome.disableRemoteControlCueForTests=true",
                *sys.argv[1:],
                str(TEST.relative_to(TOPSRCDIR)),
            ],
            cwd=TOPSRCDIR,
            env=env,
            check=False,
        )
    finally:
        server.shutdown()
    if result.returncode == 0:
        encode_videos()
        print(f"\nStoryboard: {OUTPUT / 'index.html'}")
    sys.exit(result.returncode)


def encode_videos():
    """Encode the recorded frames into one video per journey plus a combined
    walkthrough, then delete the frames."""
    video = OUTPUT / "video"
    manifest = video / "manifest.json"
    if not manifest.exists() or not shutil.which("ffmpeg"):
        print("Skipping videos: no recording, or ffmpeg isn't installed.")
        return
    encoded = []
    for section in json.loads(manifest.read_text()):
        frames = video / "frames" / section["id"] / "list.txt"
        out = video / f"{section['id']}.mp4"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-loglevel",
                "error",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(frames),
                "-vf",
                "scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30,format=yuv420p",
                "-c:v",
                "libx264",
                "-preset",
                "medium",
                "-crf",
                "20",
                "-movflags",
                "+faststart",
                str(out),
            ],
            check=True,
        )
        encoded.append(out)
    concat = video / "walkthrough.txt"
    concat.write_text("".join(f"file '{p.name}'\n" for p in encoded))
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(concat),
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            str(video / "walkthrough.mp4"),
        ],
        check=True,
    )
    concat.unlink()
    shutil.rmtree(video / "frames")
    print(f"Videos: {video}")


if __name__ == "__main__":
    main()
