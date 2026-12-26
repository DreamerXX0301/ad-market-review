"""File identities for in-process re-use of verified published inputs."""
import os
from stat import S_ISDIR, S_ISREG


def _identity(info):
    return info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns, info.st_size


def stamp(path):
    return _identity(path.lstat())


def unchanged(files):
    """Check every identity and parent. Avoid resolving common prefixes per file."""
    checked = set()
    try:
        for path, expected in files.items():
            name = os.fspath(path)
            if not os.path.isabs(name) or ".." in name.split(os.sep):
                return False
            parent = os.path.dirname(name)
            while parent not in checked:
                if not S_ISDIR(os.lstat(parent).st_mode):
                    return False
                checked.add(parent)
                parent = os.path.dirname(parent)
            info = os.lstat(name)
            if not S_ISREG(info.st_mode) or _identity(info) != expected:
                return False
        return True
    except (OSError, RuntimeError, TypeError, ValueError):
        return False


class Dependencies:
    """Track just the files verified by a particular reference read."""

    def __init__(self, parts):
        self.parts = parts
        self.files = {}

    def remember(self, path):
        before = stamp(path)
        if self.files.setdefault(path, before) != before:
            raise ValueError("读取期间来源发生变化")

    def read(self, target, digest, size):
        self.remember(target)
        return self.parts.read(target, digest, size)
