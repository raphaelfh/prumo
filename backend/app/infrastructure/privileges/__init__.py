"""Privilege manifest: who may touch what in schema ``public``.

``manifest.json`` is the single source of truth for what ``anon``,
``authenticated`` (and PUBLIC, for functions) hold on every non-extension
table, sequence and function. ``python -m app.infrastructure.privileges apply``
makes a live database match it (deploy runs it after ``python -m app.migrate``).
"""
