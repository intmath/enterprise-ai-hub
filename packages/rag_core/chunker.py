import hashlib
import posixpath
import re
import zipfile
from pathlib import Path
from defusedxml import ElementTree as SafeET
import pymupdf4llm
from docx import Document as DocxDocument
from .schemas import Department, DocumentChunk, SecurityLevel

MAX_HWPX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024  # Zip Bomb 방어: 압축 해제 총 20MB 제한


def _tag_local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _validate_zip_member(name: str) -> None:
    """Zip Slip(경로 순회) 공격 방지: 절대경로·역슬래시·상위 디렉토리('..') 차단"""
    if name.startswith(("/", "\\")) or "\\" in name:
        raise ValueError(f"안전하지 않은 HWPX 내부 경로가 감지되었습니다: {name}")
    normalized = posixpath.normpath(name)
    if normalized == ".." or normalized.startswith("../") or "/../" in f"/{normalized}/":
        raise ValueError(f"HWPX 경로 순회 시도가 감지되었습니다: {name}")


def _extract_element_text(elem) -> str:
    parts = []
    for node in elem.iter():
        if _tag_local(node.tag) == "t" and node.text:
            parts.append(node.text)
    return "".join(parts).strip()


def _table_to_markdown(tbl_elem) -> str:
    rows: list[list[str]] = []
    for child in tbl_elem:
        if _tag_local(child.tag) != "tr":
            continue
        cells: list[str] = []
        for cell in child:
            if _tag_local(cell.tag) != "tc":
                continue
            cell_lines = [
                _extract_element_text(p)
                for p in cell.iter()
                if _tag_local(p.tag) == "p"
            ]
            cell_text = " ".join(t for t in cell_lines if t).replace("|", "\\|").replace("\n", " ")
            cells.append(cell_text)
        if cells:
            rows.append(cells)

    if not rows:
        return ""
    col_count = max(len(r) for r in rows)
    padded = [r + [""] * (col_count - len(r)) for r in rows]
    header = "| " + " | ".join(padded[0]) + " |"
    separator = "| " + " | ".join(["---"] * col_count) + " |"
    body_lines = ["| " + " | ".join(r) + " |" for r in padded[1:]]
    return "\n".join([header, separator, *body_lines])


def _collect_hwpx_blocks(parent, blocks: list[str]) -> None:
    """문서 순서를 유지하며 문단(p)과 표(tbl)를 Markdown 블록으로 추출"""
    for elem in parent:
        local = _tag_local(elem.tag)
        if local == "tbl":
            md_table = _table_to_markdown(elem)
            if md_table:
                blocks.append(md_table)
        elif local == "p":
            # 문단 안에 표(tbl)가 중첩된 경우 일반 텍스트와 표를 분리해 중복 없이 추출
            text_buf: list[str] = []

            def _flush_text() -> None:
                joined = "".join(text_buf).strip()
                if joined:
                    blocks.append(joined)
                text_buf.clear()

            def _walk_para(node) -> None:
                for ch in node:
                    ch_local = _tag_local(ch.tag)
                    if ch_local == "tbl":
                        _flush_text()
                        md_table = _table_to_markdown(ch)
                        if md_table:
                            blocks.append(md_table)
                    elif ch_local == "t" and ch.text:
                        text_buf.append(ch.text)
                    else:
                        _walk_para(ch)

            _walk_para(elem)
            _flush_text()
        else:
            _collect_hwpx_blocks(elem, blocks)


