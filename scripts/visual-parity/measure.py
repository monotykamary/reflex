"""Measure the printed line pitch in the numbered terminal fixture with ImageMagick."""
from pathlib import Path
from statistics import median
from subprocess import check_output


def pitch(image):
    width, height = map(int, check_output(
        ['magick', 'identify', '-format', '%w %h', image]
    ).split())
    pixels = check_output(['magick', image, '-depth', '8', 'gray:-'])
    # The first quarter of each line has the repeating "Line NN" and part of
    # the title. Ignore chrome at both ends and the Live button on the right.
    starts = []
    last = -10
    for y in range(height // 4, height * 4 // 5):
        row = pixels[y * width + width // 32:y * width + width // 4]
        if max(row) - min(row) > 40:
            if y - last > 4:
                starts.append(y)
            last = y
    if len(starts) < 6:
        raise ValueError(f'Check terminal rendering in {image}')
    return median(b - a for a, b in zip(starts, starts[1:]))


for device in ['android', 'phone', 'tablet']:
    names = ('androidweb', 'android') if device == 'android' else ('web', 'ios')
    web, native = [pitch(Path(device) / f'{name}-terminal.png') for name in names]
    print(f'{device} median row pitch in pixels, web {web:g}, native {native:g}, delta {native-web:+g}')
