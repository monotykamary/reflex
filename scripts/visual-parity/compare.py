"""Compare this capture set against the web images at the same device scale."""
from pathlib import Path
from subprocess import check_output


def dimensions(path):
    return tuple(map(int, check_output(['magick', 'identify', '-format', '%w %h', path]).split()))


def difference(web, native, top, bottom):
    width, height = dimensions(native)
    web_width, web_height = dimensions(web)
    extra = web_height - height
    if web_width != width or extra != (192 if native.parent.name == 'android' else 0):
        raise ValueError(f'Unexpected viewport for {web} and {native}')
    # Compare the original pixels without resizing. Exclude OS chrome and the
    # additional WebView Shell toolbar from the matched content rectangles.
    area = height - top - bottom
    args = ['magick']
    for path, offset in [(web, extra), (native, 0)]:
        args.extend(['(', path, '-crop', f'{width}x{area}+0+{top + offset}', '+repage',
                     '-alpha', 'off', '-colorspace', 'sRGB', ')'])
    result = check_output(args + ['-compose', 'difference', '-composite',
                                  '-format', '%[fx:mean*255]', 'info:'])
    return float(result)


# Insets are physical pixels for the devices in README.md.
for device, top, bottom in [('phone', 180, 75), ('tablet', 50, 40), ('android', 63, 126)]:
    web, native = ('androidweb', 'android') if device == 'android' else ('web', 'ios')
    for screen in ['agents', 'feed', 'comments', 'terminal']:
        paths = [Path(device) / f'{name}-{screen}.png' for name in (web, native)]
        print(f'{device:8} {screen:10} {difference(*paths, top, bottom):.3f}')
