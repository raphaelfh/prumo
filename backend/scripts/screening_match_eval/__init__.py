"""Compares the two match rules of the AI reading on public labelled reviews. See README.md."""

from __future__ import annotations

from typing import Any


def without_env() -> None:
    """Keep ``.env`` files and the shell's keys out of the app's settings, for this process.

    A command calls it before anything of the app is loaded: the settings are read on import,
    and their required fields get a value that leads nowhere. The providers' own clients read
    the shell too: a host set there for another program would get the key and the records.
    """
    import os

    from pydantic_settings import BaseSettings, InitSettingsSource

    for name in list(os.environ):
        if name.startswith(("OPENAI_", "ANTHROPIC_", "GOOGLE_", "GEMINI_", "OLLAMA_")):
            del os.environ[name]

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
