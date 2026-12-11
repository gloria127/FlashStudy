from pathlib import Path
from PIL import Image, ImageDraw

root = Path(__file__).resolve().parents[1]
for size in (192, 512):
    image = Image.new("RGB", (512, 512), "#4642df")
    draw = ImageDraw.Draw(image)
    draw.polygon([(296, 114), (164, 276), (254, 276), (224, 400), (348, 239), (263, 239)], fill="white")
    image.resize((size, size), Image.Resampling.LANCZOS).save(root / "public" / f"icon-{size}.png")

