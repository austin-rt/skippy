"""Print the ids of images no container uses and no local stack names, older than the given number of hours."""
import json
import subprocess
import sys
from datetime import datetime, timedelta, timezone

min_age = timedelta(hours=float(sys.argv[1]))
protected_refs = {line.strip() for line in sys.stdin if line.strip()}


def docker(*args):
    return subprocess.run(["docker", *args], check=True, capture_output=True, text=True).stdout


container_ids = docker("ps", "-aq").split()
used_ids = set(docker("inspect", "--format", "{{.Image}}", *container_ids).split()) if container_ids else set()
image_ids = sorted(set(docker("image", "ls", "-q", "--no-trunc").split()))
if not image_ids:
    sys.exit(0)
now = datetime.now(timezone.utc)
for image in json.loads(docker("image", "inspect", *image_ids)):
    refs = set(image.get("RepoTags") or [])
    if image["Id"] in used_ids or refs & protected_refs:
        continue
    stamp = image.get("Created") or (image.get("Metadata") or {}).get("LastTagTime")
    if not stamp:
        if not min_age:
            print(image["Id"])
        continue
    created = datetime.strptime(stamp[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
    if now - created >= min_age:
        print(image["Id"])
