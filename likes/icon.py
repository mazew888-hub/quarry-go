"""X likes' own icon: a red rounded square with a white X. Used for the tray, the window (taskbar) and the program
file itself (so its desktop and Start menu shortcuts show it too). Run `python icon.py out.ico` to write the .ico."""
import io
import sys

RED, WHITE = (229, 72, 77, 255), (255, 255, 255, 255)


def draw(size=64):
    from PIL import Image, ImageDraw
    s = size / 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((4 * s, 4 * s, 60 * s, 60 * s), 14 * s, fill=RED)
    w = max(2, round(7 * s))
    d.line((20 * s, 20 * s, 44 * s, 44 * s), fill=WHITE, width=w)
    d.line((44 * s, 20 * s, 20 * s, 44 * s), fill=WHITE, width=w)
    return img


def png(size=180):
    b = io.BytesIO()
    draw(size).save(b, "PNG")
    return b.getvalue()


def write_ico(path):
    draw(256).save(path, format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])


if __name__ == "__main__":
    write_ico(sys.argv[1] if len(sys.argv) > 1 else "xlikes.ico")
