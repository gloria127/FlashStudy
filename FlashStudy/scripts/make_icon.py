from pathlib import Path

from PIL import Image, ImageDraw

size = 512
image = Image.new("RGBA", (size, size))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((16, 16, 496, 496), radius=136, fill="#4642df")
draw.polygon([(296, 80), (144, 280), (248, 280), (216, 432), (368, 232), (264, 232)], fill="white")
Path("build").mkdir(exist_ok=True)
image.save("build/flashstudy.ico", sizes=[(16, 16), (32, 32), (48, 48), (128, 128), (256, 256)])

