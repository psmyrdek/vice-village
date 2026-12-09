"""
Expands zarzecze-landcover.png, zarzecze-tint.png, and zarzeczeTrees.json
from TERRAIN_SIZE=1600 ([-800, 800]) to TERRAIN_SIZE=2400 ([-1200, 1200]),
preserving the exact GUGiK orthophoto-derived data in the inner [-800, 800] region.
"""
import json
import math
import random
from pathlib import Path
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
LC_PATH = ROOT / "public/textures/zarzecze-landcover.png"
TINT_PATH = ROOT / "public/textures/zarzecze-tint.png"
TREES_PATH = ROOT / "src/world/zarzeczeTrees.json"

OLD_SIZE = 1600.0
NEW_SIZE = 2400.0
RATIO = OLD_SIZE / NEW_SIZE  # 2/3


def expand_image(path: Path, neutral_rgb: tuple[int, int, int], add_outer_noise: bool = False) -> None:
    src = Image.open(path).convert("RGB")
    w, h = src.size
    inner_w = round(w * RATIO)
    inner_h = round(h * RATIO)
    off_x = (w - inner_w) // 2
    off_y = (h - inner_h) // 2

    inner = src.resize((inner_w, inner_h), Image.Resampling.LANCZOS)

    # Create edge-clamped outer canvas and blur it heavily so transitions are seamless
    canvas = Image.new("RGB", (w, h), neutral_rgb)
    # Paste stretched version as blurred base for smooth continuity
    stretched = src.resize((w, h), Image.Resampling.BILINEAR).filter(ImageFilter.GaussianBlur(radius=max(6, w // 32)))
    # Blend stretched base with neutral so far outer areas stay natural
    neutral_img = Image.new("RGB", (w, h), neutral_rgb)
    canvas = Image.blend(stretched, neutral_img, 0.45)

    # Paste exact inner image with a small feathered mask along its edges
    mask = Image.new("L", (inner_w, inner_h), 255)
    feather = max(6, inner_w // 48)
    m_px = mask.load()
    for y in range(inner_h):
        dy = min(y, inner_h - 1 - y)
        if dy >= feather:
            for x in range(feather):
                v = int(255 * (x / feather))
                m_px[x, y] = v
                m_px[inner_w - 1 - x, y] = v
        else:
            for x in range(inner_w):
                dx = min(x, inner_w - 1 - x)
                v = int(255 * (min(dx, dy) / feather))
                m_px[x, y] = v

    canvas.paste(inner, (off_x, off_y), mask)

    if add_outer_noise:
        # Subtle woodland/field patches in outer ring (R = field, G = woodland)
        px = canvas.load()
        for y in range(h):
            for x in range(w):
                if off_x + feather <= x < off_x + inner_w - feather and off_y + feather <= y < off_y + inner_h - feather:
                    continue
                wx = (x / w - 0.5) * NEW_SIZE
                wz = (y / h - 0.5) * NEW_SIZE
                # Smooth multi-frequency patches
                n1 = math.sin(wx * 0.011 + 1.2) * math.cos(wz * 0.013 - 0.5)
                n2 = math.sin((wx + wz) * 0.007) * 0.6 + math.cos((wx - wz) * 0.017) * 0.4
                r0, g0, b0 = px[x, y]
                field = max(0, min(255, int(r0 + max(0.0, n1) * 90)))
                wood = max(0, min(255, int(g0 + max(0.0, -n2) * 110)))
                px[x, y] = (field, wood, b0)

    canvas.save(path, optimize=True)
    print(f"Expanded {path.name}: {w}x{h} (inner {inner_w}x{inner_h} at +{off_x},+{off_y})")


def expand_trees() -> None:
    trees = json.loads(TREES_PATH.read_text(encoding="utf-8"))
    inner_trees = [t for t in trees if abs(t[0]) <= 795 and abs(t[1]) <= 795]
    rng = random.Random(202612)

    outer_trees = []
    # Generate organic tree clusters & scattered trees in the outer ring [-1180, 1180] \ [-795, 795]
    # Note: ZarzeczeWorld.ts filters out trees near roads, buildings, and lake automatically.
    for _ in range(180):
        cx = rng.uniform(-1160, 460)
        cz = rng.uniform(-1160, 1160)
        if abs(cx) < 760 and abs(cz) < 760:
            continue
        conifer_grove = 1 if rng.random() < 0.35 else 0
        count = rng.randint(6, 22)
        radius = rng.uniform(14, 48)
        for _ in range(count):
            ang = rng.uniform(0, math.tau)
            dist = radius * math.sqrt(rng.random())
            tx = round(cx + math.cos(ang) * dist, 1)
            tz = round(cz + math.sin(ang) * dist, 1)
            if abs(tx) <= 795 and abs(tz) <= 795:
                continue
            if tx < -1180 or tx > 500 or tz < -1180 or tz > 1180:
                continue
            conifer = conifer_grove if rng.random() < 0.8 else (1 - conifer_grove)
            outer_trees.append([tx, tz, conifer])

    combined = inner_trees + outer_trees
    TREES_PATH.write_text(json.dumps(combined, separators=(",", ":")), encoding="utf-8")
    print(f"Expanded zarzeczeTrees.json: {len(inner_trees)} inner + {len(outer_trees)} outer = {len(combined)} total")


if __name__ == "__main__":
    expand_image(LC_PATH, (25, 45, 0), add_outer_noise=True)
    expand_image(TINT_PATH, (128, 128, 128), add_outer_noise=False)
    expand_trees()
