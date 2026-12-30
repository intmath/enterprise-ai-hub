import re

# 주민등록번호: 앞뒤에 다른 숫자가 붙지 않은 6자리-7자리
RRN_PATTERN = re.compile(r"(?<!\d)\d{6}-[1-4]\d{6}(?!\d)")
# 한국 휴대폰 번호: 조사가 바로 붙어도("010-9876-5432인데") 정확히 탐지
PHONE_PATTERN = re.compile(r"(?<!\d)01[016789]-?\d{3,4}-?\d{4}(?!\d)")
# 이메일 주소
EMAIL_PATTERN = re.compile(r"[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+")


def mask_pii(text: str) -> tuple[str, bool]:
    """입력 텍스트에서 개인정보(주민번호/전화번호/이메일)를 마스킹하고 (결과문자열, 마스킹여부)를 반환합니다."""
    masked = text
    # TODO 1: RRN_PATTERN을 "[주민번호_마스킹]"으로 치환하세요 (힌트: RRN_PATTERN.sub(..., masked))
    masked = RRN_PATTERN.sub("[주민번호_마스킹]", masked)
    # TODO 2: PHONE_PATTERN을 "[전화번호_마스킹]"으로 치환하세요
    masked = PHONE_PATTERN.sub("[전화번호_마스킹]", masked)
    masked = EMAIL_PATTERN.sub("[이메일_마스킹]", masked)
    return masked, (masked != text)
