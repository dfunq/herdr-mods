# Adds the git panel's block (beside the work toolbar) to an existing herdr-work layout and
# takes the old Changes block out of the right panel. Back the file up first.
# Usage: python3 layouts/add-git-side.py ~/.config/herdr-app/layouts/herdr-work.json
import json, sys

p = sys.argv[1]
d = json.load(open(p))
root = d.get("root", d)

def find(n, i):
    if n.get("id") == i:
        return n
    for c in n.get("children", []):
        r = find(c, i)
        if r:
            return r

body = find(root, "panel-body")
if body:
    body["children"] = [c for c in body["children"] if c.get("id") != "changes"]
    if body.get("active") == "changes":
        body["active"] = "files"
kids = root["children"]
if not any(c.get("id") == "side-git" for c in kids):
    at = [c.get("id") for c in kids].index("work-panel")
    kids.insert(at, {"id": "side-git", "type": "block", "content": {"mod": "git"},
                     "size": {"px": 440}, "min": 300, "max": 900, "hidden": True})
open(p, "w").write(json.dumps(d, indent=2) + "\n")
print("updated", p)
