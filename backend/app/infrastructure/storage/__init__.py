"""
Storage Adapters.

Abstractions for file storage.
"""

from app.infrastructure.storage.base import StorageAdapter
from app.infrastructure.storage.supabase_storage import SupabaseStorageAdapter

__all__ = [
    "StorageAdapter",
    "SupabaseStorageAdapter",
]
