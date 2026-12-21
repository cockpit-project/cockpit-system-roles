#! /usr/bin/python3
# SPDX-License-Identifier: LGPL-2.1-or-later

import json
import os
import sys

import yaml

rundir = "/run/cockpit/system-roles"

data = json.loads(sys.stdin.read())

roles = data["roles"]

class UnsafeString:
    def __init__(self, val):
        self.val = val
    def __repr__(self):
        return f"UnsafeString({self.val})"

def unsafe_string_representer(dumper, data):
    return dumper.represent_scalar("!unsafe", data.val)

yaml.add_representer(UnsafeString, unsafe_string_representer)

def make_value(var):
    val = yaml.safe_load(var["value"])
    if isinstance(val, str) and not var.get("do_jinja2"):
        return UnsafeString(val)
    return val

def make_play(role):
    return {
        "hosts": "all",
        "name": role["name"],
        "vars": { name: make_value(var) for name, var in role["vars"].items() if not var.get("disabled") },
        "roles": [ role["name"] ],
    }

try:
    playbook = [ make_play(role) for role in roles if role["enabled"] ]
except yaml.YAMLError as err:
    sys.stderr.write(f"YAML error: {err}\n")
    exit(1)

os.umask(0o077)
os.makedirs(rundir, exist_ok=True)

callback = "ansible.posix.jsonl"

stdout_callback_code = data.get("stdout_callback_code")
if stdout_callback_code:
    del data["stdout_callback_code"]
    with open(rundir + "/stdout_callback.py", "w") as io:
        io.write(stdout_callback_code)
        callback = "stdout_callback"

check_mode = "--check" if data["check_mode"] else ""

with open(rundir + "/playbook.yml", "w") as io:
    yaml.dump(playbook, io, default_flow_style=False)

start_event = {
    "_event": "cockpit_system_roles_run_data",
    "data": data
}

with open(rundir + "/run.sh", "w") as io:
    io.write(
f"""
set -e
cd "{rundir}"
umask 077
cat <<'EOF' >./run.out
{json.dumps(start_event)}
EOF
export ANSIBLE_CALLBACK_PLUGINS=$PWD
export ANSIBLE_STDOUT_CALLBACK={callback}
rc=0
ansible-playbook -i localhost, -c local {check_mode} "./playbook.yml" 2>"./run.err" >>"./run.out" || rc=$?
echo "{{\\"_event\\": \\"cockpit_system_roles_run_finish\\", \\"exit_code\\": $rc}}" >>./run.out
""")

os.chmod(rundir + "/run.sh", 0o700)