def extract_hwpx_text(file_path: str) -> str:
    """한국어 공문서 표준 HWPX(OWPML ZIP/XML) 안전 파서 (XXE·Zip Slip·Zip Bomb 방어)"""
    blocks: list[str] = []
    total_read = 0

    with zipfile.ZipFile(file_path, "r") as zf:
        infos = zf.infolist()
        total_declared = 0
        for info in infos:
            _validate_zip_member(info.filename)
            total_declared += info.file_size
        if total_declared > MAX_HWPX_UNCOMPRESSED_BYTES:
            raise ValueError("HWPX 압축 해제 크기가 허용 한도(20MB)를 초과했습니다.")

        section_names = sorted(
            info.filename
            for info in infos
            if re.fullmatch(r"Contents/section\d+\.xml", info.filename)
        )
        if not section_names:
            raise ValueError("HWPX 파일에서 본문 섹션(Contents/section*.xml)을 찾을 수 없습니다.")

        for sec_name in section_names:
            with zf.open(sec_name, "r") as f:
                data = f.read(MAX_HWPX_UNCOMPRESSED_BYTES - total_read + 1)
            total_read += len(data)
            if total_read > MAX_HWPX_UNCOMPRESSED_BYTES:
                raise ValueError("HWPX 실제 압축 해제 크기가 허용 한도(20MB)를 초과했습니다.")

            # defusedxml로 XXE, DTD, 외부 엔티티 확장 공격 원천 차단
            root = SafeET.fromstring(data)
            _collect_hwpx_blocks(root, blocks)

    return "\n\n".join(blocks)


def compute_sha256(file_path: str) -> str:
    hasher = hashlib.sha256()
    with open(file_path, "rb") as f:
        for block in iter(lambda: f.read(8192), b""):
            hasher.update(block)
    return hasher.hexdigest()


def extract_text(file_path: str) -> str:
    ext = Path(file_path).suffix.lower()
    if ext == ".pdf":
        return pymupdf4llm.to_markdown(file_path)
    if ext == ".docx":
        doc = DocxDocument(file_path)
        return "\n\n".join(p.text for p in doc.paragraphs if p.text.strip())
    if ext == ".hwpx":
        return extract_hwpx_text(file_path)
    return Path(file_path).read_text(encoding="utf-8")


def split_by_markdown_sections(text: str, max_chars: int = 700, overlap: int = 100) -> list[tuple[str, str]]:
    """마크다운 헤더(#, ##, ###) 기준으로 섹션을 보존하며 청킹합니다. 반환: [(section_title, body), ...]"""
    lines = text.splitlines()
    sections: list[tuple[str, list[str]]] = []
    current_section = "개요"
    buffer: list[str] = []

    for line in lines:
        header_match = re.match(r"^(#{1,3})\s+(.*)", line.strip())
        if header_match:
            if buffer:
                sections.append((current_section, buffer))
                buffer = []
            current_section = header_match.group(2).strip()
        else:
            buffer.append(line)
    if buffer:
        sections.append((current_section, buffer))

    chunks: list[tuple[str, str]] = []
    for sec_title, sec_lines in sections:
        body = "\n".join(sec_lines).strip()
        if not body:
            continue
        if len(body) <= max_chars:
            chunks.append((sec_title, body))
        else:
            start = 0
            while start < len(body):
                part = body[start : start + max_chars].strip()
                if part:
                    chunks.append((sec_title, part))
                start += max_chars - overlap
    return chunks


def build_chunks_from_file(
    file_path: str,
    doc_id: str,
    department: Department,
    security_level: SecurityLevel = "internal",
) -> list[DocumentChunk]:
    raw_text = extract_text(file_path)
    title = Path(file_path).name
    file_hash = compute_sha256(file_path)
    sec_chunks = split_by_markdown_sections(raw_text)

    result: list[DocumentChunk] = []
    for idx, (section, body) in enumerate(sec_chunks):
        contextual_content = f"[문서: {title} | 부서: {department} | 섹션: {section}]\n{body}"
        result.append(
            DocumentChunk(
                doc_id=doc_id,
                chunk_id=f"{doc_id}::chunk_{idx}",
                chunk_index=idx,
                file_hash=file_hash,
                department=department,
                security_level=security_level,
                title=title,
                section=section,
                page=1,
                content=contextual_content,
            )
        )
    return result
