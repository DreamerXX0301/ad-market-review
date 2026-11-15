"""Encrypted provider credentials; the master key lives outside project data."""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

from cryptography.fernet import Fernet, InvalidToken

from .config import data_dir


class CredentialStore:
    def __init__(self):
        self.directory = Path(os.environ.get("SHIXU_CREDENTIAL_DIR", str(data_dir() / "credentials")))
        explicit = os.environ.get("SHIXU_CREDENTIAL_MASTER_KEY_FILE") or os.environ.get("SHIXU_MASTER_KEY_FILE")
        self.master_path = Path(explicit or (Path.home() / ".local/share/shixu/credential_master_key"))
        self.explicit_master = bool(explicit)

    def _path(self, source_id):
        if not re.fullmatch(r"[a-z0-9-]{1,60}", source_id):
            raise ValueError("无效数据源标识")
        return self.directory / (source_id + ".enc")

    def exists(self, source_id):
        return self._path(source_id).is_file()

    @contextmanager
    def source_write_lock(self, source_id):
        path = self._path(source_id).with_suffix('.lock')
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        descriptor = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, 'r+b') as lock:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
            yield

    @staticmethod
    def _write(path, content, *, replace):
        with NamedTemporaryFile(dir=path.parent, prefix=f'.{path.name}.', delete=False) as writer:
            temporary = Path(writer.name)
            try:
                writer.write(content)
                writer.flush()
                os.fsync(writer.fileno())
                if replace:
                    os.replace(temporary, path)
                else:
                    os.link(temporary, path)
                descriptor = os.open(path.parent, os.O_RDONLY)
                try:
                    os.fsync(descriptor)
                finally:
                    os.close(descriptor)
            finally:
                temporary.unlink(missing_ok=True)

    def _cipher(self, create=False):
        if not self.master_path.is_file():
            if not create or self.explicit_master:
                raise ValueError("凭据主密钥未就绪，请先完成部署密钥初始化")
            self.master_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            try:
                self._write(self.master_path, Fernet.generate_key(), replace=False)
            except FileExistsError:
                # A concurrent first caller installed a fully written key.
                pass
        return Fernet(self.master_path.read_bytes().strip())

    def save(self, source_id, value, *, replace=True):
        value = str(value).strip()
        if not value or len(value) > 1000 or "\n" in value:
            raise ValueError("Key格式无效")
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        self._write(self._path(source_id), self._cipher(create=True).encrypt(value.encode()), replace=replace)
        return "encrypted:" + source_id

    def get(self, source_id):
        target = self._path(source_id)
        if not target.exists():
            return None
        try:
            return self._cipher().decrypt(target.read_bytes()).decode()
        except InvalidToken:
            raise ValueError("凭据无法解密，请核对主密钥或重新配置该来源") from None
