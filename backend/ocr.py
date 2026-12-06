import re
from datetime import date

from config import TODAY
from sms_parser import NUMBER, normalize_digits

SALARY_WORDS = re.compile(r"salary|wage|remuneration|راتب|مرتب|أجر|اجر", re.I)
NET_WORDS = re.compile(r"\bnet\b|صافي|صافى", re.I)
TOTAL_WORDS = re.compile(r"total|amount due|net amount|to pay|الإجمالي|الاجمالي|إجمالي|اجمالي|المجموع|الصافي|المطلوب", re.I)
SUBTOTAL_WORDS = re.compile(r"sub\s*-?\s*total|الفرعي|قبل الضريبة", re.I)
NOT_A_SHOP = re.compile(r"receipt|invoice|فاتورة|إيصال|ايصال|tax|ضريب|cashier|كاشير|tel|phone|ت:|\bvat\b", re.I)
DATE_DMY = re.compile(r"\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b")
DATE_YMD = re.compile(r"\b(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})\b")
MIN_SALARY = 1000

_engine = None


def read_text(image_bytes):
    global _engine
    try:
        import cv2
        import numpy as np
        from rapidocr import LangRec, ModelType, OCRVersion, RapidOCR
    except ImportError:
        return None
    cv2.utils.logging.setLogLevel(cv2.utils.logging.LOG_LEVEL_SILENT)
    image = cv2.imdecode(np.frombuffer(image_bytes, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        return []
    if _engine is None:
        _engine = RapidOCR(params={"Rec.lang_type": LangRec.ARABIC, "Rec.ocr_version": OCRVersion.PPOCRV5,
                                   "Rec.model_type": ModelType.MOBILE})
    result = _engine(image)
    return [normalize_digits(t) for t in (result.txts or ())]


def amounts(line):
    return [float(n.replace(",", "")) for n in re.findall(NUMBER, line)]



def find_id_number(lines):
    for text in list(lines) + [" ".join(lines)]:
        joined = re.sub(r"(?<=\d)\s+(?=\d)", "", text)
        match = re.search(r"(?<!\d)[23]\d{13}(?!\d)", joined)
        if match:
            return match.group()
    return None


def find_salary(lines):
    found = []
    for i, line in enumerate(lines):
        if SALARY_WORDS.search(line):
            nearby = [a for a in amounts(line) + amounts(lines[i + 1] if i + 1 < len(lines) else "") if a >= MIN_SALARY]
            if nearby:
                found.append((not NET_WORDS.search(line), i, nearby[0]))
    return min(found)[2] if found else None



def find_total(lines):
    totals = []
    for i, line in enumerate(lines):
        if TOTAL_WORDS.search(line) and not SUBTOTAL_WORDS.search(line):
            here = amounts(line) or (amounts(lines[i + 1]) if i + 1 < len(lines) else [])
            totals += here
    return max(totals) if totals else None


def find_date(lines, today=TODAY):
    for line in lines:
        for m in DATE_YMD.finditer(line):
            parts = (int(m[1]), int(m[2]), int(m[3]))
            day = _date(*parts, today)
            if day:
                return day
        for m in DATE_DMY.finditer(line):
            year = int(m[3]) + (2000 if len(m[3]) == 2 else 0)
            day = _date(year, int(m[2]), int(m[1]), today)
            if day:
                return day
    return None


def _date(y, m, d, today):
    try:
        day = date(y, m, d)
    except ValueError:
        return None
    return day.isoformat() if day <= today else None


def find_shop(lines):
    for line in lines[:6]:
        letters = re.sub(r"[^A-Za-z؀-ۿ]", "", line)
        if len(letters) >= 3 and not NOT_A_SHOP.search(line) and not DATE_DMY.search(line):
            return line.strip()[:60]
    return None


def read_receipt(lines, today=TODAY):
    out = {"amount": find_total(lines), "date": find_date(lines, today), "shop": find_shop(lines)}
    return {**out, "found": [k for k, v in out.items() if v is not None]}
