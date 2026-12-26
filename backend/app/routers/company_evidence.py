from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from app.services import company_evidence, company_verification

router = APIRouter(prefix='/api/v1/market/company-evidence', tags=['company-evidence'])


@router.get('')
def company_evidence_view(date: str, instrument_ids: str = Query(..., min_length=9, max_length=199)):
    result = company_evidence.read(date, instrument_ids, read_many=company_verification.read_many)
    return JSONResponse(result, headers={'Cache-Control': 'no-store'})
