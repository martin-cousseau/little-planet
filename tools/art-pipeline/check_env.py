#!/usr/bin/env python3
"""Check local Python/Pillow/NumPy and Gemini Mode A vs Mode B readiness."""

import json
import os
import sys
from pathlib import Path


def main() -> int:
    report: dict[str, object] = {
        "python": sys.version.split()[0],
        "pillow": None,
        "numpy": None,
        "mode_a_api_key_present": bool(os.environ.get("GEMINI_API_KEY")),
        "recommended_mode": "Mode A (Gemini API)" if os.environ.get("GEMINI_API_KEY") else "Mode B (Zero-API Gemini Web Relay)",
        "manifest_exists": (Path(__file__).parent / "manifest.json").exists(),
    }

    try:
        import PIL  # type: ignore

        report["pillow"] = PIL.__version__
    except ImportError:
        report["pillow"] = "MISSING"

    try:
        import numpy  # type: ignore

        report["numpy"] = numpy.__version__
    except ImportError:
        report["numpy"] = "MISSING"

    print(json.dumps(report, indent=2))
    if report["pillow"] == "MISSING" or report["numpy"] == "MISSING":
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
