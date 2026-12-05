# Adds the System Monitor and Usage options and the top slot to an existing herdr-work layout.
# Usage: python3 layouts/add-sysmon-top.py ~/.config/herdr-app/layouts/herdr-work.json
import json,sys
p=sys.argv[1]; d=json.load(open(p))
o=d["options"]
o["system_monitor"]={"kind":"switch","label":"System Monitor and Usage",
 "description":"CPU, memory and GPU use, or the Claude account's usage, in the sidebar.","default":True,
 "set":{"off":{"sysmon":{"hidden":True},"sysmon-top":{"hidden":True}}}}
o["system_monitor_position"]={"kind":"choice","label":"System Monitor and Usage position",
 "description":"Pin it above the spaces or at the bottom of the sidebar.","default":"bottom",
 "choices":[{"value":"top","label":"Top"},{"value":"bottom","label":"Bottom"}],
 "set":{"top":{"sysmon":{"hidden":True}},"bottom":{"sysmon-top":{"hidden":True}}}}
def f(n):
  if n.get("id")=="sidebar": return n
  for c in n.get("children",[]):
    r=f(c)
    if r: return r
sb=f(d); ch=sb["children"]
if not any(c.get("id")=="sysmon-top" for c in ch):
  i=[c.get("id") for c in ch].index("brand")
  ch.insert(i+1,{"id":"sysmon-top","type":"block","content":{"mod":"sysmon","props":{"position":"top"}},"size":{"px":90}})
open(p,"w").write(json.dumps(d,indent=2)+"\n")
