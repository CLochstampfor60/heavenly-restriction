#!/bin/bash
# Heavenly Restriction on a Linux NAS: one command for the web terminal. See docs/NAS.md.
#
#   hr status            container, deployed and live build, health, newest backup
#   hr deploy <ref>      build and run a release tag (vX.Y.Z) or a branch from origin
#   hr start | stop      start or stop the container (stop stays stopped across reboots)
#   hr backup [reason]   checked copy of the database into HR_BACKUP_DIR (14 daily, 8 weekly kept)
#
# Defaults below; override them in /boot/config/hr/hr.env (local, never committed).
set -uo pipefail
# The checkout must be world-readable: the image copies its permissions, and the app runs as
# uid 10001. Backups and settings are private (umask 077 where they are written).
umask 022

HR_HOME=/boot/config/hr
HR_ROOT=/mnt/cache/hr
HR_BACKUP_DIR=/mnt/tank/hr-backups
HR_REPO_URL=https://github.com/CLochstampfor60/heavenly-restriction.git
COMPOSE_VERSION=v5.8.1
COMPOSE_SHA256=cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359
# shellcheck source=/dev/null
[[ -r $HR_HOME/hr.env ]] && . "$HR_HOME/hr.env"

COMPOSE=$HR_HOME/docker-compose
SRC=$HR_ROOT/src
DB=$HR_ROOT/data/hr.db
CONTAINER=heavenly-restriction
APP_UID=10001

say() { echo "$*"; logger -t hr -- "$*" 2>/dev/null || true; }
die() { say "ERROR: $*" >&2; exit 1; }

