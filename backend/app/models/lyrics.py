from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import JSON, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.database.session import Base
from app.models.project import UTCDateTime, utc_now


class LyricsRecord(Base):
    """A project's lyrics and word timings, stored as one validated document.

    Lines and words are always read and written together, and their order is
    their meaning, so one JSON document is simpler and safer than rows per word.
    """

    __tablename__ = "lyrics"

    project_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True
    )
    #: Increases by one on every save; clients send the one they edited.
    revision: Mapped[int] = mapped_column(Integer)
    lines: Mapped[list[dict[str, Any]]] = mapped_column(JSON)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, onupdate=utc_now)
