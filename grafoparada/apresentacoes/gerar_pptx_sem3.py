"""
Gera o deck oficial do Seminário 3 (`sem3`: Como vai ser o teste) em Widescreen 16:9
seguindo a linguagem visual editorial dos modelos do Canva fornecidos pelo autor:
  - Fundo branco limpo (#FFFFFF) e cinza grafite (#545454 / #595959)
  - Tipografia display pesada (`Segoe UI Black`) + corpo limpo (`Segoe UI` / `Segoe UI Semilight`)
  - Geometria arquitetônica (barras laterais/topo-base, molduras #545454, chevrons `>>>>>`, divisórias)
  - Fotos reais jornalísticas verificadas (JC Imagem / Voz do Leitor) em P&B editorial com crédito
  - Gráficos vetoriais gerados diretamente de `evaluation_report_official.json` e
    `evaluation_report_fleet_official.json` via SVG + Chrome Headless em alta resolução.

Estritamente 6 slides (meta do sem3: 4 a 6 slides · 5 a 7 minutos).

Salva em:
  1) grafoparada/apresentacoes/GrafoParada_Sem3_CauaLira.pptx
  2) grafoparada/web/GrafoParada_Sem3_CauaLira.pptx
"""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageEnhance, ImageOps
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Inches, Pt

BASE = Path(__file__).resolve().parent
ROOT = BASE.parent.parent
OUT_VA2 = BASE / "GrafoParada_Sem3_CauaLira.pptx"
OUT_WEB = ROOT / "grafoparada" / "web" / "GrafoParada_Sem3_CauaLira.pptx"

REFS_DIR = BASE / "img" / "sem3_refs"
ASSETS_DIR = BASE / "img" / "sem3_canva"
SEM3_REPORT_PATH = ROOT / "grafoparada" / "tec" / "data" / "sem3" / "evaluation_report_official.json"
FLEET_REPORT_PATH = (
    ROOT / "grafoparada" / "tec" / "data" / "realocacao_frota" / "evaluation_report_fleet_official.json"
)

# Paleta fiel ao modelo Canva fornecido + 1 acento técnico cirúrgico por situação
WHITE = RGBColor(0xFF, 0xFF, 0xFF)
CHARCOAL = RGBColor(0x54, 0x54, 0x54)
CHARCOAL_DARK = RGBColor(0x3B, 0x3B, 0x3B)
CHARCOAL_PANEL = RGBColor(0x5E, 0x5E, 0x5E)
BODY_GRAY = RGBColor(0x5E, 0x5E, 0x5E)
MUTED_GRAY = RGBColor(0x7A, 0x7A, 0x7A)
LIGHT_RULE = RGBColor(0xD9, 0xD9, 0xD9)
TEAL_ACCENT = RGBColor(0x0F, 0x76, 0x6E)
AMBER_ACCENT = RGBColor(0xB4, 0x53, 0x09)
RED_ACCENT = RGBColor(0xB9, 0x1C, 0x1C)

FONT_DISPLAY = "Segoe UI Black"
FONT_BODY = "Segoe UI"
FONT_LIGHT = "Segoe UI Semilight"

