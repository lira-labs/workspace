# -*- coding: utf-8 -*-
"""
Canonical Wrapper para Gerador de Slides Minimalista Brutalista (Anti-AI-Slop)
Seminário 2 · GrafoParada · Cauã da Cunha Lira
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from gerar_pptx_minimalista_sem2 import prs, output_path

if __name__ == "__main__":
    print(f"[OK] Slides minimalistas gerados em: {output_path}")
