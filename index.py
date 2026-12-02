"""Điểm vào (entrypoint) FastAPI cho bản triển khai trên VERCEL.

Vercel không chạy được Streamlit (cần server chạy liên tục + WebSocket), nên bản web
trên Vercel gồm 2 phần:
  - public/   : giao diện web tĩnh (HTML/CSS/JS) - Vercel phục vụ qua CDN
  - index.py  : API FastAPI (đường dẫn /api/*) bọc lại lõi pipeline 5 tầng trong NLP333/src

Toàn bộ logic nghiệp vụ (OCR, phân đoạn, Hybrid RAG, NLI, Critic, Redline, HITL) vẫn là
mã Python gốc trong NLP333/src - file này chỉ là lớp HTTP mỏng, không có trạng thái
(stateless) vì mỗi request trên serverless có thể chạy ở một instance khác nhau.

Biến môi trường (đặt trong Vercel > Settings > Environment Variables):
  OPENROUTER_API_KEY   khóa LLM (nếu thiếu, hệ thống tự dùng bộ luật rule-based)
  OPENROUTER_MODEL     mặc định google/gemini-2.5-flash
  APP_ACCESS_CODE      (khuyến nghị) mã truy cập để người lạ không dùng hết hạn mức API của bạn
"""
import hmac
import os
import sys
import time
from urllib.parse import unquote
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

ROOT = Path(__file__).resolve().parent
CORE = ROOT / "NLP333"
if str(CORE) not in sys.path:
    sys.path.insert(0, str(CORE))

from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from src.agents.proposal_agent import ProposalAgent
from src.agents.reflection_critic import ReflectionCritic
from src.agents.risk_analyzer_agent import RiskAnalyzerAgent
from src.agents.schemas import ContractReviewPackage
from src.hitl.document_assembler import DocumentAssembler
from src.hitl.hitl_controller import HITLController
from src.ingestion.router import route_document
from src.retrieval.legal_kb import LegalKnowledgeBase
from src.retrieval.reranker import HybridLegalReranker
from src.segmentation.clause_segmenter import ClauseSegmenter
from src.utils.chat_advisor import answer_legal_question

Domain = Literal["rental", "employment"]
Perspective = Literal["party_b", "party_a", "neutral"]

# Vercel giới hạn body request ~4.5 MB -> chặn sớm ở mức 4 MB để báo lỗi rõ ràng.
MAX_UPLOAD_BYTES = 4 * 1024 * 1024
ALLOWED_EXT = {".pdf", ".docx", ".png", ".jpg", ".jpeg", ".webp", ".txt", ".md"}
LLM_KEY_VARS = ("OPENROUTER_API_KEY", "GROQ_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY")

app = FastAPI(title="Document AI & Hybrid RAG - Rà soát hợp đồng", docs_url="/api/docs", openapi_url="/api/openapi.json")


# ---------------------------------------------------------------- tiện ích
def _access_code() -> str:
    return os.getenv("APP_ACCESS_CODE", "").strip()


def require_access(code: Optional[str]) -> None:
    """Nếu đặt APP_ACCESS_CODE thì mọi API tốn chi phí LLM đều phải gửi đúng mã."""
    expected = _access_code()
    # Header HTTP chỉ an toàn với ASCII nên giao diện gửi mã đã percent-encode.
    supplied = unquote(code or "")
    if expected and not hmac.compare_digest(supplied.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=401, detail="Sai hoặc thiếu mã truy cập.")


def _llm_configured() -> bool:
    return any(os.getenv(k) for k in LLM_KEY_VARS)


@lru_cache(maxsize=4)
def _kb_and_reranker(domain: str):
    kb = LegalKnowledgeBase(contract_type=domain)
    return kb, HybridLegalReranker(kb.get_all_rules())


def _sample_dir(domain: str) -> Path:
    return CORE / "data" / ("contracts_employment" if domain == "employment" else "contracts")


def _package_from_dict(data: Dict[str, Any]) -> ContractReviewPackage:
    try:
        return ContractReviewPackage.model_validate(data)
    except Exception as exc:  # dữ liệu client gửi lên không hợp lệ
        raise HTTPException(status_code=422, detail=f"Gói rà soát không hợp lệ: {exc}")


# ---------------------------------------------------------------- schema request
class AnalyzeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=300_000)
    domain: Domain = "rental"
    perspective: Perspective = "party_b"


class HitlRequest(BaseModel):
    package: Dict[str, Any]
    action: Literal["APPROVE", "REJECT", "MODIFY", "UNDO", "BULK_APPROVE"]
    proposal_id: Optional[str] = None
    custom_clause: Optional[str] = Field(None, max_length=20_000)
    user_notes: Optional[str] = Field(None, max_length=5_000)


class AssembleRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=300_000)
    package: Dict[str, Any]


class ChatRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=2_000)
    domain: Domain = "rental"


# ---------------------------------------------------------------- API
@app.get("/api/config")
def get_config():
    """Cấu hình công khai cho giao diện (không lộ khóa API)."""
    return {
        "llm_configured": _llm_configured(),
        "access_required": bool(_access_code()),
        "max_files": 7,
        "max_upload_mb": MAX_UPLOAD_BYTES // (1024 * 1024),
    }


