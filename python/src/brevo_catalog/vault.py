"""Read-only access to the TS app's encrypted vault (data/vault.enc, AES-256-GCM under APP_SECRET). Python never writes it."""
from __future__ import annotations

import base64
import json
import os
import re
from pathlib import Path

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

_ENV_LINE = re.compile(r"^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$")
_NOT_SECRET = re.compile(r":appOrigin$")


def load_env(path: Path) -> dict[str, str]:
    """Same parsing as the TS loadEnv: KEY=value lines, surrounding quotes stripped, empty values skipped."""
    if not path.is_file():
        return {}
    out: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        m = _ENV_LINE.match(line)
        if m and m.group(2) != "":
            out[m.group(1)] = re.sub(r"^[\"']|[\"']$", "", m.group(2))
    return out


def app_secret(root: Path) -> bytes:
    hexkey = os.environ.get("APP_SECRET") or load_env(root / ".env").get("APP_SECRET", "")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", hexkey):
        raise ValueError("APP_SECRET missing or not 64 hex chars: run npm run setup")
    return bytes.fromhex(hexkey)


def vault_path(root: Path) -> Path:
    return root / "data" / "vault.enc"


class Vault:
    def __init__(self, entries: dict[str, str]):
        self._map = dict(entries)

    @classmethod
    def open(cls, file: Path, key: bytes) -> "Vault":
        if len(key) != 32:
            raise ValueError("vault key must be 32 bytes")
        if not file.exists():
            return cls({})
        try:
            raw = json.loads(file.read_text(encoding="utf-8"))
            iv, tag, data = (base64.b64decode(raw[k]) for k in ("iv", "tag", "data"))
            plain = AESGCM(key).decrypt(iv, data + tag, None)
            return cls(json.loads(plain.decode("utf-8")))
        except (InvalidTag, ValueError, KeyError, TypeError) as e:
            raise ValueError("could not decrypt vault (corrupt file, or APP_SECRET changed?): delete data/vault.enc and reconnect.") from e

    def get(self, ref: str) -> str | None:
        return self._map.get(ref)

    def has(self, ref: str) -> bool:
        return ref in self._map

    def values(self) -> list[str]:
        """Secret values (configuration such as :appOrigin left out): used for redaction."""
        return [v for k, v in self._map.items() if not _NOT_SECRET.search(k)]
