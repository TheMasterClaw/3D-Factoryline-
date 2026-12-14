"""Prints one JSON object describing a Blender job's progress and outputs.

Run inside the sandbox by the app on every poll: python3 job/status.py
"""

import json
import os

ROOT = os.environ.get("JOB_ROOT") or os.getcwd()
MAX_EVENTS = 150


def short(value, limit):
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    text = text.strip()
    return text if len(text) <= limit else text[:limit] + "…"


def tail(path, lines):
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            return [line.rstrip("\n") for line in handle.readlines()[-lines:] if line.strip()]
    except OSError:
        return []


def first(event, *keys):
    for key in keys:
        value = event.get(key)
        if value not in (None, ""):
            return value
    return None


def droid_events():
    out = {"sessionId": None, "model": None, "finalText": None, "usage": None, "events": []}
    path = os.path.join(ROOT, "job", "droid.jsonl")
    if not os.path.exists(path):
        return out
    events = []
    with open(path, encoding="utf-8", errors="replace") as handle:
        for line in handle:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if not isinstance(event, dict):
                continue
            kind = event.get("type")
            out["sessionId"] = out["sessionId"] or first(event, "session_id", "sessionId")
            if kind == "system":
                out["model"] = first(event, "model", "modelId") or out["model"]
            elif kind == "message":
                if event.get("role") != "user":
                    said = first(event, "text", "content", "message")
                    if said:
                        events.append({"kind": "say", "text": short(said, 1500)})
            elif kind == "tool_call":
                name = first(event, "toolName", "name", "tool") or "tool"
                params = first(event, "parameters", "input", "args", "arguments") or ""
                events.append({"kind": "tool", "text": f"{name}: {short(params, 400)}"})
            elif kind == "tool_result":
                if event.get("isError") or event.get("is_error") or event.get("error"):
                    detail = first(event, "value", "content", "error", "result") or ""
                    events.append({"kind": "error", "text": short(detail, 600)})
            elif kind in ("completion", "result"):
                out["finalText"] = first(event, "finalText", "result", "text", "content")
                out["usage"] = event.get("usage")
                if event.get("is_error") or event.get("subtype") == "error":
                    events.append({"kind": "error", "text": short(event, 600)})
            else:
                events.append({"kind": "other", "text": short(event, 300)})
    out["events"] = events[-MAX_EVENTS:]
    return out


def outputs():
    files = []
    base = os.path.join(ROOT, "out")
    for folder, _dirs, names in os.walk(base):
        for name in names:
            full = os.path.join(folder, name)
            rel = os.path.relpath(full, ROOT)
            try:
                files.append({"path": rel, "size": os.path.getsize(full)})
            except OSError:
                pass
    files.sort(key=lambda item: item["path"])
    return files[:300]


def result_json():
    path = os.path.join(ROOT, "out", "result.json")
    try:
        if os.path.getsize(path) > 200_000:
            return {"error": "out/result.json is over 200 KB."}
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        return {"error": f"out/result.json could not be read: {error}"}


def exit_code():
    try:
        with open(os.path.join(ROOT, "job", "exit-code"), encoding="utf-8") as handle:
            return int(handle.read().strip())
    except (OSError, ValueError):
        return None


def handoff():
    try:
        with open(os.path.join(ROOT, "job", "handoff.json"), encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def title():
    try:
        with open(os.path.join(ROOT, "job", "job.json"), encoding="utf-8") as handle:
            return json.load(handle).get("title")
    except (OSError, ValueError):
        return None


status = droid_events()
status.update(
    {
        "title": title(),
        "exitCode": exit_code(),
        "progress": tail(os.path.join(ROOT, "job", "progress.log"), 40),
        "errors": tail(os.path.join(ROOT, "job", "droid.err"), 20) + tail(os.path.join(ROOT, "job", "setup.log"), 10),
        "files": outputs(),
        "result": result_json(),
        "handoff": handoff(),
    }
)
print(json.dumps(status, ensure_ascii=False))
