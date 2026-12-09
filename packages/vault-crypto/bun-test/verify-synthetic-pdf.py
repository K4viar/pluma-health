"""Independent offline verifier for generated synthetic fixtures; no trust-store changes."""
import sys
from datetime import datetime
from pathlib import Path
from asn1crypto import x509
from pyhanko.pdf_utils.reader import PdfFileReader
from pyhanko.sign.validation import validate_pdf_signature
from pyhanko_certvalidator import ValidationContext

pdf, root, crl, at = sys.argv[1:]
context = ValidationContext(
    trust_roots=[x509.Certificate.load(Path(root).read_bytes())],
    crls=[Path(crl).read_bytes()], moment=datetime.fromisoformat(at),
    allow_fetching=False, revocation_mode='require',
)
with open(pdf, 'rb') as file:
    signatures = PdfFileReader(file).embedded_signatures
    assert len(signatures) == 1
    result = validate_pdf_signature(signatures[0], signer_validation_context=context)
    print(result.pretty_print_details())
    assert result.intact and result.valid and result.trusted
    assert result.coverage.name == 'ENTIRE_FILE'