@app.get("/api/samples")
def list_samples(domain: Domain = "rental"):
    folder = _sample_dir(domain)
    files = sorted(p.name for p in folder.glob("*.txt")) if folder.exists() else []
    return {"domain": domain, "files": files}


@app.get("/api/samples/{domain}/{name}")
def get_sample(domain: Domain, name: str):
    folder = _sample_dir(domain)
    # Chỉ cho phép tên có trong thư mục -> chặn path traversal.
    allowed = {p.name: p for p in folder.glob("*.txt")} if folder.exists() else {}
    target = allowed.get(name)
    if target is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy hợp đồng mẫu.")
    return {"name": name, "text": target.read_text(encoding="utf-8", errors="replace")}


@app.post("/api/extract")
async def extract_text(file: UploadFile = File(...), x_access_code: Optional[str] = Header(None)):
    """Tầng 1: đọc PDF / DOCX / ảnh scan (Vision OCR) / txt thành văn bản thuần."""
    require_access(x_access_code)
    filename = file.filename or "tai_lieu"
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(status_code=415, detail=f"Định dạng '{ext or '?'}' chưa được hỗ trợ.")

    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail=f"Tệp vượt quá {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.")

    text = (await run_in_threadpool(route_document, data, filename) or "").strip()
    warning = None
    if text.startswith("[CẢNH BÁO") or text.startswith("[LỖI"):
        warning, text = text, ""
    return {"filename": filename, "chars": len(text), "text": text, "warning": warning}


def _run_pipeline(text: str, domain: str, perspective: str) -> Dict[str, Any]:
    started = time.time()
    clauses = ClauseSegmenter().segment(text)
    analyzer = RiskAnalyzerAgent(contract_type=domain)
    raw_risks = analyzer.analyze(text, contract_type=domain, perspective=perspective)
    refined = ReflectionCritic().critique_and_refine(text, raw_risks)
    package = ProposalAgent(contract_type=domain).formulate_proposals(text, refined, perspective=perspective)
    return {
        "package": package.model_dump(),
        "clause_count": len(clauses),
        "mode": "llm" if analyzer.client is not None else "rule_based",
        "elapsed_seconds": round(time.time() - started, 2),
    }


@app.post("/api/analyze")
async def analyze(req: AnalyzeRequest, x_access_code: Optional[str] = Header(None)):
    """Chạy trọn pipeline: phân đoạn -> phân tích rủi ro (NLI) -> Critic -> đề xuất Redline."""
    require_access(x_access_code)
    try:
        return await run_in_threadpool(_run_pipeline, req.text, req.domain, req.perspective)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Lỗi trong quá trình rà soát: {exc}")


@app.post("/api/hitl")
def hitl(req: HitlRequest):
    """Tầng 5 (HITL): áp dụng quyết định duyệt/từ chối/sửa của người dùng lên gói rà soát."""
    package = _package_from_dict(req.package)
    try:
        if req.action == "BULK_APPROVE":
            HITLController.bulk_approve(package)
        else:
            if not req.proposal_id:
                raise HTTPException(status_code=422, detail="Thiếu proposal_id.")
            if req.action == "UNDO":
                target = next((p for p in package.proposals if p.proposal_id == req.proposal_id), None)
                if target is None:
                    raise HTTPException(status_code=404, detail=f"Không tìm thấy đề xuất: {req.proposal_id}")
                target.hitl_status = "PENDING"
                target.final_clause = None
                target.user_custom_clause = None
                package.is_hitl_completed = False
            else:
                HITLController.review_proposal(
                    package, req.proposal_id, req.action,
                    custom_clause=req.custom_clause, user_notes=req.user_notes,
                )
    except HTTPException:
        raise
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc.args[0]) if exc.args else "Không tìm thấy.")
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return {"package": package.model_dump()}


@app.post("/api/assemble")
def assemble(req: AssembleRequest):
    """Lắp ráp hợp đồng hoàn thiện từ các điều khoản đã được duyệt."""
    package = _package_from_dict(req.package)
    return {"final_text": DocumentAssembler.assemble_final_contract(req.text, package)}


@app.get("/api/rules")
def list_rules(domain: Domain = "rental", q: Optional[str] = None, top_k: int = 6):
    """Tra cứu cơ sở tri thức pháp lý: toàn bộ danh mục, hoặc tìm kiếm lai BM25 + Dense + RRF."""
    kb, reranker = _kb_and_reranker(domain)
    if q and q.strip():
        hits = reranker.retrieve_and_rerank(q.strip()[:500], top_k=max(1, min(top_k, 20)))
        return {"domain": domain, "query": q, "rules": [dict(h["rule"].to_dict(), score=h["score"]) for h in hits]}
    return {"domain": domain, "query": None, "rules": [r.to_dict() for r in kb.rules]}


@app.post("/api/chat")
def chat(req: ChatRequest):
    return {"answer": answer_legal_question(req.query, req.domain)}
