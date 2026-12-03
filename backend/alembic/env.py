from alembic import context
from alembic.util import CommandError
from sqlalchemy.exc import SQLAlchemyError

from investagent.database import create_history_engine, history_database_path
from investagent.history_models import Base


def run_migrations() -> None:
    if context.is_offline_mode():
        context.configure(dialect_name="sqlite", target_metadata=Base.metadata)
        with context.begin_transaction():
            context.run_migrations()
        return

    try:
        path = history_database_path()
        engine = create_history_engine(path, for_migration=True)
        try:
            with engine.connect() as connection:
                context.configure(
                    connection=connection, target_metadata=Base.metadata, transactional_ddl=True
                )
                with context.begin_transaction():
                    context.run_migrations()
        finally:
            engine.dispose()
    except (SQLAlchemyError, OSError, ValueError):
        raise CommandError("Could not migrate research history database.") from None


run_migrations()
