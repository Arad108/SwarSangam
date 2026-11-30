"""In-process exclusive claims on projects.

Prevents, for example, deleting a project while a file is being uploaded into it.
The API must run as a single process for these claims to be effective.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from contextlib import contextmanager

from app.core.errors import ProjectBusy


class ProjectLocks:
    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._active: dict[str, str] = {}

    def acquire(self, project_id: str, activity: str) -> None:
        """For work that outlives the caller, such as a background job."""
        with self._guard:
            current = self._active.get(project_id)
            if current is not None:
                raise ProjectBusy(f"The project is busy: {current} is in progress.")
            self._active[project_id] = activity

    def release(self, project_id: str) -> None:
        with self._guard:
            self._active.pop(project_id, None)

    @contextmanager
    def claim(self, project_id: str, activity: str) -> Iterator[None]:
        self.acquire(project_id, activity)
        try:
            yield
        finally:
            self.release(project_id)
