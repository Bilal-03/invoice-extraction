"""Keep canonical module imports and SQLAlchemy metadata consistent."""

from app.adapters.ocr.paddle_structure import PaddleStructureV3OCREngine
from app.adapters.ocr.tesseract_ocr import TesseractOCR
from app.adapters.preprocessing.pipeline import PreprocessingPipeline
from app.adapters.vlm.gemini_client import GeminiVLMClient
from app.adapters.vlm.groq_client import GroqClient
from app.adapters.vlm.llama_cpp_client import LlamaCppVLMClient
from app.adapters.vlm.ollama_client import OllamaVLMClient
from app.database import Base
from app.models import Invoice, Vendor, WorkspacePolicy
from app.schemas import InvoiceDataStandard, InvoiceStatus, RiskLevel
from app.services.extraction_service import ExtractionService
from app.services.validation_service import ValidationService
from app.validation.duplicate_validator import duplicate_fingerprint


def test_backend_canonical_modules_and_models():
    """Verify the single-source-of-truth modules and ORM tables resolve cleanly."""

    assert Invoice.__tablename__ == "invoices"
    assert Vendor.__tablename__ == "vendors"
    assert WorkspacePolicy.__tablename__ == "workspace_policies"
    assert "invoices" in Base.metadata.tables
    assert InvoiceDataStandard.__name__ == "InvoiceDataStandard"
    assert InvoiceStatus.REVIEW_REQUIRED.value == "review_required"
    assert RiskLevel.HIGH.value == "high"
    assert PaddleStructureV3OCREngine.__name__ == "PaddleStructureV3OCREngine"
    assert TesseractOCR.__name__ == "TesseractOCR"
    assert PreprocessingPipeline.__name__ == "PreprocessingPipeline"
    assert ExtractionService.__name__ == "ExtractionService"
    assert ValidationService.__name__ == "ValidationService"
    assert duplicate_fingerprint.__module__ == "app.validation.duplicate_validator"
    assert OllamaVLMClient.__name__ == "OllamaVLMClient"
    assert LlamaCppVLMClient.__name__ == "LlamaCppVLMClient"
    assert GeminiVLMClient.__name__ == "GeminiVLMClient"
    assert GroqClient.__name__ == "GroqClient"
