"""Stage the exact JARVIS v15 source from a verified local release ZIP."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = Path(__file__).with_name("manifest.json")
MANIFEST_SHA = "27f4741dda3cfc6b6cb6b595e7d0eb66a926a2dc76a4a754f01e12f5de541b94"
ARCHIVE_SIZE = 65328883
ARCHIVE_SHA = "d43ef4a15bbd2b1abcda9b2f54589b38c22eebe30c3392bdf1ad5df11a9c1d8f"
BRANCH = "release/v15"


def git(*args, data=None):
    return subprocess.check_output(["git", *args], cwd=ROOT, input=data)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inventory():
    raw = MANIFEST.read_bytes()
    if digest(raw) != MANIFEST_SHA:
        raise SystemExit("Unexpected release manifest")
    files = json.loads(raw)["source_files"]
    return {entry["path"]: entry for entry in files}


def verify(data, entry):
    if len(data) != entry["size_bytes"] or digest(data) != entry["sha256"]:
        raise SystemExit("Digest mismatch in " + entry["path"])


def check_tree(ref, files, partial=False):
    paths = {line.split("\t", 1)[1]: line.split()[0] for line in
             git("ls-tree", "-r", ref).decode().splitlines()}
    checked, missing = 0, []
    for name, entry in files.items():
        if name not in paths or (partial and name == "package.json"):
            missing.append(name)
            continue
        if paths[name] != entry["git_mode"]:
            raise SystemExit("Unexpected git mode for " + name)
        data = git("cat-file", "blob", ref + ":" + name)
        if partial and name == "README.md":
            # During transfer the branch carries a warning above the original README.
            data = data[-entry["size_bytes"]:]
        verify(data, entry)
        checked += 1
    print(f"Verified {checked} of {len(files)} release files at {ref}")
    if partial and checked < 114:
        raise SystemExit("Incomplete client and documentation snapshot")
    if missing and not partial:
        raise SystemExit(f"Missing {len(missing)} files including {missing[0]}")


def stage(archive, files):
    if git("branch", "--show-current").decode().strip() != BRANCH:
        raise SystemExit("Check out " + BRANCH + " before staging the release")
    if git("status", "--porcelain", "--ignored"):
        raise SystemExit("Start with a clean checkout and keep the ZIP outside it")
    # A Git export can be wrapped in a top-level directory. Only names from
    # the pinned inventory can reach the index. Never extract or run ZIP code.
    if archive.stat().st_size != ARCHIVE_SIZE or digest(archive.read_bytes()) != ARCHIVE_SHA:
        raise SystemExit("Expected the original Autonomous Core v15 ZIP")
    original = git("rev-parse", "HEAD")
    updates = []
    with ZipFile(archive) as z:
        names = [info.filename for info in z.infolist() if not info.is_dir()]
        roots = [n[:-len("index.html")] for n in names if n.endswith("index.html")]
        prefix = next((p for p in roots if {p + n for n in files} == set(names)), None)
        if prefix is None or len(names) != len(files):
            raise SystemExit("Archive paths differ from the release manifest")
        for name, entry in files.items():
            data = z.read(prefix + name)
            verify(data, entry)
            if re.search(rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s+[A-Za-z0-9+/]{48,}|(?:ghp_|github_pat_|sk-proj-)[A-Za-z0-9_-]{32,}", data):
                raise SystemExit("Review possible credential in " + name)
            oid = git("hash-object", "-w", "--stdin", data=data).decode().strip()
            updates.append(f"{entry['git_mode']} {oid}\t{name}\n")
    # Construct and verify the prospective Git tree before changing the checkout.
    # --index-info uses the exact archive bytes without text or LFS conversion.
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(tmp) / "index"))
        def temp_git(*args, data=None):
            return subprocess.check_output(["git", *args], cwd=ROOT, env=env, input=data)
        temp_git("read-tree", "HEAD")
        temp_git("update-index", "--index-info", data="".join(updates).encode())
        tree = temp_git("write-tree").decode().strip()
        check_tree(tree, files)
    if (git("rev-parse", "HEAD") != original or
            git("branch", "--show-current").decode().strip() != BRANCH or
            git("status", "--porcelain", "--ignored")):
        raise SystemExit("Checkout changed during verification")
    git("read-tree", "-m", "-u", "HEAD", tree)
    if git("write-tree").decode().strip() != tree:
        raise SystemExit("Staged tree changed. Review the index before committing")
    print("Source staged. Review git diff --cached --stat before committing.")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    options = cli.add_mutually_exclusive_group()
    options.add_argument("--stage", type=Path, metavar="ZIP")
    options.add_argument("--partial", action="store_true", help="check files present during import")
    args = cli.parse_args()
    files = inventory()
    if args.stage:
        stage(args.stage, files)
    else:
        check_tree("HEAD", files, args.partial)