deployed() { cat "$HR_HOME/deployed" 2>/dev/null; }
compose() { HR_ROOT=$HR_ROOT HR_COMMIT=$(deployed) "$COMPOSE" -f "$HR_HOME/compose.yaml" "$@"; }
health() { curl -fsS --max-time 4 http://127.0.0.1:8000/api/health 2>/dev/null; }

# The build the server is actually serving, read from its own index.html and script.
live_build() {
  local js
  js=$(curl -fsS --max-time 5 http://127.0.0.1:8000/ 2>/dev/null | grep -oE '/assets/index-[A-Za-z0-9_-]+\.js' | head -1)
  [[ -n $js ]] && curl -fsS --max-time 5 "http://127.0.0.1:8000$js" | grep -oE 'build [0-9a-f]{7,40}(\+changes)? ' | head -1 | cut -d' ' -f2
}

ensure_compose() {
  if ! sha256sum "$COMPOSE" 2>/dev/null | grep -q "^$COMPOSE_SHA256 "; then
    curl -fsSL -o "$COMPOSE.new" "https://github.com/docker/compose/releases/download/$COMPOSE_VERSION/docker-compose-linux-x86_64" ||
      die "Could not download docker compose."
    sha256sum "$COMPOSE.new" | grep -q "^$COMPOSE_SHA256 " || { rm -f "$COMPOSE.new"; die "docker compose does not match its pinned SHA-256."; }
    chmod 755 "$COMPOSE.new" && mv -f "$COMPOSE.new" "$COMPOSE"
  fi
}

cmd_start() {
  [[ -f $DB ]] || die "No database at $DB."
  [[ -n $(deployed) ]] || die "Nothing deployed yet: hr deploy <ref>"
  compose up -d --no-build --remove-orphans || die "compose up failed."
  for _ in $(seq 1 60); do health | grep -q '"ok"' && { say "Running build $(deployed)."; return 0; }; sleep 1; done
  die "Started, but /api/health does not answer: docker logs --tail 50 $CONTAINER"
}

cmd_stop() {
  if [[ $(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null) == true ]]; then
    docker stop -t 20 "$CONTAINER" >/dev/null && say "Stopped."
  else
    say "Not running."
  fi
}

# Retention: the newest backup of each of the 14 most recent days, plus the newest of each of the
# 8 most recent ISO weeks (the rule of scripts/windows/backup_db.py). Only hr-*.db files.
prune() {
  local f d w days=" " weeks=" " nd=0 nw=0 first=1
  ls -1 "$HR_BACKUP_DIR" | grep -E '^hr-[0-9]{8}-[0-9]{6}(-[a-z]+)?\.db$' | sort -r | while read -r f; do
    local keep=$first
    first=0
    d=${f:3:8}
    w=$(date -d "$d" +%G-%V)
    if [[ $days != *" $d "* ]] && ((nd < 14)); then days+="$d " nd=$((nd + 1)) keep=1; fi
    if [[ $weeks != *" $w "* ]] && ((nw < 8)); then weeks+="$w " nw=$((nw + 1)) keep=1; fi
    ((keep)) || rm -f -- "${HR_BACKUP_DIR:?}/$f"
  done
}

cmd_backup() {
  local reason=${1:-manual} name tmp result
  [[ $reason =~ ^[a-z]+$ ]] || die "The reason must be lowercase letters."
  [[ -f $DB ]] || die "No database at $DB."
  [[ -d $HR_BACKUP_DIR ]] || die "No backup folder at $HR_BACKUP_DIR."
  umask 077
  name="hr-$(date +%Y%m%d-%H%M%S)-$reason.db"
  tmp=$(mktemp -d /tmp/hr-backup.XXXXXX)
  chown $APP_UID:$APP_UID "$tmp"
  # SQLite's online backup, as the app's user: consistent while the app writes, and any journal
  # file SQLite needs belongs to the app, never to root.
  setpriv --reuid=$APP_UID --regid=$APP_UID --clear-groups \
    sqlite3 -init /dev/null "$DB" ".timeout 15000" ".backup '$tmp/snap.db'" >/dev/null 2>&1 ||
    { rm -rf "$tmp"; die "The snapshot failed."; }
  result=$(sqlite3 -init /dev/null -readonly "$tmp/snap.db" "PRAGMA integrity_check;" 2>&1 | head -1)
  [[ $result == ok ]] || { rm -rf "$tmp"; die "The snapshot failed its integrity check: $result"; }
  cp "$tmp/snap.db" "$HR_BACKUP_DIR/.$name.partial" &&
    chgrp users "$HR_BACKUP_DIR/.$name.partial" && chmod 640 "$HR_BACKUP_DIR/.$name.partial" &&
    mv -f "$HR_BACKUP_DIR/.$name.partial" "$HR_BACKUP_DIR/$name" ||
    { rm -rf "$tmp"; die "Could not write to $HR_BACKUP_DIR."; }
  rm -rf "$tmp"
  # Readable (not writable) by group users, so the backup share's read-only user can copy them
  # off the NAS; older backups too.
  chgrp users "$HR_BACKUP_DIR" "$HR_BACKUP_DIR"/hr-*.db && chmod 750 "$HR_BACKUP_DIR" && chmod 640 "$HR_BACKUP_DIR"/hr-*.db
  prune
  say "Backed up: $name"
}

cmd_deploy() {
  local ref=${1:-} commit short
  [[ $ref =~ ^[A-Za-z0-9._/-]+$ ]] || die "Usage: hr deploy <release tag or branch on origin>"
  ensure_compose
  mkdir -p "$HR_ROOT/data" "$HR_ROOT/config"
  [[ -d $SRC/.git ]] || git clone --quiet --no-checkout "$HR_REPO_URL" "$SRC" || die "git clone failed."
  git -C "$SRC" remote set-url origin "$HR_REPO_URL"
  git -C "$SRC" fetch --quiet --prune --no-tags origin '+refs/heads/*:refs/remotes/origin/*' || die "git fetch failed."
  if [[ $ref =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    # No --force: a tag that moved on origin since it was first fetched here is refused.
    git -C "$SRC" fetch --quiet --no-tags origin "refs/tags/$ref:refs/tags/$ref" ||
      die "Could not fetch $ref (not on origin, or it moved: published tags are never moved)."
    commit=$(git -C "$SRC" rev-parse "refs/tags/$ref^{commit}")
  else
    commit=$(git -C "$SRC" rev-parse --verify --quiet "refs/remotes/origin/$ref^{commit}") || die "No branch $ref on origin."
  fi
  git -C "$SRC" -c advice.detachedHead=false checkout --quiet --force --detach "$commit" || die "checkout failed."
  git -C "$SRC" clean -ffdxq
  [[ -z $(git -C "$SRC" status --porcelain --untracked-files=all) ]] || die "The checkout is not clean."
  short=$(git -C "$SRC" rev-parse --short HEAD)

  [[ -f $DB ]] && { cmd_backup deploy || exit 1; }
  say "Building heavenly-restriction:$short from $ref ..."
  docker build --progress=plain --build-arg HR_BUILD="$short" -t "heavenly-restriction:$short" "$SRC" >/tmp/hr-build.log 2>&1 ||
    { tail -n 25 /tmp/hr-build.log; die "The build failed; nothing changed."; }
  install -m 755 "$SRC/deploy/nas/hr.sh" "$HR_HOME/.hr.new" && mv -f "$HR_HOME/.hr.new" "$HR_HOME/hr"
  install -m 644 "$SRC/deploy/nas/compose.yaml" "$HR_HOME/compose.yaml"
  echo "$short" >"$HR_HOME/deployed"
  docker builder prune -f >/dev/null 2>&1
  if [[ -f $DB ]]; then
    cmd_start
    [[ $(live_build) == "$short" ]] || die "The server says build $(live_build), expected $short."
  else
    say "Built $short. Put a database at $DB, then: hr start"
  fi
}

cmd_status() {
  local f
  echo "Container: $(docker inspect -f '{{.State.Status}}' "$CONTAINER" 2>/dev/null || echo 'not created')"
  echo "Deployed:  $(deployed)"
  echo "Live:      $(live_build || echo 'no answer')"
  echo "Health:    $(health || echo 'no answer')"
  f=$(ls -1 "$HR_BACKUP_DIR" 2>/dev/null | grep -E '^hr-.*\.db$' | sort -r | head -1)
  echo "Backup:    ${f:-none}"
}

mkdir -p "$HR_HOME"
case ${1:-status} in
  status) cmd_status ;;
  deploy) cmd_deploy "${2:-}" ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  backup) cmd_backup "${2:-manual}" ;;
  *) sed -n '2,9p' "$0"; exit 2 ;;
esac
