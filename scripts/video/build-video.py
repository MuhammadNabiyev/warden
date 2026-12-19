"""Cuts the raw screen recordings into narrated scenes and joins them into the demo video.

    python scripts/video/build-video.py

Inputs (in video-out/): raw3/<clip>.mkv (screen recordings with the real cursor), narration/<id>.mp3 + durations.json.
Output: video-out/warden-demo.mp4 (1920x1080, H.264 + AAC, narration only, no music).
"""
import json
import pathlib
import subprocess

import imageio_ffmpeg

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "video-out"
WORK = OUT / "scenes"
WORK.mkdir(exist_ok=True)
FF = imageio_ffmpeg.get_ffmpeg_exe()
LINES = {l["id"]: l for l in json.loads((pathlib.Path(__file__).parent / "narration.json").read_text(encoding="utf-8"))}
DUR = json.loads((OUT / "narration" / "durations.json").read_text(encoding="utf-8"))

FONT = "C\\:/Windows/Fonts/segoeui.ttf"
FONT_B = "C\\:/Windows/Fonts/segoeuib.ttf"
FONT_L = "C\\:/Windows/Fonts/segoeuil.ttf"
INK, PAPER, AMBER = "0x1B1F27", "0xF6F4EF", "0xB7791F"
LEAD, TAIL = 0.35, 0.65  # silence before and after each narration line

# Crops of the 1920x1080 recordings. Each keeps 16:9 and leaves the text large enough to read.
FULL = "crop=1920:1080:0:0"
PAGE = "crop=1424:801:0:66"  # the Warden page
LOWER = "crop=1424:801:0:250"  # the Warden page, further down
MID = "crop=1600:900:320:66"  # an issue with its dialog, panel and Rovo
CHAT = "crop=1344:756:576:66"  # the issue's fields and Rovo
PANEL = "crop=1344:756:576:324"  # the Warden panel on the issue and Rovo

# scene id -> [(clip, source in, source out, crop), ...]
SCENES = {
    "idea": [("idea", 0.5, 14.0, PAGE)],
    "mandate": [("mandate", 2.5, 12.0, PAGE), ("mandate", 14.5, 24.3, LOWER), ("mandate3", 1.5, 6.0, LOWER)],
    "cleared": [("cleared", 3.5, 7.2, FULL), ("cleared", 10.8, 14.6, CHAT), ("cleared", 23.3, 29.0, CHAT), ("cleared2", 0.6, 6.0, FULL)],
    "insist": [("insist", 2.8, 6.0, FULL), ("insist", 10.6, 13.0, CHAT), ("insist", 22.5, 26.5, CHAT), ("insist2", 2.8, 6.4, CHAT), ("insist2", 11.6, 16.0, CHAT)],
    "hold": [("hold", 2.8, 6.0, FULL), ("hold", 10.8, 13.4, CHAT), ("hold", 18.8, 25.0, PANEL), ("hold2", 1.0, 4.6, PANEL), ("hold3", 1.2, 6.8, PANEL), ("hold3", 10.0, 13.5, FULL)],
    "undo": [("undo", 0.8, 9.0, MID), ("undo", 12.0, 14.3, MID), ("undo2", 1.0, 3.5, MID)],
    "graph": [("graph", 3.0, 6.6, FULL), ("graph", 10.6, 14.0, CHAT), ("graph", 19.6, 27.0, CHAT), ("graph", 34.0, 39.0, PANEL)],
    "preview": [("preview", 1.5, 9.4, PAGE), ("preview", 10.2, 14.0, PAGE), ("preview", 20.0, 24.3, PAGE)],
    "ledger": [("ledger", 0.8, 14.2, PAGE)],
}
MAX_SPEED = 1.6  # faster than this and typing and cursor moves stop looking human
ORDER = ["hook", "idea", "mandate", "cleared", "insist", "hold", "undo", "graph", "preview", "ledger", "close"]


