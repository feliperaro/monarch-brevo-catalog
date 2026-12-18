import os

import pytest

from brevo_catalog.vault import Vault, app_secret, load_env, vault_path


def test_golden_vault_decrypts(golden, tmp_path):
    g = golden["vault"]
    f = tmp_path / "vault.enc"
    f.write_text(g["fileText"], encoding="utf-8")
    v = Vault.open(f, bytes.fromhex(g["keyHex"]))
    for k, val in g["expected"].items():
        assert v.get(k) == val
        assert v.has(k)
    assert v.get("nope") is None and not v.has("nope")
    assert v.values() == g["values"]  # appOrigin is configuration, not a secret


def test_wrong_key_raises(golden, tmp_path):
    f = tmp_path / "vault.enc"
    f.write_text(golden["vault"]["fileText"], encoding="utf-8")
    with pytest.raises(ValueError, match="could not decrypt vault"):
        Vault.open(f, bytes(32))


def test_missing_file_is_empty(tmp_path):
    v = Vault.open(tmp_path / "nope.enc", bytes(32))
    assert v.values() == [] and v.get("x") is None


def test_key_must_be_32_bytes(tmp_path):
    with pytest.raises(ValueError, match="32 bytes"):
        Vault.open(tmp_path / "x", b"short")


def test_load_env(tmp_path):
    f = tmp_path / ".env"
    f.write_text('A=1\nB="two"\nC=\'three\'\nEMPTY=\n# comment\nlower=x\n', encoding="utf-8")
    assert load_env(f) == {"A": "1", "B": "two", "C": "three"}
    assert load_env(tmp_path / "missing") == {}


def test_app_secret(tmp_path, monkeypatch):
    monkeypatch.delenv("APP_SECRET", raising=False)
    (tmp_path / ".env").write_text("APP_SECRET=" + "ab" * 32 + "\n", encoding="utf-8")
    assert app_secret(tmp_path) == bytes.fromhex("ab" * 32)
    monkeypatch.setenv("APP_SECRET", "cd" * 32)
    assert app_secret(tmp_path) == bytes.fromhex("cd" * 32)
    monkeypatch.setenv("APP_SECRET", "nothex")
    with pytest.raises(ValueError, match="64 hex"):
        app_secret(tmp_path)


def test_vault_path(tmp_path):
    assert vault_path(tmp_path) == tmp_path / "data" / "vault.enc"
