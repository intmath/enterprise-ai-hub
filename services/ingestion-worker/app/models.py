from dataclasses import dataclass


@dataclass
class IngestionRequest:
    doc_id: str
    file_path: str
    department: str          # admin | policy | hr
    security_level: str      # public | internal | confidential
    uploaded_by: str = "system"


@dataclass
class ApprovalDecision:
    approved: bool
    reviewer: str
    reason: str = ""
