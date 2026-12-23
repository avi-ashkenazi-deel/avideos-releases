"""Sync this machine's vault with GitHub, safely.

Two things plain `git pull && git push` gets wrong here:
  * Both sides edit the catalogs (you tag on the Mac, an import adds items elsewhere),
    and vault.db is binary, so an ordinary pull ends in a conflict. Catalogs and boards
    are merged entry by entry instead, and generated files are rebuilt.
  * A push publishes your library. If the GitHub repo is public, nothing is uploaded
    unless the caller says so explicitly.
"""
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

GENERATED = ("vault.db", "browse.html", "review.html", "dupes.json", "index/")


class SyncError(Exception):
    pass


def _git(repo, *args, check=True, binary=False):
    p = subprocess.run(["git", *args], cwd=repo, capture_output=True, timeout=900)
    if check and p.returncode:
        raise SyncError((p.stderr or p.stdout).decode("utf-8", "replace").strip()[-600:])
    return p.stdout if binary else p.stdout.decode("utf-8", "replace").strip()


def is_public(repo):
    """True / False, or None when it can't be determined. Asks GitHub without any login."""
    m = re.search(r"github\.com[/:]([^/]+)/([^/]+?)(?:\.git)?/?$", _git(repo, "remote", "get-url", "origin", check=False))
    if not m:
        return None
    try:
        req = urllib.request.Request(f"https://api.github.com/repos/{m[1]}/{m[2]}", headers={"User-Agent": "design-vault"})
        with urllib.request.urlopen(req, timeout=10) as r:
            return not json.load(r).get("private", False)
    except urllib.error.HTTPError as e:
        return False if e.code == 404 else None
    except Exception:
        return None


def merge_entry(base, ours, theirs):
    """Field-level three-way merge. Tags combine; for any other clash, this machine wins."""
    out = dict(theirs)
    for k in {*base, *ours, *theirs}:
        b, o, t = base.get(k), ours.get(k), theirs.get(k)
        if k == "tags":
            gone = (set(b or []) - set(o or [])) | (set(b or []) - set(t or []))
            out[k] = [x for x in dict.fromkeys([*(t or []), *(o or [])]) if x not in gone]
        elif o != b:
            out[k] = o
    return out


def merge_list(base, ours, theirs, key):
    b, o, t = ({key(e): e for e in side} for side in (base, ours, theirs))
    out = []
    for k in dict.fromkeys([*t, *o]):
        if k in b and (k not in o or k not in t):
            continue  # deleted on one side
        out.append(merge_entry(b.get(k, {}), o[k], t[k]) if k in o and k in t else o.get(k) or t[k])
    return out


def merge_boards(base, ours, theirs):
    ref = lambda r: r["file"]
    out = merge_list(base["boards"], ours["boards"], theirs["boards"], lambda x: x["id"])
    sides = [{x["id"]: x.get("items", []) for x in s["boards"]} for s in (base, ours, theirs)]
    for board in out:
        board["items"] = merge_list(*(s.get(board["id"], []) for s in sides), ref)
    return {"boards": out}


def _resolve(repo, vault_rel, path):
    rel = path[len(vault_rel):].lstrip("/") if path.startswith(vault_rel) else path
    if path.startswith(vault_rel) and rel.startswith(GENERATED):
        if _git(repo, "ls-files", "-u", "--", path).find(" 3\t") >= 0:
            _git(repo, "checkout", "--theirs", "--", path)
            _git(repo, "add", "--", path)
        else:
            _git(repo, "rm", "-q", "--cached", "--", path)
        return
    if not (rel == "boards.json" or re.fullmatch(r"collections/[^/]+/items\.json", rel)):
        raise SyncError(f"Both sides changed {path}, and it can't be combined automatically.")
    empty = {"boards": []} if rel == "boards.json" else []
    sides = []
    for stage in (1, 2, 3):
        raw = _git(repo, "show", f":{stage}:{path}", check=False, binary=True)
        sides.append(json.loads(raw) if raw else empty)
    merged = merge_boards(*sides) if rel == "boards.json" else merge_list(*sides, lambda e: e["file"])
    (Path(repo) / path).write_text(json.dumps(merged, indent=2, ensure_ascii=False))
    _git(repo, "add", "--", path)


def _rebuild(vault):
    subprocess.run([sys.executable, str(vault / "scripts" / "vault.py"), "db"], capture_output=True, timeout=300)


def sync(vault, confirm_public=False, public=None):
    """-> {ok, log, downloaded, uploaded, waiting, public}. Never leaves a half-finished merge."""
    vault = Path(vault)
    repo = _git(vault, "rev-parse", "--show-toplevel")
    vault_rel = vault.resolve().relative_to(Path(repo).resolve()).as_posix()
    branch = _git(repo, "rev-parse", "--abbrev-ref", "HEAD")
    ident = [] if _git(repo, "config", "user.email", check=False) else \
        ["-c", "user.name=Design Vault", "-c", "user.email=design-vault@localhost"]
    res = {"ok": False, "downloaded": 0, "uploaded": 0, "waiting": 0, "public": None, "log": ""}
    try:
        _git(repo, "add", "-A", "--", str(vault))
        if _git(repo, "diff", "--cached", "--name-only"):
            _git(repo, *ident, "commit", "-q", "-m", "vault: changes from the app")
        _git(repo, "fetch", "-q", "origin", branch)
        up = f"origin/{branch}"
        res["downloaded"] = int(_git(repo, "rev-list", "--count", f"HEAD..{up}"))
        if res["downloaded"]:
            _git(repo, *ident, "merge", "--no-edit", "-q", up, check=False)
            if _git(repo, "rev-parse", "-q", "--verify", "MERGE_HEAD", check=False):
                try:
                    for path in _git(repo, "diff", "--name-only", "--diff-filter=U", "-z").split("\0"):
                        if path:
                            _resolve(repo, vault_rel, path)
                    _rebuild(vault)
                    _git(repo, "add", "--", str(vault / "vault.db"))
                    _git(repo, *ident, "commit", "-q", "--no-edit")
                except Exception:
                    _git(repo, "merge", "--abort", check=False)
                    raise
            if int(_git(repo, "rev-list", "--count", f"HEAD..{up}")):
                raise SyncError("The new items could not be merged in.")
        res["waiting"] = int(_git(repo, "rev-list", "--count", f"{up}..HEAD"))
        if res["waiting"]:
            res["public"] = is_public(repo) if public is None else public
            if res["public"] is not False and not confirm_public:
                res.update(ok=True, log="Your changes are saved on this machine and have not been uploaded.")
                return res
            _git(repo, "push", "-q", "origin", f"HEAD:{branch}")
            res.update(uploaded=res["waiting"], waiting=0)
        res.update(ok=True, log="Everything is up to date.")
    except (SyncError, subprocess.TimeoutExpired) as e:
        res["log"] = str(e)
    return res