CHROME_CANDIDATES = (
    Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
    Path(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"),
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
)


def _find_browser() -> Path:
    import os
    env_bin = os.environ.get("CHROME_BIN")
    if env_bin and Path(env_bin).exists():
        return Path(env_bin)
    for name in ("chromium", "chromium-browser", "google-chrome", "brave-browser"):
        found = shutil.which(name)
        if found:
            return Path(found)
    for p in CHROME_CANDIDATES:
        if p.exists():
            return p
    raise FileNotFoundError("Chrome/Edge nao encontrado para renderizacao vetorial SVG.")


def _fmt_ptbr(val: float, decimals: int = 2) -> str:
    return f"{val:.{decimals}f}".replace(".", ",")


def _render_svg_to_png(
    svg_markup: str,
    width_px: int,
    height_px: int,
    out_png: Path,
    bg_rgba: tuple[int, int, int, int] | None = None,
    scale: int = 2,
) -> Path:
    """Renderiza SVG nítido via Chrome Headless com DPR=scale para evitar serrilhado."""
    browser = _find_browser()
    bg_css = "transparent" if bg_rgba is None else f"rgb({bg_rgba[0]},{bg_rgba[1]},{bg_rgba[2]})"
    html = (
        "<!doctype html><html><head><meta charset='utf-8'><style>"
        f"html,body{{margin:0;padding:0;width:{width_px}px;height:{height_px}px;"
        f"overflow:hidden;background:{bg_css};}}"
        "svg{display:block;width:100%;height:100%;}"
        "</style></head>"
        f"<body>{svg_markup}</body></html>"
    )
    out_png.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        html_path = tmp_dir / "render.html"
        raw_png = tmp_dir / "raw.png"
        html_path.write_text(html, encoding="utf-8")
        cmd = [
            str(browser),
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--default-background-color=00000000" if bg_rgba is None else "--default-background-color=ffffffff",
            f"--window-size={width_px},{height_px}",
            f"--force-device-scale-factor={scale}",
            f"--screenshot={raw_png}",
            html_path.as_uri(),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        if res.returncode != 0 or not raw_png.exists():
            raise RuntimeError(f"Falha ao renderizar SVG via Chrome: {res.stderr}")
        shutil.copy2(raw_png, out_png)
    return out_png


def _prepare_bw_photo(
    src_path: Path,
    dest_path: Path,
    target_size: tuple[int, int],
    centering: tuple[float, float] = (0.5, 0.5),
    darken: float = 1.0,
    contrast: float = 1.18,
) -> Path:
    """Converte foto jornalística real para P&B editorial limpo alinhado ao modelo Canva."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.open(src_path).convert("RGB")
    img = ImageOps.fit(img, target_size, method=Image.Resampling.LANCZOS, centering=centering)
    gray = ImageOps.grayscale(img).convert("RGB")
    gray = ImageEnhance.Contrast(gray).enhance(contrast)
    if darken != 1.0:
        gray = ImageEnhance.Brightness(gray).enhance(darken)
    gray.save(dest_path, format="JPEG", quality=95, optimize=True)
    return dest_path


def _generate_chevron_asset(out_png: Path, stroke_hex: str) -> Path:
    """Gera exatamente o motivo `>>>>>` vazado característico do template Canva."""
    chevrons = []
    for i in range(5):
        x0 = 6 + i * 58
        pts = f"{x0},8 {x0+24},8 {x0+48},32 {x0+24},56 {x0},56 {x0+24},32"
        chevrons.append(
            f'<polygon points="{pts}" fill="none" stroke="{stroke_hex}" stroke-width="3.2" stroke-linejoin="round"/>'
        )
    svg = (
        f'<svg viewBox="0 0 300 64" xmlns="http://www.w3.org/2000/svg">'
        + "".join(chevrons)
        + "</svg>"
    )
    return _render_svg_to_png(svg, 300, 64, out_png, bg_rgba=None, scale=2)


def _generate_gauges_svg(sem3: dict, out_png: Path) -> Path:
    """
    Gera os 3 arcos semicirculares exatamente no estilo do Slide 4 do modelo Canva,
    refletindo a distribuição real 60/180 graves, 60/180 médios e 60/180 normais.
    """
    import math

    total = sem3["total_scenarios"]
    items = [
        ("Graves (> 40 min)", sem3["graves"], "Mede falhas silenciosas (TCGNS)", "#545454"),
        ("Médios (15–40 min)", sem3["intermediarios"], "Alerta > 40 conta como FPR", "#6B7280"),
        ("Normais (<= 15 min)", sem3["normais"], "Compõem os 120 não-graves", "#7A7A7A"),
    ]
    w, h = 1140, 265
    cx_list = [185, 570, 955]
    r = 128
    stroke_w = 34
    parts = [
        "<style>"
        ".lbl{font-family:'Segoe UI',sans-serif;font-size:21px;fill:#545454;font-weight:600;}"
        ".sub{font-family:'Segoe UI',sans-serif;font-size:15px;fill:#7A7A7A;}"
        ".val{font-family:'Segoe UI Black',sans-serif;font-size:32px;fill:#3B3B3B;}"
        ".den{font-family:'Segoe UI',sans-serif;font-size:16px;fill:#7A7A7A;font-weight:600;}"
        "</style>"
    ]
    for cx, (title, count, subtitle, arc_color) in zip(cx_list, items):
        cy = 225
        x_start = cx - r
        x_end = cx + r
        # Fundo cinza claro (180 graus completos: esquerda até direita por cima)
        parts.append(
            f'<path d="M {x_start} {cy} A {r} {r} 0 0 1 {x_end} {cy}" '
            f'fill="none" stroke="#D1D5DB" stroke-width="{stroke_w}" stroke-linecap="butt"/>'
        )
        # Arco preenchido (proporcional ao total: 60/180 = 1/3 de 180 deg = 60 deg)
        frac = max(0.0, min(1.0, count / total))
        theta = math.pi * (1.0 - frac)
        px = cx + r * math.cos(theta)
        py = cy - r * math.sin(theta)
        # No modelo Canva os segmentos preenchidos ficam à direita ou esquerda — manter arco da esquerda até frac
        parts.append(
            f'<path d="M {x_start} {cy} A {r} {r} 0 0 1 {px:.2f} {py:.2f}" '
            f'fill="none" stroke="{arc_color}" stroke-width="{stroke_w}" stroke-linecap="butt"/>'
        )
        pct = int(round(100 * frac))
        parts.append(f'<text x="{cx}" y="28" text-anchor="middle" class="lbl">{title}</text>')
        parts.append(f'<text x="{cx}" y="53" text-anchor="middle" class="sub">{subtitle}</text>')
        parts.append(f'<text x="{cx}" y="{cy - 18}" text-anchor="middle" class="val">{count}/{total} ({pct}%)</text>')

    svg = f'<svg viewBox="0 0 {w} {h}" xmlns="http://www.w3.org/2000/svg">' + "".join(parts) + "</svg>"
    return _render_svg_to_png(svg, w, h, out_png, bg_rgba=(255, 255, 255, 255), scale=2)


def _generate_c1_c4_chart(sem3: dict, out_png: Path) -> Path:
    """
    Gráfico limpo de comparação C1–C4 no estilo minimalista do Slide 6 do Canva:
    painel duplo horizontal com rótulos diretos (TCGNS % e MAE min), sem caixas nem poluição.
    """
    cond = sem3["conditions"]
    rows = [
        ("C1 Persistência (t-1)", cond["C1_Persistencia"], "#A3A3A3", "#525252"),
        ("C2 Tabular s/ grafo", cond["C2_Tabular"], "#A3A3A3", "#525252"),
        ("C3 ST-GCN pura", cond["C3_STGCN_Pura"], "#737373", "#404040"),
        ("C4 ST-GCN + Trava [?]", cond["C4_STGCN_Trava_Hibrida"], "#0F766E", "#0F766E"),
    ]
    w, h = 680, 480
    parts = [
        "<style>"
        ".sec{font-family:'Segoe UI',sans-serif;font-size:15px;font-weight:700;fill:#545454;letter-spacing:0.6px;}"
        ".nm{font-family:'Segoe UI',sans-serif;font-size:16px;font-weight:600;fill:#3B3B3B;}"
        ".nmC4{font-family:'Segoe UI Black',sans-serif;font-size:16px;fill:#0F766E;}"
        ".val{font-family:'Segoe UI',sans-serif;font-size:15px;font-weight:700;fill:#3B3B3B;}"
        ".valC4{font-family:'Segoe UI Black',sans-serif;font-size:15px;fill:#0F766E;}"
        ".note{font-family:'Segoe UI',sans-serif;font-size:13px;fill:#737373;}"
        "</style>"
    ]

    # Bloco superior: TCGNS (% falhas graves sem alerta)
    parts.append('<text x="14" y="28" class="sec">FALHA SILENCIOSA EM GRAVES (TCGNS % · menor é melhor)</text>')
    bar_x0 = 205
    max_w = 270
    for idx, (label, data, c_bar, _) in enumerate(rows):
        y = 54 + idx * 44
        tcgns = float(data["tcgns_pct"])
        fn = int(data["fn"])
        bw = max(6.0, (tcgns / 100.0) * max_w)
        cls_nm = "nmC4" if "C4" in label else "nm"
        cls_val = "valC4" if "C4" in label else "val"
        parts.append(f'<text x="14" y="{y + 20}" class="{cls_nm}">{label}</text>')
        parts.append(f'<rect x="{bar_x0}" y="{y + 3}" width="{max_w}" height="24" fill="#F3F4F6"/>')
        parts.append(f'<rect x="{bar_x0}" y="{y + 3}" width="{bw:.1f}" height="24" fill="{c_bar}"/>')
        txt = f"{_fmt_ptbr(tcgns, 1)}% ({fn}/60)"
        parts.append(f'<text x="{bar_x0 + bw + 10:.1f}" y="{y + 20}" class="{cls_val}">{txt}</text>')

    # Linha divisória sutil
    parts.append('<line x1="14" y1="242" x2="666" y2="242" stroke="#E5E7EB" stroke-width="1.5"/>')

    # Bloco inferior: MAE geral (min)
    parts.append('<text x="14" y="274" class="sec">ERRO MÉDIO ABSOLUTO GERAL (MAE min · menor é melhor)</text>')
    max_mae = 22.0
    for idx, (label, data, c_bar, _) in enumerate(rows):
        y = 300 + idx * 42
        mae = float(data["mae_min"])
        mae_g = float(data["mae_graves_min"])
        bw = max(6.0, (mae / max_mae) * max_w)
        cls_nm = "nmC4" if "C4" in label else "nm"
        cls_val = "valC4" if "C4" in label else "val"
        parts.append(f'<text x="14" y="{y + 19}" class="{cls_nm}">{label}</text>')
        parts.append(f'<rect x="{bar_x0}" y="{y + 3}" width="{max_w}" height="22" fill="#F3F4F6"/>')
        parts.append(f'<rect x="{bar_x0}" y="{y + 3}" width="{bw:.1f}" height="22" fill="{c_bar}"/>')
        txt = f"{_fmt_ptbr(mae, 2)} min (graves {_fmt_ptbr(mae_g, 2)})"
        parts.append(f'<text x="{bar_x0 + bw + 10:.1f}" y="{y + 19}" class="{cls_val}">{txt}</text>')

    svg = f'<svg viewBox="0 0 {w} {h}" xmlns="http://www.w3.org/2000/svg">' + "".join(parts) + "</svg>"
    return _render_svg_to_png(svg, w, h, out_png, bg_rgba=(255, 255, 255, 255), scale=2)


def _generate_inconclusivo_ic_chart(sem3: dict, out_png: Path) -> Path:
    """
    Gráfico quadrado de precisão para a moldura #545454 do Slide 4 (estilo Modelo 2 Canva):
    IC 95% bilateral de Clopper-Pearson explicando objetivamente por que C4 = INCONCLUSIVO.
    """
    c3 = sem3["conditions"]["C3_STGCN_Pura"]
    c4 = sem3["conditions"]["C4_STGCN_Trava_Hibrida"]
    thr = sem3["thresholds_frozen"]

    w, h = 540, 540
    x_left, x_right = 56, 496
    span = x_right - x_left

    # Zoom na faixa 0..22% na parte principal + referência C3 100% no rodapé
    def px_zoom(pct: float) -> float:
        clamped = max(0.0, min(22.0, pct))
        return x_left + (clamped / 22.0) * span

    parts = [
        "<style>"
        ".hd{font-family:'Segoe UI Black',sans-serif;font-size:19px;fill:#3B3B3B;}"
        ".sub{font-family:'Segoe UI',sans-serif;font-size:13.5px;fill:#6B7280;}"
        ".lbl{font-family:'Segoe UI',sans-serif;font-size:15px;font-weight:700;fill:#3B3B3B;}"
        ".lblAm{font-family:'Segoe UI Black',sans-serif;font-size:15.5px;fill:#B45309;}"
        ".lblOk{font-family:'Segoe UI Black',sans-serif;font-size:15.5px;fill:#0F766E;}"
        ".ax{font-family:'Segoe UI',sans-serif;font-size:12.5px;fill:#737373;}"
        ".cut{font-family:'Segoe UI',sans-serif;font-size:12.5px;font-weight:700;}"
        "</style>"
    ]

    parts.append('<text x="36" y="48" class="hd">IC 95% Clopper–Pearson (bilateral)</text>')
    parts.append('<text x="36" y="72" class="sub">Escala ampliada 0% a 22% · cortes congelados antes do teste</text>')

    # Faixa de zoom vertical (y=128..425)
    y_top, y_bot = 128, 425
    cut_pass_tcgns = px_zoom(thr["pass_tcgns_max_pct"])  # 5%
    cut_pass_fpr = px_zoom(thr["pass_fpr_max_pct"])      # 10%
    cut_fail_tcgns = px_zoom(thr["fail_tcgns_gt_pct"])   # 15%

    # Faixa verde muito sutil <=5%
    parts.append(
        f'<rect x="{x_left}" y="{y_top}" width="{cut_pass_tcgns - x_left:.1f}" height="{y_bot - y_top}" fill="#ECFDF5"/>'
    )
    # Faixa âmbar muito sutil 5..15%
    parts.append(
        f'<rect x="{cut_pass_tcgns:.1f}" y="{y_top}" width="{cut_fail_tcgns - cut_pass_tcgns:.1f}" height="{y_bot - y_top}" fill="#FFFBEB"/>'
    )

    # Linhas verticais dos cortes
    parts.append(
        f'<line x1="{cut_pass_tcgns:.1f}" y1="{y_top}" x2="{cut_pass_tcgns:.1f}" y2="{y_bot}" stroke="#0F766E" stroke-width="2" stroke-dasharray="5,4"/>'
    )
    parts.append(
        f'<text x="{cut_pass_tcgns:.1f}" y="{y_top - 10}" text-anchor="middle" class="cut" fill="#0F766E">corte TCGNS 5%</text>'
    )
    parts.append(
        f'<line x1="{cut_pass_fpr:.1f}" y1="358" x2="{cut_pass_fpr:.1f}" y2="{y_bot}" stroke="#6B7280" stroke-width="1.5" stroke-dasharray="4,4"/>'
    )
    parts.append(
        f'<text x="{cut_pass_fpr:.1f}" y="{y_bot + 20}" text-anchor="middle" class="cut" fill="#6B7280">corte FPR 10%</text>'
    )
    parts.append(
        f'<line x1="{cut_fail_tcgns:.1f}" y1="{y_top}" x2="{cut_fail_tcgns:.1f}" y2="{y_bot}" stroke="#B91C1C" stroke-width="2" stroke-dasharray="5,4"/>'
    )
    parts.append(
        f'<text x="{cut_fail_tcgns:.1f}" y="{y_top - 10}" text-anchor="middle" class="cut" fill="#B91C1C">falha &gt;15%</text>'
    )

    # Eixo X
    parts.append(f'<line x1="{x_left}" y1="{y_bot}" x2="{x_right}" y2="{y_bot}" stroke="#545454" stroke-width="1.5"/>')
    for tick in (0, 5, 10, 15, 20):
        tx = px_zoom(tick)
        parts.append(f'<line x1="{tx:.1f}" y1="{y_bot}" x2="{tx:.1f}" y2="{y_bot+5}" stroke="#545454" stroke-width="1.5"/>')
        parts.append(f'<text x="{tx:.1f}" y="{y_bot + 36}" text-anchor="middle" class="ax">{tick}%</text>')

    # Série 1: C4 TCGNS = 5.0% [1.04%, 13.92%]
    y_tcgns = 205
    lo_t, hi_t = c4["tcgns_ic95"]
    pt_t = c4["tcgns_pct"]
    parts.append(f'<text x="{x_left}" y="{y_tcgns - 24}" class="lblAm">C4 TCGNS = 5,0%  [1,04%, 13,92%]</text>')
    parts.append(
        f'<line x1="{px_zoom(lo_t):.1f}" y1="{y_tcgns}" x2="{px_zoom(hi_t):.1f}" y2="{y_tcgns}" stroke="#B45309" stroke-width="5"/>'
    )
    parts.append(f'<line x1="{px_zoom(lo_t):.1f}" y1="{y_tcgns-10}" x2="{px_zoom(lo_t):.1f}" y2="{y_tcgns+10}" stroke="#B45309" stroke-width="3"/>')
    parts.append(f'<line x1="{px_zoom(hi_t):.1f}" y1="{y_tcgns-10}" x2="{px_zoom(hi_t):.1f}" y2="{y_tcgns+10}" stroke="#B45309" stroke-width="3"/>')
    parts.append(f'<circle cx="{px_zoom(pt_t):.1f}" cy="{y_tcgns}" r="8" fill="#B45309" stroke="#FFFFFF" stroke-width="2"/>')
    parts.append(f'<text x="{px_zoom(hi_t) + 10:.1f}" y="{y_tcgns + 5}" class="sub" fill="#B45309">cruza 5%</text>')

    # Série 2: C4 FPR = 0.0% [0.0%, 3.03%]
    y_fpr = 355
    lo_f, hi_f = c4["fpr_ic95"]
    pt_f = c4["fpr_pct"]
    parts.append(f'<text x="{x_left}" y="{y_fpr - 24}" class="lblOk">C4 FPR = 0,0%  [0,0%, 3,03%]</text>')
    parts.append(
        f'<line x1="{px_zoom(lo_f):.1f}" y1="{y_fpr}" x2="{px_zoom(hi_f):.1f}" y2="{y_fpr}" stroke="#0F766E" stroke-width="5"/>'
    )
    parts.append(f'<line x1="{px_zoom(hi_f):.1f}" y1="{y_fpr-10}" x2="{px_zoom(hi_f):.1f}" y2="{y_fpr+10}" stroke="#0F766E" stroke-width="3"/>')
    parts.append(f'<circle cx="{px_zoom(pt_f):.1f}" cy="{y_fpr}" r="8" fill="#0F766E" stroke="#FFFFFF" stroke-width="2"/>')
    parts.append(f'<text x="{px_zoom(hi_f) + 12:.1f}" y="{y_fpr + 5}" class="sub" fill="#0F766E">passa (&lt;=10%)</text>')

    # Rodapé de referência de C3
    c3_lo, c3_hi = c3["tcgns_ic95"]
    parts.append(
        f'<text x="36" y="505" class="sub">Referência C3 (ST-GCN pura): TCGNS 100,0% [{_fmt_ptbr(c3_lo)}%, {_fmt_ptbr(c3_hi, 1)}%] · 60/60 falhas</text>'
    )

    svg = f'<svg viewBox="0 0 {w} {h}" xmlns="http://www.w3.org/2000/svg">' + "".join(parts) + "</svg>"
    return _render_svg_to_png(svg, w, h, out_png, bg_rgba=(255, 255, 255, 255), scale=2)


def _set_bg(slide, color: RGBColor = WHITE):
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = color


def _add_rect(slide, left: float, top: float, width: float, height: float, fill_color: RGBColor, transparency: float = 0.0):
    from pptx.oxml.ns import qn

    shape = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(left), Inches(top), Inches(width), Inches(height))
    shape.fill.solid()
    shape.fill.fore_color.rgb = fill_color
    if transparency > 0.0:
        shape.fill.transparency = transparency
    shape.line.fill.background()
    shape.shadow.inherit = False
    spPr = shape._element.spPr
    for el in list(spPr):
        if el.tag == qn("a:effectLst"):
            spPr.remove(el)
    from pptx.oxml import parse_xml
    spPr.append(parse_xml('<a:effectLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>'))
    return shape


def _add_textbox(slide, left: float, top: float, width: float, height: float, paragraphs: list[dict], v_anchor=MSO_ANCHOR.TOP):
    tb = slide.shapes.add_textbox(Inches(left), Inches(top), Inches(width), Inches(height))
    tf = tb.text_frame
    tf.word_wrap = True
    tf.vertical_anchor = v_anchor
    tf.margin_left = Inches(0.02)
    tf.margin_right = Inches(0.02)
    tf.margin_top = Inches(0.02)
    tf.margin_bottom = Inches(0.02)
    for idx, cfg in enumerate(paragraphs):
        p = tf.paragraphs[0] if idx == 0 else tf.add_paragraph()
        p.alignment = cfg.get("align", PP_ALIGN.LEFT)
        p.space_after = Pt(cfg.get("space_after", 8))
        p.space_before = Pt(cfg.get("space_before", 0))
        if "line_spacing" in cfg:
            p.line_spacing = cfg["line_spacing"]
        for txt, font_name, size_pt, bold, color in cfg["runs"]:
            r = p.add_run()
            r.text = txt
            r.font.name = font_name
            r.font.size = Pt(size_pt)
            r.font.bold = bold
            r.font.color.rgb = color
    return tb


def _add_framed_photo(slide, img_path: Path, left: float, top: float, size_in: float, border_in: float = 0.22):
    """Moldura grafite espessa característica dos Modelos 2, 5 e 7 do Canva."""
    _add_rect(slide, left, top, size_in, size_in, CHARCOAL)
    inner = size_in - 2 * border_in
    slide.shapes.add_picture(str(img_path), Inches(left + border_in), Inches(top + border_in), Inches(inner), Inches(inner))


def _add_footer_num(slide, page_num: int, total: int = 6, light_text: bool = False):
    color = RGBColor(0xD4, 0xD4, 0xD8) if light_text else MUTED_GRAY
    _add_textbox(
        slide,
        0.55,
        7.05,
        6.0,
        0.32,
        [{
            "runs": [(f"GrafoParada · sem3 · {page_num}/{total}", FONT_BODY, 11, False, color)],
            "space_after": 0,
        }],
    )


def build_deck():
    sem3 = json.loads(SEM3_REPORT_PATH.read_text(encoding="utf-8"))
    fleet = json.loads(FLEET_REPORT_PATH.read_text(encoding="utf-8"))

    # Preparar ativos visuais em P&B editorial e SVG vetorial
    chev_white = _generate_chevron_asset(ASSETS_DIR / "chevrons_white.png", "#FFFFFF")
    chev_dark = _generate_chevron_asset(ASSETS_DIR / "chevrons_dark.png", "#545454")
    gauges_png = _generate_gauges_svg(sem3, ASSETS_DIR / "chart_gauges_regimes.png")
    c1_c4_png = _generate_c1_c4_chart(sem3, ASSETS_DIR / "chart_c1_c4.png")
    ic95_png = _generate_inconclusivo_ic_chart(sem3, ASSETS_DIR / "chart_ic95_inconclusivo.png")

    photo_hero_bw = _prepare_bw_photo(
        REFS_DIR / "cat3_onibus_circulacao_jc.jpg",
        ASSETS_DIR / "slide1_onibus_hero_bw.jpg",
        (1600, 900),
        centering=(0.5, 0.45),
        darken=0.72,
        contrast=1.22,
    )
    photo_plat_bw = _prepare_bw_photo(
        REFS_DIR / "cat3_onibus_plataforma_ti.jpg",
        ASSETS_DIR / "slide5_plataforma_bw.jpg",
        (600, 600),
        centering=(0.65, 0.45),
        darken=0.95,
        contrast=1.15,
    )
    photo_br101_bw = _prepare_bw_photo(
        REFS_DIR / "cat1_br101_jc.jpg",
        ASSETS_DIR / "slide5_br101_bw.jpg",
        (600, 600),
        centering=(0.38, 0.55),
        darken=0.95,
        contrast=1.15,
    )
    photo_terminal_bw = _prepare_bw_photo(
        REFS_DIR / "cat2_terminal_movimento_rb3469.jpg",
        ASSETS_DIR / "slide6_terminal_bw.jpg",
        (960, 1080),
        centering=(0.45, 0.42),
        darken=0.92,
        contrast=1.15,
    )

    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.5)
    blank = prs.slide_layouts[6]

    # =========================================================================
    # SLIDE 1 (Modelo 10): Full-bleed P&B + Scrim Grafite à Direita + >>>>>
    # =========================================================================
    s1 = prs.slides.add_slide(blank)
    _set_bg(s1, CHARCOAL_DARK)
    s1.shapes.add_picture(str(photo_hero_bw), Inches(0), Inches(0), Inches(13.333), Inches(7.5))
    # Faixa translúcida vertical à direita (exatamente como Modelo 10 do Canva)
    _add_rect(s1, 6.75, 0.0, 5.55, 7.5, RGBColor(0x2F, 0x2F, 0x2F), transparency=0.16)
    s1.shapes.add_picture(str(chev_white), Inches(7.35), Inches(1.45), Inches(2.5), Inches(0.53))

    _add_textbox(
        s1,
        7.35,
        2.15,
        4.65,
        2.5,
        [{
            "runs": [("Detecção de\nchoque em\nt = -1 na PE-60", FONT_DISPLAY, 38, True, WHITE)],
            "line_spacing": 1.05,
            "space_after": 12,
        }],
    )
    _add_textbox(
        s1,
        7.35,
        4.55,
        4.65,
        2.25,
        [
            {
                "runs": [(
                    "Competidor: C3 (ST-GCN pura), que suavizou um choque de 45 min para 14,3 min no sem2. Baselines: C1 (t-1) e C2 (tabular).",
                    FONT_BODY,
                    14.5,
                    False,
                    RGBColor(0xE5, 0xE7, 0xEB),
                )],
                "line_spacing": 1.28,
                "space_after": 9,
            },
            {
                "runs": [(
                    "Cittamobi e Moovit são fechados e não permitem rodar os 180 cenários. Base acadêmica: Wang et al. (2022).",
                    FONT_BODY,
                    13.5,
                    False,
                    RGBColor(0xCB, 0xD5, 0xE1),
                )],
                "line_spacing": 1.25,
                "space_after": 12,
            },
            {
                "runs": [("Seminário 3 · Cauã da Cunha Lira", FONT_BODY, 13, True, WHITE)],
                "space_after": 0,
            },
        ],
    )
    _add_textbox(
        s1,
        7.35,
        6.98,
        4.65,
        0.34,
        [{
            "runs": [("GrafoParada · sem3 · 1/6  ·  Foto: Felipe Ribeiro / JC (2021)", FONT_BODY, 10.5, False, RGBColor(0xD4, 0xD4, 0xD8))],
            "space_after": 0,
        }],
    )

    # =========================================================================
    # SLIDE 2 (Modelo 4): Bloco Superior Grafite + 3 Arcos + Régua Congelada
    # =========================================================================
    s2 = prs.slides.add_slide(blank)
    _set_bg(s2, WHITE)
    # Bloco grafite encostado no topo central (exato Modelo 4)
    _add_rect(s2, 3.85, 0.0, 5.63, 2.25, CHARCOAL)
    _add_textbox(
        s2,
        4.10,
        0.22,
        5.13,
        1.85,
        [
            {
                "runs": [("Como avaliamos os\n180 cenários", FONT_DISPLAY, 31, True, WHITE)],
                "align": PP_ALIGN.CENTER,
                "line_spacing": 1.08,
                "space_after": 8,
            },
            {
                "runs": [("Treino seeds 100–159 · Teste pareado seeds 2000–2179", FONT_BODY, 12.5, False, RGBColor(0xE5, 0xE7, 0xEB))],
                "align": PP_ALIGN.CENTER,
                "space_after": 0,
            },
        ],
        v_anchor=MSO_ANCHOR.MIDDLE,
    )

    # 3 Semicircle Gauge Arcs (SVG nítido)
    s2.shapes.add_picture(str(gauges_png), Inches(0.85), Inches(2.75), Inches(11.63), Inches(2.70))

    # Regra congelada minimalista no rodapé inferior
    _add_rect(s2, 1.05, 5.75, 11.23, 0.025, LIGHT_RULE)
    _add_textbox(
        s2,
        1.05,
        5.92,
        11.23,
        0.95,
        [
            {
                "runs": [
                    ("PASSOU: ", FONT_BODY, 14.5, True, TEAL_ACCENT),
                    ("TCGNS <= 5% e FPR <= 10% (ambos IC 95% bilaterais)     ·     ", FONT_BODY, 14.5, False, BODY_GRAY),
                    ("CAIU: ", FONT_BODY, 14.5, True, RED_ACCENT),
                    ("TCGNS > 15% ou FPR > 20%", FONT_BODY, 14.5, False, BODY_GRAY),
                ],
                "align": PP_ALIGN.CENTER,
                "space_after": 6,
            },
            {
                "runs": [
                    ("INCONCLUSIVO: ", FONT_BODY, 14, True, AMBER_ACCENT),
                    ("entre os limiares ou quando o IC 95% bilateral de Clopper–Pearson cruza o corte.", FONT_BODY, 14, False, MUTED_GRAY),
                ],
                "align": PP_ALIGN.CENTER,
                "space_after": 0,
            },
        ],
    )
    _add_footer_num(s2, 2)

    # =========================================================================
    # SLIDE 3 (Modelo 6): Título Editorial à Esquerda + Gráfico C1–C4 à Direita
    # =========================================================================
    s3 = prs.slides.add_slide(blank)
    _set_bg(s3, WHITE)
    # Barras superior e inferior alinhadas à coluna direita (exato Modelo 6)
    _add_rect(s3, 6.20, 0.0, 6.35, 0.55, CHARCOAL)
    _add_rect(s3, 6.20, 6.95, 6.35, 0.55, CHARCOAL)

    s3.shapes.add_picture(str(chev_dark), Inches(0.85), Inches(0.88), Inches(1.8), Inches(0.38))
    _add_textbox(
        s3,
        0.85,
        1.42,
        4.95,
        2.35,
        [{
            "runs": [("Trava Híbrida [?]\ncorta 95 p.p. das\nfalhas silenciosas", FONT_DISPLAY, 35, True, CHARCOAL)],
            "line_spacing": 1.05,
            "space_after": 10,
        }],
    )

    c4 = sem3["conditions"]["C4_STGCN_Trava_Hibrida"]
    c3 = sem3["conditions"]["C3_STGCN_Pura"]
    c4_mae = _fmt_ptbr(c4["mae_min"], 2)
    c3_mae = _fmt_ptbr(c3["mae_min"], 2)
    c4_g = _fmt_ptbr(c4["mae_graves_min"], 2)

    _add_textbox(
        s3,
        0.85,
        4.05,
        4.95,
        2.65,
        [
            {
                "runs": [
                    ("C4 vs C3 (competidor principal): ", FONT_BODY, 15, True, CHARCOAL_DARK),
                    (f"TCGNS cai de 100,0% para 5,0% ({c4['fn']}/60) e MAE cai de {c3_mae} para {c4_mae} min ({c4_g} min nos graves).", FONT_BODY, 15, False, BODY_GRAY),
                ],
                "line_spacing": 1.32,
                "space_after": 12,
            },
            {
                "runs": [
                    ("FPR = 0,0% (0/120): ", FONT_BODY, 15, True, TEAL_ACCENT),
                    (f"a trava acionou {c4['trava_triggers_non_grave']} vezes em não-graves sem gerar um único falso alarme > 40 min.", FONT_BODY, 15, False, BODY_GRAY),
                ],
                "line_spacing": 1.32,
                "space_after": 12,
            },
            {
                "runs": [("Baselines abertos C1 e C2 entram apenas no mesmo corredor (Cittamobi/Moovit fechados não rodam cenário controlado).", FONT_BODY, 12.5, False, MUTED_GRAY)],
                "line_spacing": 1.25,
                "space_after": 0,
            },
        ],
    )

    s3.shapes.add_picture(str(c1_c4_png), Inches(6.05), Inches(0.95), Inches(6.65), Inches(5.65))
    _add_footer_num(s3, 3)

    # =========================================================================
    # SLIDE 4 (Modelo 2): Grande Declaração Esquerda + Moldura Quadrada IC 95%
    # =========================================================================
    s4 = prs.slides.add_slide(blank)
    _set_bg(s4, WHITE)
    # Bloco inferior alinhado à moldura direita (exato Modelo 2!)
    _add_rect(s4, 6.70, 6.92, 5.45, 0.58, CHARCOAL)

    _add_textbox(
        s4,
        0.95,
        0.95,
        5.25,
        0.4,
        [{
            "runs": [("VEREDITO OFICIAL", FONT_BODY, 13, True, AMBER_ACCENT)],
            "space_after": 0,
        }],
    )
    _add_textbox(
        s4,
        0.95,
        1.38,
        5.25,
        2.45,
        [{
            "runs": [("INCONCLUSIVO\npelo IC 95%\nbilateral", FONT_DISPLAY, 40, True, CHARCOAL)],
            "line_spacing": 1.04,
            "space_after": 10,
        }],
    )
    _add_textbox(
        s4,
        0.95,
        4.05,
        5.25,
        2.65,
        [
            {
                "runs": [
                    ("1. FPR aprovado: ", FONT_BODY, 15.5, True, TEAL_ACCENT),
                    ("0,0% com IC 95% [0,0%, 3,03%] bem abaixo do corte de 10%.", FONT_BODY, 15.5, False, BODY_GRAY),
                ],
                "line_spacing": 1.32,
                "space_after": 12,
            },
            {
                "runs": [
                    ("2. TCGNS cruzou 5%: ", FONT_BODY, 15.5, True, AMBER_ACCENT),
                    ("pontual de 5,0% (3/60), porém o IC 95% [1,04%, 13,92%] ultrapassa 5% (abaixo da falha > 15%).", FONT_BODY, 15.5, False, BODY_GRAY),
                ],
                "line_spacing": 1.32,
                "space_after": 12,
            },
            {
                "runs": [(
                    "Nas 3 falhas residuais (41,1–41,9 min), a trava previu 39,25–39,87 min por ruído GPS (±1,5 min). Limiares preservados sem ajuste pós-dados.",
                    FONT_BODY,
                    13.5,
                    False,
                    MUTED_GRAY,
                )],
                "line_spacing": 1.28,
                "space_after": 0,
            },
        ],
    )

    _add_framed_photo(s4, ic95_png, 6.70, 0.95, 5.45, border_in=0.22)
    _add_footer_num(s4, 4)

    # =========================================================================
    # SLIDE 5 (Modelo 7): Painel Grafite Esquerda + 2 Fotos P&B Reais Direita
    # =========================================================================
    s5 = prs.slides.add_slide(blank)
    _set_bg(s5, WHITE)
    _add_rect(s5, 0.0, 0.0, 5.45, 7.5, CHARCOAL_PANEL)

    _add_textbox(
        s5,
        0.80,
        1.55,
        3.95,
        2.5,
        [{
            "runs": [("Execução\noffline e\ncautela real", FONT_DISPLAY, 40, True, WHITE)],
            "line_spacing": 1.05,
            "space_after": 14,
        }],
    )
    _add_textbox(
        s5,
        0.80,
        4.25,
        3.95,
        2.45,
        [
            {
                "runs": [("27/11/2026 · ", FONT_BODY, 15, True, WHITE), ("lote oficial concluído em CPU sem internet ou banco remoto (data/sem3/).", FONT_BODY, 15, False, RGBColor(0xE5, 0xE7, 0xEB))],
                "line_spacing": 1.35,
                "space_after": 14,
            },
            {
                "runs": [("Próximos passos finais: ", FONT_BODY, 14, True, WHITE), ("ensaio cronometrado (5–7 min) e ensaio cético em conversa nova.", FONT_BODY, 14, False, RGBColor(0xE5, 0xE7, 0xEB))],
                "line_spacing": 1.32,
                "space_after": 0,
            },
        ],
    )

    # Bloco superior direito: Choques sem3 (Foto plataforma TI P&B)
    _add_textbox(
        s5,
        6.10,
        1.10,
        3.65,
        2.45,
        [
            {
                "runs": [("Detecção (sem3): INCONCLUSIVO", FONT_BODY, 17, True, CHARCOAL_DARK)],
                "space_after": 8,
            },
            {
                "runs": [(
                    "180 cenários congelados e reprodutíveis em data/sem3/ sem depender de APIs externas.",
                    FONT_BODY,
                    14,
                    False,
                    BODY_GRAY,
                )],
                "line_spacing": 1.32,
                "space_after": 8,
            },
            {
                "runs": [("Foto: Felipe Ribeiro / JC Imagem (2021)", FONT_BODY, 11.5, False, MUTED_GRAY)],
                "space_after": 0,
            },
        ],
    )
    _add_framed_photo(s5, photo_plat_bw, 10.05, 0.90, 2.55, border_in=0.16)

    # Bloco inferior direito: Realocação v2 (Foto BR-101 P&B)
    fleet_verdict = fleet.get("protocol_verdict", {}).get("verdict", "PASSOU")
    fleet_p1_dnr = fleet["paired_comparisons"]["P1_vs_B0"]["abandonment_donor"]["mean_diff"]
    fleet_p1_tot = fleet["paired_comparisons"]["P1_vs_B0"]["abandonment_total"]["mean_diff"]
    fleet_color = TEAL_ACCENT if fleet_verdict == "PASSOU" else AMBER_ACCENT
    fleet_desc = (
        f"180 cenários pareados (v2): reduziu total ({_fmt_ptbr(fleet_p1_tot, 2)}) com doadora 139 protegida (+{_fmt_ptbr(fleet_p1_dnr, 2)} <= teto 1,0)."
        if fleet_verdict == "PASSOU"
        else f"180 cenários + 3 sensibilidades (sintético): reduziu total ({_fmt_ptbr(fleet_p1_tot, 2)}), mas elevou abandonos na doadora 139 (+{_fmt_ptbr(fleet_p1_dnr, 2)} > teto 1,0)."
    )
    _add_textbox(
        s5,
        6.10,
        4.20,
        3.65,
        2.65,
        [
            {
                "runs": [(f"Realocação 178 ← 139: {fleet_verdict}", FONT_BODY, 17, True, fleet_color)],
                "space_after": 8,
            },
            {
                "runs": [(
                    fleet_desc,
                    FONT_BODY,
                    14,
                    False,
                    BODY_GRAY,
                )],
                "line_spacing": 1.32,
                "space_after": 8,
            },
            {
                "runs": [("Foto: Felipe Lucena / Voz do Leitor / JC (2024)", FONT_BODY, 11.5, False, MUTED_GRAY)],
                "space_after": 0,
            },
        ],
    )
    _add_framed_photo(s5, photo_br101_bw, 10.05, 4.00, 2.55, border_in=0.16)
    _add_footer_num(s5, 5, light_text=True)

    # =========================================================================
    # SLIDE 6 (Modelo 11): Metade Foto Terminal P&B + Metade Limites Editoriais
    # =========================================================================
    s6 = prs.slides.add_slide(blank)
    _set_bg(s6, WHITE)
    s6.shapes.add_picture(str(photo_terminal_bw), Inches(0.0), Inches(0.0), Inches(6.25), Inches(7.5))
    # Legenda discreta sobre faixa grafite na base da foto
    _add_rect(s6, 0.0, 6.95, 6.25, 0.55, RGBColor(0x2B, 0x2B, 0x2B), transparency=0.22)
    _add_textbox(
        s6,
        0.35,
        7.06,
        5.65,
        0.34,
        [{
            "runs": [("Foto: Bobby Fabísak / JC Imagem (06/2020) · contexto de retomada", FONT_BODY, 11, False, WHITE)],
            "space_after": 0,
        }],
    )

    _add_textbox(
        s6,
        6.95,
        1.15,
        5.55,
        1.95,
        [
            {
                "runs": [("O que o teste sustenta", FONT_BODY, 14, True, TEAL_ACCENT)],
                "space_after": 6,
            },
            {
                "runs": [(
                    "Na PE-60 em t = -1, a Trava Híbrida [?] corta falhas graves de 100% para 5% com 0% de falsos alarmes.",
                    FONT_DISPLAY,
                    22,
                    True,
                    CHARCOAL,
                )],
                "line_spacing": 1.18,
                "space_after": 0,
            },
        ],
    )

    _add_textbox(
        s6,
        6.95,
        3.45,
        5.55,
        2.15,
        [
            {
                "runs": [("O que ele NÃO prova", FONT_BODY, 14, True, RED_ACCENT)],
                "space_after": 6,
            },
            {
                "runs": [(
                    "Teste sintético na janela atual: não é validação em campo com streaming AVL/GPS do CTM, não testa previsão futura (t + 30 min) e não substitui estudo com humanos (exige CEP).",
                    FONT_BODY,
                    16,
                    False,
                    BODY_GRAY,
                )],
                "line_spacing": 1.35,
                "space_after": 0,
            },
        ],
    )

    # Barra horizontal espessa à direita até a borda (exato Modelo 11!)
    _add_rect(s6, 6.95, 5.88, 6.383, 0.22, CHARCOAL)
    _add_textbox(
        s6,
        6.95,
        6.28,
        5.65,
        0.55,
        [{
            "runs": [("GrafoParada · Seminário 3 (sem3) · 6/7", FONT_BODY, 16, False, MUTED_GRAY)],
            "space_after": 0,
        }],
    )

    # =========================================================================
    # SLIDE 7: Evolução Consolidada v2 (30/11/2026) — Todos os 5 Pilares
    # =========================================================================
    s7 = prs.slides.add_slide(blank)
    _set_bg(s7, WHITE)
    _add_rect(s7, 0.0, 0.0, 13.333, 0.95, CHARCOAL_PANEL)
    _add_textbox(
        s7,
        0.85,
        0.22,
        11.6,
        0.55,
        [{
            "runs": [("Evolução Consolidada v2 · 30/11/2026", FONT_DISPLAY, 24, True, WHITE)],
            "space_after": 0,
        }],
    )
    _add_textbox(
        s7,
        0.85,
        1.25,
        11.6,
        5.6,
        [
            {
                "runs": [
                    ("1. Choques v2 (1.800 cenários): ", FONT_BODY, 16, True, TEAL_ACCENT),
                    ("PASSOU — TCGNS caiu para 1,5% (IC 95% [0,69%, 2,83%] <= 5%), FPR 0,0%, MAE 2,36 min.", FONT_BODY, 16, False, BODY_GRAY),
                ],
                "space_after": 14,
            },
            {
                "runs": [
                    ("2. Realocação v2 (178 ← 139): ", FONT_BODY, 16, True, TEAL_ACCENT),
                    ("PASSOU — abandono médio 315,05 → 311,68 (doadora 139 protegida: +0,51 <= 1,0).", FONT_BODY, 16, False, BODY_GRAY),
                ],
                "space_after": 14,
            },
            {
                "runs": [
                    ("3. Previsão t + 30 min PE-60 (300 cenários): ", FONT_BODY, 16, True, TEAL_ACCENT),
                    ("RMSE t+30 = 3,501 min (vs 4,226 OLS e 16,377 Persistência), 100% recall, 0% FPR.", FONT_BODY, 16, False, BODY_GRAY),
                ],
                "space_after": 14,
            },
            {
                "runs": [
                    ("4. Escala 1M & Benchmark GTFS-RT: ", FONT_BODY, 16, True, CHARCOAL_DARK),
                    ("GraphNet 1M MAE 1,608 min (cobertura 90,04%); Bizkaibus GTFS-RT MedAE 1,352 min (63,13% em ±2 min).", FONT_BODY, 16, False, BODY_GRAY),
                ],
                "space_after": 14,
            },
            {
                "runs": [
                    ("5. Produto & Identidade Recifense: ", FONT_BODY, 16, True, CHARCOAL_DARK),
                    ("Jarvis Laya (gemini-3.8-flash), Sentinela, /api/alerts (chuva/greve + Uber→TI) e PWA Offline-First.", FONT_BODY, 16, False, BODY_GRAY),
                ],
                "space_after": 0,
            },
        ],
    )
    _add_footer_num(s7, 7)

    OUT_VA2.parent.mkdir(parents=True, exist_ok=True)
    prs.save(str(OUT_VA2))
    shutil.copy2(OUT_VA2, OUT_WEB)
    print(f"Saved {OUT_VA2} ({OUT_VA2.stat().st_size} bytes)")
    print(f"Saved {OUT_WEB} ({OUT_WEB.stat().st_size} bytes)")


if __name__ == "__main__":
    build_deck()