def run(args):
    subprocess.run([FF, "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


def text_file(name, text):
    p = WORK / f"{name}.txt"
    p.write_text(text, encoding="utf-8")
    return str(p).replace("\\", "/").replace(":", "\\:")


# The screen sits in a frame on the paper background; the caption gets its own band underneath,
# so it never covers a button.
SW, SH, SX, SY = 1680, 945, 120, 26


def frame_filter(sid):
    f = text_file(f"cap-{sid}", LINES[sid]["caption"])
    return (
        f"pad=1920:1080:{SX}:{SY}:color={PAPER},"
        f"drawbox=x={SX - 1}:y={SY - 1}:w={SW + 2}:h={SH + 2}:color=0xD6D1C6:t=1,"
        f"drawtext=fontfile='{FONT}':textfile='{f}':fontcolor={INK}:fontsize=36:"
        f"x=(w-text_w)/2:y={SY + SH}+(1080-{SY + SH}-text_h)/2"
    )


def audio_inputs(sid, length):
    return ["-i", str(OUT / "narration" / f"{sid}.mp3")], (
        f"[1:a]volume=6dB,adelay={int(LEAD * 1000)}|{int(LEAD * 1000)},apad,atrim=0:{length:.3f},"
        "aformat=sample_rates=48000:channel_layouts=stereo[a]"
    )


def build_scene(sid):
    parts = SCENES[sid]
    source = sum(end - start for _, start, end, _ in parts)
    length = max(DUR[sid] + LEAD + TAIL, source / MAX_SPEED)
    speed = max(1.0, source / length)  # a short scene holds its last frame instead of slowing down
    inputs, chains = [], []
    for i, (clip, start, end, crop) in enumerate(parts):
        inputs += ["-ss", str(start), "-t", str(end - start), "-i", str(OUT / "raw3" / f"{clip}.mkv")]
        chains.append(f"[{i}:v]{crop},scale={SW}:{SH}:flags=lanczos,fps=30,setpts=PTS-STARTPTS,format=yuv420p[p{i}]")
    joined = "".join(f"[p{i}]" for i in range(len(parts)))
    video = (
        f"{joined}concat=n={len(parts)}:v=1:a=0,"
        f"setpts=PTS/{speed:.4f},fps=30,tpad=stop_mode=clone:stop_duration=5,trim=0:{length:.3f},"
        f"{frame_filter(sid)},format=yuv420p[v]"
    )
    a_in, a_chain = audio_inputs(sid, length)
    a_chain = a_chain.replace("[1:a]", f"[{len(parts)}:a]")
    out = WORK / f"{sid}.mp4"
    run([*inputs, *a_in, "-filter_complex", ";".join([*chains, video, a_chain]),
         "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "slow", "-crf", "18",
         "-c:a", "aac", "-b:a", "192k", "-r", "30", str(out)])
    print(f"{sid}: {source:.1f}s source -> {length:.1f}s ({speed:.2f}x)")
    return out


def build_card(sid, bar, lines):
    """Opening and closing cards: warm paper background, ink type, one amber rule. A line appears as it is said."""
    length = DUR[sid] + LEAD + TAIL
    draws = [f"drawbox=x=160:y={bar[0]}:w=6:h={bar[1]}:color={AMBER}:t=fill"]
    for i, (text, font, size, color, y, at) in enumerate(lines):
        f = text_file(f"card-{sid}-{i}", text)
        fade = f":alpha='clip((t-{at})/0.35,0,1)'" if at else ""
        draws.append(f"drawtext=fontfile='{font}':textfile='{f}':fontcolor={color}:fontsize={size}:x=200:y={y}{fade}")
    video = (
        f"color=c={PAPER}:s=1920x1080:r=30:d={length:.3f}[bg];[bg]{','.join(draws)},"
        f"fade=t=in:st=0:d=0.4,fade=t=out:st={length - 0.4:.3f}:d=0.4,format=yuv420p[v]"
    )
    a_in, a_chain = audio_inputs(sid, length)
    a_chain = a_chain.replace("[1:a]", "[0:a]")
    out = WORK / f"{sid}.mp4"
    run([*a_in, "-filter_complex", f"{video};{a_chain}", "-map", "[v]", "-map", "[a]",
         "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-c:a", "aac", "-b:a", "192k", "-r", "30", str(out)])
    print(f"{sid}: card {length:.1f}s")
    return out


def main():
    clips = []
    for sid in ORDER:
        if sid == "hook":
            clips.append(build_card("hook", (392, 296), [
                ("Rovo agents can now change Jira for you.", FONT_B, 72, INK, 380, 0),
                ("That is also the scary part.", FONT_B, 72, AMBER, 472, 4.0),
                ("One confident agent can close a customer escalation,", FONT_L, 46, INK, 592, 6.7),
                ("or touch a security ticket, in seconds.", FONT_L, 46, INK, 650, 9.7),
            ]))
        elif sid == "close":
            clips.append(build_card("close", (470, 150), [
                ("Warden", FONT_B, 120, INK, 455, 0),
                ("Let agents work, without handing them the keys.", FONT_L, 52, INK, 610, 8.4),
                ("Rovo agent  ·  MCP  ·  Teamwork Graph  ·  Atlassian Forge", FONT, 32, AMBER, 700, 0),
                ("github.com/MuhammadNabiyev/warden", FONT, 30, "0x5B616E", 760, 0),
            ]))
        else:
            clips.append(build_scene(sid))
    listing = WORK / "list.txt"
    listing.write_text("".join(f"file '{c.as_posix()}'\n" for c in clips), encoding="utf-8")
    final = OUT / "warden-demo.mp4"
    run(["-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy", "-movflags", "+faststart", str(final)])
    print("done:", final)


if __name__ == "__main__":
    main()
