#!/usr/bin/env python3
"""3D test suite: rig generation, Equip, Fit check, renders, and GLB output, on local Blender.

Needs only python3 and Blender 4.0 or later (BLENDER_BIN or `blender` on PATH). No npm, no keys,
no credits. Built so a Factory Droid can run it in its own Blender:

  python3 tests/3d/run_suite.py                 offline suite (generated rigs, about 2 minutes)
  python3 tests/3d/run_suite.py --live 3        also fit-check 3 real Greenwood rigs from LOAR
  python3 tests/3d/run_suite.py --only loar     cases whose id contains "loar"
  python3 tests/3d/run_suite.py --out /tmp/t3d  where results go (default tests/3d/out)

Writes <out>/summary.json and <out>/SUMMARY.md, keeps every case's report and renders, and
exits 1 if any check fails. `npm run bench` is the separate quality scoreboard on real meshes;
this suite is pass/fail correctness.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
EQUIP = ROOT / "scripts" / "blender" / "equip.py"
FIT = ROOT / "scripts" / "blender" / "fit_check.py"
MAKE_RIG = HERE / "make_rig.py"
COVERAGE = HERE / "coverage.py"
WREN = ROOT / "public" / "models" / "wren-under-test.glb"
SNAPSHOT = ROOT / "data" / "loar-snapshot.json"
LOAR = os.environ.get("LOAR_API_BASE_URL", "https://api.loar.fun").rstrip("/")
UNIVERSE = "0xe9195753dbf2933d6fd2f71227f900af914428dd"
MIN_COVERAGE = 0.01

# Rigs the suite builds, and the hand bone Equip must pick on each.
RIG_CASES = [
    {"id": "rig-ue", "scheme": "ue", "hand": "hand_r", "why": "Unreal mannequin names"},
    {"id": "rig-mixamo-walk", "scheme": "mixamo", "hand": "mixamorig:RightHand", "walk": True, "why": "Mixamo names with a Walk clip"},
    {"id": "rig-mixamo-plain", "scheme": "mixamo-plain", "hand": "RightHand", "why": "Mixamo names without prefix (Tripo mixamo spec)"},
    {"id": "rig-loar", "scheme": "loar", "hand": "R_Hand", "why": "LOAR puppet names (R_Hand, Spine02)"},
    {"id": "rig-rigify", "scheme": "rigify", "hand": "hand.R", "why": "Rigify names (hand.R, spine.003)"},
    {"id": "rig-loar-short", "scheme": "loar", "hand": "R_Hand", "height": 1.2, "why": "1.2 m body: bow must scale down"},
    {"id": "rig-ue-tall", "scheme": "ue", "hand": "hand_r", "height": 2.3, "why": "2.3 m body: bow must scale up"},
]


class Case:
    def __init__(self, case_id: str, why: str):
        self.id = case_id
        self.why = why
        self.checks: list[dict] = []
        self.info: dict = {}
        self.started = time.time()
        self.ended: float | None = None

    def done(self) -> "Case":
        self.ended = self.ended or time.time()
        return self

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        self.checks.append({"check": name, "ok": bool(ok), "detail": detail})
        return bool(ok)

    @property
    def ok(self) -> bool:
        return bool(self.checks) and all(c["ok"] for c in self.checks)

    def as_dict(self) -> dict:
        return {
            "id": self.id, "why": self.why, "ok": self.ok,
            "seconds": round((self.ended or time.time()) - self.started, 1),
            "info": self.info, "checks": self.checks,
        }


def blender_bin() -> str:
    found = os.environ.get("BLENDER_BIN") or shutil.which("blender")
    if not found:
        sys.exit("Blender not found. Install it (apt-get install blender) or set BLENDER_BIN.")
    return found


def run_blender(script: Path, args: list[str], log: Path, timeout: int = 600) -> tuple[int, str]:
    cmd = [blender_bin(), "--background", "--factory-startup", "--python-exit-code", "1", "--python", str(script), "--", *args]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        out = proc.stdout + proc.stderr
        code = proc.returncode
    except subprocess.TimeoutExpired as error:
        out = f"TIMEOUT after {timeout}s\n{error.stdout or ''}{error.stderr or ''}"
        code = 124
    log.write_text(f"$ {' '.join(cmd)}\n{out}")
    return code, out


def tail(text: str, lines: int = 12) -> str:
    return "\n".join(text.strip().splitlines()[-lines:])


def read_glb(path: Path) -> dict | None:
    """Parses a GLB container and returns its glTF JSON, or None if it is not a valid GLB 2.0 file."""
    try:
        data = path.read_bytes()
        magic, version, length = struct.unpack_from("<4sII", data, 0)
        if magic != b"glTF" or version != 2 or length != len(data):
            return None
        chunk_len, chunk_type = struct.unpack_from("<I4s", data, 12)
        if chunk_type != b"JSON":
            return None
        gltf = json.loads(data[20:20 + chunk_len])
        if 20 + chunk_len < len(data):
            bin_len, bin_type = struct.unpack_from("<I4s", data, 20 + chunk_len)
            gltf["_binBytes"] = bin_len if bin_type == b"BIN\x00" else 0
        return gltf
    except Exception:
        return None


def coverage(paths: list[Path], log: Path) -> dict:
    if not paths:
        return {}
    code, out = run_blender(COVERAGE, [str(p) for p in paths], log, timeout=300)
    match = re.search(r"^COVERAGE (.*)$", out, re.M)
    return json.loads(match.group(1)) if match else {}


def is_hand(name: str) -> bool:
    key = name.split(":")[-1].lower()
    side = key.startswith(("r_", "r.", "right", "l_", "l.", "left")) or key.endswith(("_r", ".r", "right", "_l", ".l", "left"))
    return side and ("hand" in key or "palm" in key)


def check_pipeline(case: Case, rig: Path, work: Path, expect_hand: str | None, expect_pass: bool | None, height: float | None) -> None:
    """Equip a bow onto `rig`, fit-check it, and assert everything the app relies on."""
    equipped = work / "equipped.glb"
    code, out = run_blender(EQUIP, ["--character", str(rig), "--out", str(equipped), "--gear", "bow"], work / "equip.log")
    if not case.check("equip exits 0", code == 0, tail(out)):
        return
    match = re.search(r"GREENWOOD equip bone=(\S+)", out)
    bone = match.group(1) if match else None
    case.info["equipBone"] = bone
    if expect_hand:
        case.check("equip picks the right-hand bone", bone == expect_hand, f"picked {bone}, expected {expect_hand}")
    else:
        case.check("equip picks a hand bone", bool(bone) and is_hand(bone), f"picked {bone}")

    gltf = read_glb(equipped)
    case.check("equipped.glb is valid GLB 2.0", gltf is not None)
    if gltf:
        names = [n.get("name", "") for n in gltf.get("nodes", [])]
        case.check("equipped.glb keeps the skeleton", bool(gltf.get("skins")), f"{len(gltf.get('skins', []))} skins")
        case.check("equipped.glb contains the bow", any("greenwood" in n.lower() or "bow" in n.lower() for n in names), ", ".join(names[:12]))

    fit_dir = work / "fit"
    code, out = run_blender(FIT, ["--character", str(equipped), "--out-dir", str(fit_dir), "--name", case.id, "--gear", "bow", "--note", "tests/3d"], work / "fit.log")
    if not case.check("fit_check exits 0", code == 0, tail(out)):
        return
    report_path = fit_dir / "report.json"
    if not case.check("fit_check writes report.json", report_path.exists()):
        return
    report = json.loads(report_path.read_text())
    check_report(case, report, fit_dir, height)
    if expect_pass is not None:
        last = report["attempts"][-1] if report.get("attempts") else {}
        case.check(
            "fit check passes" if expect_pass else "fit check fails",
            report.get("pass") is expect_pass,
            f"pass={report.get('pass')} after {len(report.get('attempts', []))} tries; last issues: {'; '.join(last.get('issues', [])[:2])}",
        )


def check_report(case: Case, report: dict, fit_dir: Path, height: float | None) -> None:
    """The report contract the board, the character page, and the sandbox route read."""
    for key, kind in (("pass", bool), ("needsHuman", bool), ("ship", bool), ("attempts", list), ("character", str), ("gear", str)):
        case.check(f"report.{key} is {kind.__name__}", isinstance(report.get(key), kind), repr(report.get(key))[:80])
    attempts = report.get("attempts") or []
    passed = report.get("pass")
    case.info.update({"pass": passed, "tries": len(attempts)})
    case.check("1 to 3 attempts", 1 <= len(attempts) <= 3, str(len(attempts)))
    case.check("attempts numbered 1..n", [a.get("try") for a in attempts] == list(range(1, len(attempts) + 1)))
    case.check("ship equals pass", report.get("ship") == passed)
    case.check("needsHuman is not pass", report.get("needsHuman") == (not passed))
    case.check("pass is the last attempt's result", bool(attempts) and attempts[-1].get("pass") == passed)
    case.check("only the last attempt can pass", all(not a.get("pass") for a in attempts[:-1]))
    glb = fit_dir / "equipped-pass.glb"
    if passed:
        case.check("a pass writes equipped-pass.glb", report.get("glb") == "equipped-pass.glb" and glb.exists())
        shipped = read_glb(glb) if glb.exists() else None
        case.check("equipped-pass.glb is valid GLB with skeleton", bool(shipped and shipped.get("skins")))
    else:
        case.check("a fail writes no equipped-pass.glb", report.get("glb") is None and not glb.exists())

    for attempt in attempts:
        label = f"try {attempt.get('try')}"
        poses = attempt.get("poses") or {}
        case.check(f"{label} measures idle, armsUp, walk", {"idle", "armsUp", "walk"} <= set(poses), str(poses))
        case.check(f"{label} lists fixes so far", len(attempt.get("fixesApplied", [])) == attempt.get("try", 1) - 1, str(attempt.get("fixesApplied")))
        if attempt.get("pass"):
            case.check(f"{label} passing means zero overlap in every pose", all(v == 0 for v in poses.values()), str(poses))
            case.check(f"{label} passing means no issues", not attempt.get("issues"), "; ".join(attempt.get("issues", [])))
        else:
            case.check(f"{label} failing names an issue", bool(attempt.get("issues")))
        renders = attempt.get("renders") or {}
        case.check(f"{label} renders front, side, back", set(renders) >= {"front", "side", "back"} and all((fit_dir / f).exists() for f in renders.values()), str(renders))

    last = attempts[-1] if attempts else {}
    gear = last.get("gear") or {}
    case.info.update({"finalBone": gear.get("bone"), "bowLengthM": gear.get("longestM"), "bodyHeightM": gear.get("bodyHeightM"), "poses": [a.get("poses") for a in attempts]})
    body = gear.get("bodyHeightM")
    if height and isinstance(body, (int, float)):
        case.check("measured body height matches the rig", abs(body - height) <= 0.15 * height, f"{body} m vs {height} m")
    if passed and isinstance(body, (int, float)) and isinstance(gear.get("longestM"), (int, float)):
        ratio = gear["longestM"] / body
        case.check("bow is 0.35x to 0.8x body height", 0.35 <= ratio <= 0.8, f"{gear['longestM']} m on {body} m = {ratio:.2f}x")

    final = [fit_dir / f for f in (last.get("renders") or {}).values()]
    cov = coverage(final, fit_dir.parent / "coverage.log")
    values = {Path(k).name: v.get("coverage") for k, v in cov.items()}
    case.info["coverage"] = values
    case.check(f"final renders are not blank (>= {MIN_COVERAGE:.0%})", bool(values) and all(isinstance(v, float) and v >= MIN_COVERAGE for v in values.values()), str(values))


def rig_case(spec: dict, out: Path) -> Case:
    case = Case(spec["id"], spec["why"])
    work = out / spec["id"]
    work.mkdir(parents=True, exist_ok=True)
    rig = work / "rig.glb"
    args = ["--scheme", spec["scheme"], "--out", str(rig), "--height", str(spec.get("height", 1.8))]
    if spec.get("walk"):
        args.append("--walk-clip")
    code, out_text = run_blender(MAKE_RIG, args, work / "make_rig.log")
    if not case.check("rig builds", code == 0 and rig.exists(), tail(out_text)):
        return case
    gltf = read_glb(rig)
    if spec.get("walk"):
        case.check("rig carries its Walk clip", bool(gltf) and any(a.get("name") == "Walk" for a in gltf.get("animations", [])))
    check_pipeline(case, rig, work, spec["hand"], True, spec.get("height", 1.8))
    return case


def negative_cases(out: Path):

    case = Case("no-hand-bone", "Equip must refuse a rig with no hand bone and say why")
    work = out / case.id
    work.mkdir(parents=True, exist_ok=True)
    run_blender(MAKE_RIG, ["--scheme", "ue", "--no-hands", "--out", str(work / "rig.glb")], work / "make_rig.log")
    code, text = run_blender(EQUIP, ["--character", str(work / "rig.glb"), "--out", str(work / "equipped.glb"), "--gear", "bow"], work / "equip.log")
    case.check("equip exits non-zero", code != 0, f"exit {code}")
    case.check("equip explains: no hand bone", "No hand bone found" in text, tail(text, 3))
    case.check("equip writes no file", not (work / "equipped.glb").exists())
    yield case.done()

    case = Case("no-armature", "Equip must refuse a body with no skeleton")
    work = out / case.id
    work.mkdir(parents=True, exist_ok=True)
    run_blender(MAKE_RIG, ["--no-armature", "--out", str(work / "rig.glb")], work / "make_rig.log")
    code, text = run_blender(EQUIP, ["--character", str(work / "rig.glb"), "--out", str(work / "equipped.glb"), "--gear", "bow"], work / "equip.log")
    case.check("equip exits non-zero", code != 0, f"exit {code}")
    case.check("equip explains: no armature", "No armature" in text, tail(text, 3))
    yield case.done()

    case = Case("no-gear", "Fit check must refuse a character with no gear")
    work = out / case.id
    work.mkdir(parents=True, exist_ok=True)
    run_blender(MAKE_RIG, ["--scheme", "loar", "--out", str(work / "rig.glb")], work / "make_rig.log")
    code, text = run_blender(FIT, ["--character", str(work / "rig.glb"), "--out-dir", str(work / "fit"), "--gear", "bow"], work / "fit.log")
    case.check("fit_check exits non-zero", code != 0, f"exit {code}")
    case.check("fit_check explains: no gear", "no gear mesh" in text, tail(text, 3))
    case.check("fit_check writes no passing GLB", not (work / "fit" / "equipped-pass.glb").exists())
    yield case.done()


def wren_case(out: Path) -> Case:
    case = Case("wren-stand-in", "Wren's CC0 stand-in (already holds a bow) must still pass, as the recorded report says")
    work = out / case.id
    work.mkdir(parents=True, exist_ok=True)
    if not case.check("stand-in GLB exists", WREN.exists(), str(WREN)):
        return case
    fit_dir = work / "fit"
    code, text = run_blender(FIT, ["--character", str(WREN), "--out-dir", str(fit_dir), "--name", "Wren Ashby", "--gear", "bow"], work / "fit.log")
    if not case.check("fit_check exits 0", code == 0, tail(text)):
        return case
    report = json.loads((fit_dir / "report.json").read_text())
    check_report(case, report, fit_dir, None)
    recorded = ROOT / "public" / "fitcheck" / "wren" / "report.json"
    expected = json.loads(recorded.read_text()).get("pass") if recorded.exists() else True
    case.check("matches the recorded report's pass value", report.get("pass") == expected, f"now {report.get('pass')}, recorded {expected}")
    return case


def loar_rigs(count: int) -> list[tuple[str, str]]:
    """Picks `count` Greenwood characters that have a rigged LOAR model, spread across the list."""
    jobs = json.loads(SNAPSHOT.read_text())["jobs"]
    rigged = [j for j in jobs if "model" not in j["gaps"] and "rig" not in j["gaps"]]
    if not rigged or count <= 0:
        return []
    step = max(1, len(rigged) // count)
    return [(j["id"], j["name"]) for j in rigged[::step][:count]]


def fetch_loar_rig(entity_id: str, dest: Path) -> str:
    query = urllib.parse.quote(json.dumps({"0": {"entityId": entity_id, "universeAddress": UNIVERSE}}))
    with urllib.request.urlopen(f"{LOAR}/trpc/entities.get?batch=1&input={query}", timeout=30) as response:
        data = json.load(response)[0]["result"]["data"]
    puppet = (data.get("metadata") or {}).get("puppet") or {}
    url = puppet.get("riggedModelUrl") or puppet.get("webRiggedModelUrl")
    if not url:
        raise RuntimeError("no rigged model on LOAR")
    host = urllib.parse.urlparse(url).hostname or ""
    if not host.endswith("firebasestorage.googleapis.com"):
        raise RuntimeError(f"unexpected model host {host}")
    with urllib.request.urlopen(url, timeout=120) as response:
        blob = response.read(20_000_001)
    if len(blob) > 20_000_000:
        raise RuntimeError("model over 20 MB")
    dest.write_bytes(blob)
    return data.get("name", entity_id)


def live_cases(count: int, out: Path):
    for entity_id, name in loar_rigs(count):
        case = Case(f"live-{re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')}", f"Real LOAR rig: {name} ({entity_id})")
        work = out / case.id
        work.mkdir(parents=True, exist_ok=True)
        rig = work / "rig.glb"
        try:
            fetch_loar_rig(entity_id, rig)
            case.check("LOAR rig downloads", True, f"{rig.stat().st_size} bytes")
        except Exception as error:
            case.check("LOAR rig downloads", False, str(error))
            yield case.done()
            continue
        gltf = read_glb(rig)
        case.check("LOAR file is valid GLB with skeleton", bool(gltf and gltf.get("skins")))
        # Real rigs are not expected to pass; the checks are the report contract and honest renders.
        check_pipeline(case, rig, work, None, None, None)
        yield case.done()


def summarize(cases: list[Case], out: Path, started: float, blender_version: str) -> int:
    failed = [c for c in cases if not c.ok]
    summary = {
        "ok": not failed,
        "blender": blender_version,
        "seconds": round(time.time() - started, 1),
        "cases": [c.as_dict() for c in cases],
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2))
    lines = [
        f"# 3D test suite: {'PASS' if not failed else 'FAIL'}",
        "",
        f"{len(cases) - len(failed)} of {len(cases)} cases pass. {blender_version}. {summary['seconds']}s.",
        "",
        "| Case | Result | Fit | Tries | Bone (equip → final) | Coverage | Why |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for c in cases:
        i = c.info
        fit = "" if "pass" not in i else ("pass" if i["pass"] else "needs human")
        cov = ", ".join(f"{v:.0%}" for v in (i.get("coverage") or {}).values() if isinstance(v, float))
        bones = " → ".join(b for b in (i.get("equipBone"), i.get("finalBone")) if b)
        lines.append(f"| {c.id} | {'ok' if c.ok else '**FAIL**'} | {fit} | {i.get('tries', '')} | {bones} | {cov} | {c.why} |")
    if failed:
        lines += ["", "## Failed checks", ""]
        for c in failed:
            for chk in c.checks:
                if not chk["ok"]:
                    detail = chk["detail"].replace("\n", " ⏎ ")[:400]
                    lines.append(f"- **{c.id}**: {chk['check']}. {detail}")
    text = "\n".join(lines) + "\n"
    (out / "SUMMARY.md").write_text(text)
    print(text)
    print(f"Results: {out}")
    return 0 if not failed else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", default=str(HERE / "out"))
    parser.add_argument("--only", default="", help="run cases whose id contains this text")
    parser.add_argument("--live", type=int, default=0, metavar="N", help="also fit-check N real LOAR rigs (needs network)")
    args = parser.parse_args()

    out = Path(args.out).resolve()
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    version = subprocess.run([blender_bin(), "--version"], capture_output=True, text=True).stdout.splitlines()[0].strip()
    print(f"{version} · results in {out}")
    started = time.time()

    plan = [("rig", spec) for spec in RIG_CASES] + [("negative", None), ("wren", None)]
    cases: list[Case] = []
    for kind, spec in plan:
        before = len(cases)
        if kind == "rig":
            if args.only and args.only not in spec["id"]:
                continue
            cases.append(rig_case(spec, out).done())
        elif kind == "negative":
            batch = [c for c in ("no-hand-bone", "no-armature", "no-gear") if not args.only or args.only in c]
            if batch:
                cases += [c for c in negative_cases(out) if c.id in batch]
        elif kind == "wren" and (not args.only or args.only in "wren-stand-in"):
            cases.append(wren_case(out).done())
        for case in cases[before:]:
            print(f"  {'ok  ' if case.ok else 'FAIL'} {case.id} ({case.as_dict()['seconds']}s)")
    if args.live:
        for case in live_cases(args.live, out):
            if not args.only or args.only in case.id:
                cases.append(case)
                print(f"  {'ok  ' if case.ok else 'FAIL'} {case.id} ({case.as_dict()['seconds']}s)")
    if not cases:
        sys.exit(f"No case matches --only {args.only!r}.")
    return summarize(cases, out, started, version)


if __name__ == "__main__":
    sys.exit(main())
