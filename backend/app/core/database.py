"""Async SQLAlchemy setup for the Supabase PostgreSQL database."""

from urllib.parse import urlparse

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.core.config import get_settings

settings = get_settings()

_parsed = urlparse(settings.database_url)
_uses_pgbouncer = _parsed.port == 6543 or "pooler.supabase.com" in (_parsed.hostname or "").lower()

_connect_args: dict = {"ssl": "require"}
if _uses_pgbouncer:
    # Supabase transaction/session pooler (PgBouncer) can reject reused
    # asyncpg prepared statements; disabling statement caching avoids
    # DuplicatePreparedStatementError under concurrent requests.
    _connect_args["statement_cache_size"] = 0

engine = create_async_engine(
    settings.database_url,
    echo=settings.debug,
    connect_args=_connect_args,
    pool_pre_ping=True,
    pool_size=5,
    max_overflow=5,
    pool_recycle=300,
)

async_session_factory = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


class Base(DeclarativeBase):
    """SQLAlchemy declarative base for all ORM models."""

    pass


async def init_db() -> None:
    """Verify the migrated Supabase database is reachable.

    Schema changes are intentionally owned by Alembic. The API must never
    create an untracked local schema on startup.
    """
    async with engine.begin() as conn:
        await conn.execute(text("SELECT 1"))


async def get_db_session() -> AsyncSession:
    """Yield an async DB session for FastAPI dependency injection."""
    async with async_session_factory() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()
