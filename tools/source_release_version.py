"""Human-readable publication labels; numeric revisions remain the sync protocol."""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone

# Current Beijing time is UTC+8, including on Windows systems without an IANA
# timezone database. Never use the runner's local timezone for release labels.
BEIJING = timezone(timedelta(hours=8))
DISPLAY_VERSION_RE = re.compile(r"([0-9]{4})\.([0-9]{2})\.([0-9]{2})\.([0-9]{2})")
VERSION_SCHEMA = "ciallo-source-version/v1"


def beijing_date() -> date:
    return datetime.now(BEIJING).date()


def parse_display_version(value: object) -> tuple[date, int]:
    """Accept exactly a valid calendar date followed by a sequence in 01..99."""
    match = DISPLAY_VERSION_RE.fullmatch(value) if isinstance(value, str) else None
    if match is None:
        raise ValueError("Invalid source displayVersion (expected YYYY.MM.DD.NN)")
    year, month, day, sequence = map(int, match.groups())
    if not 1 <= sequence <= 99:
        raise ValueError("Invalid source displayVersion sequence (expected 01..99)")
    return date(year, month, day), sequence


def publication_label(
    previous: str | None, *, changed: bool, today: date | None = None,
) -> str:
    """Preserve a no-op label and issue a new label only for a publication.

    If the clock moves backwards, continue numbering the last published date
    rather than make the display label decrease. Exhausting the two-digit
    sequence is an explicit build error, not permission to invent a future day.
    """
    current = today if today is not None else beijing_date()
    if previous is not None:
        prior_day, prior_seq = parse_display_version(previous)
        if not changed:
            return previous
        if current <= prior_day:
            current, sequence = prior_day, prior_seq + 1
        else:
            sequence = 1
    else:
        sequence = 1
    if sequence > 99:
        raise ValueError("Source displayVersion sequence exhausted for the publication date")
    return f"{current.year:04d}.{current.month:02d}.{current.day:02d}.{sequence:02d}"
