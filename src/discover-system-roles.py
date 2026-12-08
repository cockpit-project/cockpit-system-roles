#! /usr/bin/python3
# SPDX-License-Identifier: LGPL-2.1-or-later

import glob
import json
import os
import sys

import yaml

# The collections roots are determined the same way as Ansible itself
# does it: environment variables, ansible.cfg, and the default
# "~/.ansible/collections:/usr/share/ansible/collections".  The
# "ansible.constants" module does this for us, but it is only
# available when Ansible is installed as a Python package, so we fall
# back to the plain defaults.

def collections_roots():
    try:
        from ansible import constants
        return constants.COLLECTIONS_PATHS
    except ImportError:
        return [
            os.path.expanduser("~/.ansible/collections"),
            "/usr/share/ansible/collections",
        ]

# This program discovers all Linux System Roles and outputs a JSON
# blob.

def read_yaml(path):
    if os.path.exists(path):
        with open(path) as io:
            return yaml.safe_load(io)
    else:
        return None

def dump_yaml(val):
    return yaml.dump(val, default_flow_style=False).removesuffix("\n...\n")

# HACK - We need the default values rendered in YAML, but JavaScript
# currently doesn't have a YAML serializer, so we hackishly do it
# here.

def render_defaults(arguments):
    arg_specs = arguments.get("argument_specs")
    if arg_specs:
        for data in arg_specs.values():
            for spec in data.get("options", {}).values():
                if "default" in spec:
                    spec["default_yaml"] = dump_yaml(spec["default"])

def import_system_role (collection, path):
    res = {
        "name": collection + "." + os.path.basename(path),
    }
    meta = read_yaml(os.path.join(path, "meta", "main.yml"))
    if meta:
        res["meta"] = meta
    arguments = read_yaml(os.path.join(path, "meta", "argument_specs.yml"))
    if arguments:
        render_defaults(arguments)
        res["arguments"] = arguments
    return res

def find_collection(collection):
    # The first root that has the collection wins, just like with
    # Ansible itself.

    for root in collections_roots():
        path = os.path.join(root, "ansible_collections", *collection.split("."))
        if os.path.isdir(path):
            return path
    return None

collection = sys.argv[1]
collection_path = find_collection(collection)

if collection_path:
    pattern = os.path.join(collection_path, "roles", "*")
    roles = [ import_system_role(collection, path) for path in glob.glob(pattern) ]
else:
    roles = []

sys.stdout.write(json.dumps({ "roles": roles }))
sys.stdout.write("\n")
