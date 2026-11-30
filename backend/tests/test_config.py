from __future__ import annotations

import sys

import pytest

from app.core.config import Settings, read_env_file


def test_env_file_values_are_used(tmp_path, monkeypatch):
    env_file = tmp_path / "local.env"
    env_file.write_text(
        "\ufeff# comment\n\nSWARSANGAM_SEPARATION_PYTHON=D:\\env\\python.exe\n"
        'SWARSANGAM_DEVICE="cpu"\n',
        encoding="utf-8",
    )
    monkeypatch.delenv("SWARSANGAM_SEPARATION_PYTHON", raising=False)
    monkeypatch.delenv("SWARSANGAM_DEVICE", raising=False)

    settings = Settings.from_env(env_file=env_file)
    assert settings.separation_python == "D:\\env\\python.exe"
    assert settings.separation_device == "cpu"


def test_environment_overrides_the_file(tmp_path, monkeypatch):
    env_file = tmp_path / "local.env"
    env_file.write_text("SWARSANGAM_DEVICE=cpu\n", encoding="utf-8")
    monkeypatch.setenv("SWARSANGAM_DEVICE", "cuda")
    assert Settings.from_env(env_file=env_file).separation_device == "cuda"


def test_missing_file_uses_defaults(tmp_path, monkeypatch):
    monkeypatch.delenv("SWARSANGAM_SEPARATION_PYTHON", raising=False)
    settings = Settings.from_env(env_file=tmp_path / "absent.env")
    assert settings.separation_python == sys.executable


def test_malformed_line_is_reported(tmp_path):
    env_file = tmp_path / "local.env"
    env_file.write_text("SWARSANGAM_DEVICE\n", encoding="utf-8")
    with pytest.raises(ValueError, match="line 1"):
        read_env_file(env_file)


def test_invalid_device_is_rejected():
    with pytest.raises(ValueError, match="auto, cpu or cuda"):
        Settings.from_env({"SWARSANGAM_DEVICE": "tpu"})
