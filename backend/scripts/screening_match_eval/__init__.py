"""Compares the two match rules of the AI reading on public labelled reviews. See README.md."""

from __future__ import annotations

from typing import Any


def without_env() -> None:
    """Keep ``.env`` files and the shell's keys out of the app's settings, for this process.

    A command calls it before anything of the app is loaded: the settings are read on import,
    and their required fields get a value that leads nowhere.
    """
    from pydantic_settings import BaseSettings, InitSettingsSource

    usual = BaseSettings.__init__

    def no_file(self: BaseSettings, **values: Any) -> None:
        usual(self, _env_file=None, **values)

    def nothing(_cls: type[BaseSettings], settings_cls: type[BaseSettings], **_: Any) -> Any:
        unused = {
            "SUPABASE_URL": "http://localhost",
            "SUPABASE_SERVICE_ROLE_KEY": "unused",
            "DATABASE_URL": "postgresql://nobody@nowhere.invalid/none",
        }
        return (InitSettingsSource(settings_cls, unused),)

    BaseSettings.__init__ = no_file  # type: ignore[method-assign, assignment]
    BaseSettings.settings_customise_sources = classmethod(nothing)  # type: ignore[assignment]
