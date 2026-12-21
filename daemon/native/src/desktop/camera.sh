
set -eu
export LC_ALL=C
[ "$(uname -s)" = Linux ] || exit 40
case "$1" in
  h264) parser=h264parse; decoder=avdec_h264 ;;
  mjpeg) parser=jpegparse; decoder=jpegdec ;;
  *) exit 41 ;;
esac
for node in /sys/devices/virtual/video4linux/video*; do
  [ -r "$node/name" ] && [ "$(cat "$node/name")" = 'Reflex Camera' ] || continue
  dev=/dev/$(basename "$node")
  [ -c "$dev" ] && [ -w "$dev" ] || exit 42
  command -v ffmpeg >/dev/null || exit 43
  exec ffmpeg -nostdin -hide_banner -loglevel error -progress pipe:1 -nostats \
    -threads 2 -probesize 32768 -analyzeduration 0 -flags low_delay -f "$1" -i pipe:0 \
    -an -vf 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2' \
    -pix_fmt yuv420p -f v4l2 "$dev"
done
# Unprivileged desktops can publish a PipeWire source without kernel modules.
command -v gst-launch-1.0 >/dev/null && command -v gst-inspect-1.0 >/dev/null || exit 44
for plugin in "$parser" "$decoder" pipewiresink; do
  gst-inspect-1.0 "$plugin" >/dev/null 2>&1 || exit 45
done
exec gst-launch-1.0 -v fdsrc fd=0 do-timestamp=true ! "$parser" ! "$decoder" ! \
  videoconvert ! videoscale ! video/x-raw,format=I420,width=1280,height=720,pixel-aspect-ratio=1/1 ! \
  queue max-size-buffers=2 leaky=downstream ! pipewiresink name=reflexcam mode=provide sync=false async=false \
  'stream-properties=props,media.class=Video/Source,media.type=Video,media.role=Camera,node.name=reflex_camera,node.description=Reflex_Camera'
