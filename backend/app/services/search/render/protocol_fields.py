"""The strategy's limits written as the protocol's text fields. Pure."""

from app.schemas.search_strategy import BlocksStrategy, ProtocolLimitFields, StrategyDocument


def limit_fields(document: StrategyDocument) -> ProtocolLimitFields:
    """Nulls for a text strategy, whose limits are inside the query, and for no limit."""
    if not isinstance(document, BlocksStrategy):
        return ProtocolLimitFields()
    dates, languages = document.limits.dates, document.limits.languages
    return ProtocolLimitFields(
        search_date_from=dates.from_date.isoformat() if dates and dates.from_date else None,
        search_date_to=dates.to_date.isoformat() if dates and dates.to_date else None,
        language_restrictions=(
            ", ".join(one.capitalize() for one in languages.languages) if languages else None
        ),
    )
