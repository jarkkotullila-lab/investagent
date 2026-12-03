"""Invariants shared by generated and explicitly saved research."""

from investagent.schemas import ResearchAnalyzeRequest, ResearchAnalyzeResponse

COMPANY_MISMATCH_MESSAGE = "Analysis company name does not match the request."
MISSING_REFERENCES_MESSAGE = "Analysis must reference at least one supplied source."
UNKNOWN_REFERENCES_MESSAGE = "Analysis references a source ID absent from the request."


def validate_analysis_for_request(
    request: ResearchAnalyzeRequest, analysis: ResearchAnalyzeResponse
) -> None:
    if analysis.company_name != request.company_name:
        raise ValueError(COMPANY_MISMATCH_MESSAGE)

    supplied_source_ids = {source.source_id for source in request.sources}
    if not analysis.source_references:
        raise ValueError(MISSING_REFERENCES_MESSAGE)
    if not set(analysis.source_references).issubset(supplied_source_ids):
        raise ValueError(UNKNOWN_REFERENCES_MESSAGE)
