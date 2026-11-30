"""Processing contracts. Mirrored in packages/shared/src/contracts.ts."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

ProcessingState = Literal[
    "not_started", "queued", "running", "succeeded", "failed", "cancelled"
]
ProcessingStage = Literal["extracting", "separating", "saving"]

ACTIVE_STATES: tuple[str, ...] = ("queued", "running")


class ProcessingRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # Separate again even if valid stems already exist.
    force: bool = False


class ProcessingStatus(BaseModel):
    state: ProcessingState = "not_started"
    stage: ProcessingStage | None = None
    # Fraction of the separation stage, 0 to 1. None while unknown.
    progress: float | None = None
    device: str | None = None
    note: str | None = None
    error: str | None = None
    created_at: datetime | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None


class EngineInfo(BaseModel):
    available: bool
    engine: str
    model: str
    device: str | None = None
    device_name: str | None = None
    device_memory_bytes: int | None = None
    detail: str | None = None
    busy: bool = False
