"""Private, disposable cache directories shared by local computations."""
import os
from pathlib import Path
import stat

from .config import work_dir, published_dir, sqlite_path, raw_dir


def private_directory(name, *, create):
    if name in ('', '.', '..') or Path(name).name != name:
        raise ValueError('cache directory name')
    root = Path(work_dir()).absolute()
    # config.work_dir resolves its environment input; inspect the original too.
    raw = Path(os.environ.get('SHIXU_WORK_DIR', root)).expanduser().absolute()
    # Raw and resolved roots usually share every ancestor. Check each actual
    # path once; all original symlink boundaries are still verified per I/O.
    for path in dict.fromkeys(path for location in (raw, root) for path in (location, *location.parents)):
        if path.is_symlink():
            raise ValueError('cache path symlink')
    path = root / name
    protected_roots = (published_dir(), sqlite_path().parent, raw_dir())
    for protected in protected_roots:
        if path.is_relative_to(Path(protected)):
            raise ValueError('cache must be disposable work data')
    if create:
        root.mkdir(parents=True, exist_ok=True)
        path.mkdir(mode=0o700, exist_ok=True)
    if not create and not path.exists() and not path.is_symlink():
        return None
    if path.is_symlink() or not path.is_dir():
        raise ValueError('cache directory unavailable')
    info = path.stat()
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise ValueError('cache directory must be private')
    return path
