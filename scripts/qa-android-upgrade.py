"""Offline acceptance tests for the v2.0.4 to v2.0.5 upgrade on a disposable AVD."""
import os
import re
import subprocess
import time
from pathlib import Path
from xml.etree import ElementTree as ET

PKG = "cn.edu.gdou.schedule"
ADB = ["adb", "-s", "emulator-5554"]
EVIDENCE = Path("qa-results")

def adb(*args):
    return subprocess.run([*ADB, *args], check=True, text=True, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, encoding="utf-8", timeout=25).stdout

def dump():
    adb("shell", "uiautomator", "dump", "/sdcard/gdou-qa-window.xml")
    content = adb("shell", "cat", "/sdcard/gdou-qa-window.xml")
    return ET.fromstring(content)

def labels(node):
    return [node.get("text", "").strip(), node.get("content-desc", "").strip()]

def same_label(value, expected):
    return value == expected or value.startswith(expected + ",") or value.startswith(expected + "\uff0c")

def node_for(tree, label, selected=None):
    parent = {c: p for p in tree.iter() for c in p}
    for child in tree.iter("node"):
        if child.get("package") != PKG or not any(same_label(v, label) for v in labels(child)):
            continue
        n = child
        while n is not None and n.get("package") == PKG:
            if n.get("clickable") == "true":
                if selected is None or n.get("selected") == ("true" if selected else "false"):
                    return n
            n = parent.get(n)
    return None

def expect(check, description, retries=12):
    last = None
    for _ in range(retries):
        try:
            last = dump()
            match = check(last)
            if match is not None and match is not False:
                return last, match
        except (subprocess.SubprocessError, ET.ParseError):
            pass
        time.sleep(1)
    if last is not None:
        ET.ElementTree(last).write(EVIDENCE / "last-failed-ui.xml", encoding="utf-8")
        print("Last UI labels:", [t for n in last.iter("node") if n.get("package") == PKG
                                 for t in labels(n) if t][:55])
    raise AssertionError(description)

def tap(label):
    _, n = expect(lambda t: node_for(t, label), f"button not found: {label}")
    x1, y1, x2, y2 = map(int, re.findall(r"\d+", n.get("bounds", "")))
    assert x1 < x2 and y1 < y2, f"unusable bounds for {label}"
    adb("shell", "input", "tap", str((x1+x2)//2), str((y1+y2)//2))

def select(label):
    tap(label)
    expect(lambda t: node_for(t, label, True), f"navigation did not select: {label}")

def start(*args):
    result = adb("shell", "am", "start", "-W", *args)
    print(result.strip())
    assert "Status: ok" in result, "activity did not launch"

def current_week(tree):
    for n in tree.iter("node"):
        for v in labels(n):
            m = re.match(r"\u5f53\u524d\u7b2c(\d+)\u5468", v)
            if m:
                return int(m[1])
    return None

def no_sample_button(tree):
    return node_for(tree, "\u52a0\u8f7d\u6d77\u5927\u793a\u4f8b\u6570\u636e\u4f53\u9a8c\u8bfe\u8868 / \u60c5\u4fa3\u540c\u5c4f / \u7ee9\u70b9") is None

def snapshot(tree, name):
    ET.ElementTree(tree).write(EVIDENCE / f"{name}.xml", encoding="utf-8")

start("-n", PKG + "/.MainActivity")
t, _ = expect(lambda t: node_for(t, "\u8bfe\u8868", True), "schedule tab did not load; possible startup crash")
snapshot(t, "first-launch")
print("PASS cold launch and initial schedule tab")
if os.environ.get("GDOU_QA_UPGRADE") == "1":
    t, _ = expect(lambda t: no_sample_button(t) and current_week(t), "saved sample data missing after upgrade")
    snapshot(t, "retained-after-upgrade")
    print("PASS previously imported sample schedule retained after signed APK upgrade")
else:
    tap("\u52a0\u8f7d\u6d77\u5927\u793a\u4f8b\u6570\u636e\u4f53\u9a8c\u8bfe\u8868 / \u60c5\u4fa3\u540c\u5c4f / \u7ee9\u70b9")
    t, _ = expect(lambda t: no_sample_button(t) and current_week(t), "sample schedule not loaded")
    snapshot(t, "sample-loaded")
    print("PASS imported bundled offline demo data")
initial = current_week(t)
delta = -1 if initial > 1 else 1
tap("\u4e0a\u4e00\u5468" if delta == -1 else "\u4e0b\u4e00\u5468")
expect(lambda t: current_week(t) == initial + delta, "week did not change")
tap("\u4e0b\u4e00\u5468" if delta == -1 else "\u4e0a\u4e00\u5468")
expect(lambda t: current_week(t) == initial, "week did not restore")
print("PASS schedule previous/next week")

for label in ("\u8003\u8bd5", "\u7ee9\u70b9\u5b66\u5206", "\u95f9\u949f\u65e5\u5386", "\u5173\u4e8e\u8bbe\u7f6e"):
    select(label)
    print("PASS tab:", label)

adb("shell", "input", "keyevent", "KEYCODE_HOME")
time.sleep(2)
start("-a", "android.intent.action.VIEW", "-d", "gdouschedule://schedule", "-p", PKG)
expect(lambda t: node_for(t, "\u8bfe\u8868", True), "deep link did not foreground the schedule tab")
print("PASS background resume through schedule deep link")

adb("shell", "am", "force-stop", PKG)
start("-n", PKG + "/.MainActivity")
t, _ = expect(lambda t: node_for(t, "\u8bfe\u8868", True) and no_sample_button(t) and current_week(t),
              "demo schedule was not retained on restart")
snapshot(t, "after-restart")
print("PASS sample schedule survives full process restart")
assert adb("shell", "pidof", PKG).strip(), "app process absent after restart"
crashes = adb("logcat", "-d", "-b", "crash")
assert PKG not in crashes, "Android crash buffer reports an app crash"
all_logs = adb("logcat", "-d", "-s", "ActivityManager", "ReactNativeJS")
assert f"ANR in {PKG}" not in all_logs, "Android reported application not responding"
assert "RootErrorBoundary caught:" not in all_logs, "app captured a React exception"
print("PASS no application crash, ANR or captured JS exception in test")
