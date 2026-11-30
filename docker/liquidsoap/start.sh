#!/bin/sh
# OpenRadio Liquidsoap supervisor.
#
# Runs one Liquidsoap process per station (/configs/<stationId>.liq) and
# supervises each one independently, so any number of stations can be live
# at the same time:
#
#  - Every station gets its OWN harbor (live input) port. The app stores a
#    unique Station.harborPort and writes it into the config with the marker
#    "openradio-harbor-port: fixed <port>", so the app knows where to send
#    live audio. Older configs all said port=9000 (two processes cannot bind
#    the same port -> EADDRINUSE crash + orphan processes); for those we still
#    rewrite the port to a free one from 20000 up, away from the DB range.
#  - A station is restarted only when ITS .liq changes or ITS process dies.
#    Other stations keep playing. Playlist (.m3u) edits need no restart:
#    the generated playlists use reload_mode="watch".
#  - Stations whose .liq is deleted are stopped.
#  - On container stop, all children are terminated.
set -u

ICECAST_HOST="${LIQ_ICECAST_HOST:-icecast}"
ICECAST_PORT="${LIQ_ICECAST_PORT:-8000}"
ICECAST_PASSWORD="${LIQ_ICECAST_PASSWORD:-sourcepass}"
APP_BASE_URL="${LIQ_APP_BASE_URL:-http://app:3000}"

CONFIG_DIR="/configs"
MEDIA_DIR="/media"
UPLOAD_DIR="/uploads"
STATE_DIR="/tmp/openradio-stations"
HARBOR_BASE_PORT="${LIQ_LEGACY_BASE_PORT:-20000}"
PORT_MARKER="openradio-harbor-port: fixed"
POLL_SECONDS="${LIQ_POLL_SECONDS:-3}"

echo "[openradio] Liquidsoap supervisor starting..."
rm -rf "$STATE_DIR"
mkdir -p "$STATE_DIR"

# Wrap a station config: allow root, normalise old float reload values, and
# give the station its own harbor port.
wrap_config() {
  src="$1"
  dst="$2"
  port="$3"
  if grep -q "$PORT_MARKER" "$src"; then
    {
      printf 'set("init.allow_root", true)\n'
      sed -E 's/reload=([0-9]+)\./reload=\1/g' "$src"
    } > "$dst"
    return
  fi
  {
    printf 'set("init.allow_root", true)\n'
    sed -E \
      -e 's/reload=([0-9]+)\./reload=\1/g' \
      -e "s/port=9000([^0-9]|\$)/port=${port}\\1/g" \
      "$src"
  } > "$dst"
}

is_alive() {
  [ -n "${1:-}" ] && kill -0 "$1" 2>/dev/null
}

# Return the station's harbor port, allocating the lowest free one if needed.
station_port() {
  id="$1"
  if [ -f "$STATE_DIR/$id.port" ]; then
    cat "$STATE_DIR/$id.port"
    return
  fi
  p="$HARBOR_BASE_PORT"
  while grep -qx "$p" "$STATE_DIR"/*.port 2>/dev/null; do
    p=$((p + 1))
  done
  echo "$p" > "$STATE_DIR/$id.port"
  echo "$p"
}

stop_station() {
  id="$1"
  pid="$(cat "$STATE_DIR/$id.pid" 2>/dev/null || true)"
  if is_alive "$pid"; then
    kill "$pid" 2>/dev/null || true
    # give it a moment to release the Icecast mount and harbor port
    i=0
    while is_alive "$pid" && [ $i -lt 10 ]; do sleep 0.5; i=$((i + 1)); done
    is_alive "$pid" && kill -9 "$pid" 2>/dev/null || true
  fi
  rm -f "$STATE_DIR/$id.pid" "$STATE_DIR/$id.sum"
}

start_station() {
  id="$1"
  liq_file="$CONFIG_DIR/$id.liq"
  port="$(sed -n "s/.*${PORT_MARKER} \([0-9][0-9]*\).*/\1/p" "$liq_file" | head -n 1)"
  [ -n "$port" ] || port="$(station_port "$id")"
  wrapped="$STATE_DIR/$id.root.liq"
  wrap_config "$liq_file" "$wrapped" "$port"
  echo "[openradio] Starting station $id (harbor port $port)"
  liquidsoap "$wrapped" &
  echo "$!" > "$STATE_DIR/$id.pid"
  cksum < "$liq_file" > "$STATE_DIR/$id.sum"
}

shutdown_all() {
  echo "[openradio] Stopping all stations..."
  for f in "$STATE_DIR"/*.pid; do
    [ -f "$f" ] || continue
    kill "$(cat "$f")" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  exit 0
}
trap shutdown_all INT TERM

run_demo() {
  MEDIA_SRC="${UPLOAD_DIR}"
  [ ! "$(ls -A ${UPLOAD_DIR} 2>/dev/null)" ] && MEDIA_SRC="${MEDIA_DIR}"
  cat <<EOF_LIQ >/tmp/openradio-demo.liq
set("init.allow_root", true)
set("log.stdout", true)
set("server.telnet", false)
demo = playlist(id="openradio_demo", mode="random", reload_mode="watch", "${MEDIA_SRC}")
radio = fallback(track_sensitive=false, [demo, blank()])
output.icecast(
  %mp3(bitrate=192, samplerate=44100, stereo=true),
  host="${ICECAST_HOST}", port=${ICECAST_PORT}, password="${ICECAST_PASSWORD}",
  mount="/demo.mp3", name="OpenRadio Demo", description="Baseline AutoDJ stream",
  genre="Mixed", url="${APP_BASE_URL}", radio)
EOF_LIQ
  echo "[openradio] No station configs found — running demo stream on /demo.mp3"
  liquidsoap /tmp/openradio-demo.liq &
  echo "$!" > "$STATE_DIR/_demo.pid"
}

while :; do
  found=0
  for liq_file in "$CONFIG_DIR"/*.liq; do
    [ -f "$liq_file" ] || continue
    found=1
    id="$(basename "$liq_file" .liq)"
    pid="$(cat "$STATE_DIR/$id.pid" 2>/dev/null || true)"
    if ! is_alive "$pid"; then
      [ -n "$pid" ] && echo "[openradio] Station $id is not running — (re)starting"
      rm -f "$STATE_DIR/$id.pid"
      start_station "$id"
    elif [ "$(cksum < "$liq_file")" != "$(cat "$STATE_DIR/$id.sum" 2>/dev/null)" ]; then
      echo "[openradio] Config changed for $id — restarting that station only"
      stop_station "$id"
      start_station "$id"
    fi
  done

  # Stop stations whose config was removed
  for pid_file in "$STATE_DIR"/*.pid; do
    [ -f "$pid_file" ] || continue
    id="$(basename "$pid_file" .pid)"
    [ "$id" = "_demo" ] && continue
    if [ ! -f "$CONFIG_DIR/$id.liq" ]; then
      echo "[openradio] Config removed for $id — stopping"
      stop_station "$id"
      rm -f "$STATE_DIR/$id.port"
    fi
  done

  # Demo stream only while there are no stations at all
  demo_pid="$(cat "$STATE_DIR/_demo.pid" 2>/dev/null || true)"
  if [ "$found" = 1 ]; then
    is_alive "$demo_pid" && stop_station "_demo"
  elif ! is_alive "$demo_pid"; then
    run_demo
  fi

  # (dash reaps exited background children while waiting on this foreground
  # sleep, so a dead station never looks alive to kill -0)
  sleep "$POLL_SECONDS"
done
