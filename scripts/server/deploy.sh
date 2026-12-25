#!/bin/bash
# Server side of `npm run deploy`. It is the forced command of the deploy SSH key (see README, "Deploying"),
# so that key can do nothing else. Commands (the command the client asks for):
#   deploy    read a bundle (tar.gz) from stdin, migrate the database, install the hub and the home page,
#             restart them and wait until /health shows the new build; on failure put the old files back
#   rollback  put back the files from before the last deploy (the database stays migrated)
# Settings come from ~/.config/pepelke-deploy.env (never from the bundle).
set -euo pipefail
umask 077

CONFIG="$HOME/.config/pepelke-deploy.env"
# shellcheck source=/dev/null
source "$CONFIG"
: "${HUB_DIR:?set in $CONFIG}" "${HOME_DIR:?set in $CONFIG}" "${HUB_NODE:?set in $CONFIG}"
: "${HUB_HEALTH:?set in $CONFIG}" "${HOME_HEALTH:?set in $CONFIG}"

WORK="$HOME/.pepelke-deploy"
PREVIOUS="$WORK/previous"
MAX_BYTES=$((50 * 1024 * 1024))
mkdir -p "$WORK"

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" | tee -a "$WORK/deploy.log"; }
fail() { log "FAILED: $*"; exit 1; }

exec 9>"$WORK/lock"
flock -n 9 || fail "another deploy is running"

# Top-level names an app folder may get from a bundle. Everything else there (.env, tmp, stderr.log,
# node_modules) is never touched.
HUB_FILES=(server.js migrate.js app.js keys.js cron.js package.json assets)
HOME_FILES=(server.js package.json assets)

restart() {
  local dir="$1"
  if command -v cloudlinux-selector >/dev/null 2>&1; then
    cloudlinux-selector restart --json --interpreter nodejs --app-root "${dir#"$HOME"/}" >/dev/null 2>&1 || true
  fi
  mkdir -p "$dir/tmp"
  touch "$dir/tmp/restart.txt"
}

# wait_health <url> [build]: until /health says ok (and runs that build), at most about a minute
wait_health() {
  local url="$1" build="${2:-}" body=""
  for _ in $(seq 1 30); do
    body="$(curl -fsS --max-time 10 "$url" 2>/dev/null || true)"
    if [[ "$body" == *'"ok":true'* && ( -z "$build" || "$body" == *"\"build\":\"$build\""* ) ]]; then
      return 0
    fi
    sleep 2
  done
  log "last answer from $url: ${body:-none}"
  return 1
}

# install_files <name> <app dir> <new files dir> <files...>: keeps a copy of the current files, then replaces them
install_files() {
  local name="$1" dir="$2" src="$3"
  shift 3
  rm -rf "${PREVIOUS:?}/$name"
  mkdir -p "$PREVIOUS/$name"
  for f in "$@"; do
    if [[ -e "$dir/$f" ]]; then cp -a "$dir/$f" "$PREVIOUS/$name/"; fi
  done
  for f in "$@"; do
    rm -rf "${dir:?}/$f"
    cp -a "$src/$f" "$dir/"
  done
}

# put_back <name> <app dir> <files...>
put_back() {
  local name="$1" dir="$2"
  shift 2
  [[ -d "$PREVIOUS/$name" ]] || fail "no previous files of $name"
  for f in "$@"; do
    if [[ -e "$PREVIOUS/$name/$f" ]]; then
      rm -rf "${dir:?}/$f"
      cp -a "$PREVIOUS/$name/$f" "$dir/"
    fi
  done
  restart "$dir"
}

rollback() {
  log "rollback"
  put_back hub "$HUB_DIR" "${HUB_FILES[@]}"
  put_back home "$HOME_DIR" "${HOME_FILES[@]}"
  wait_health "$HUB_HEALTH" || fail "hub is not healthy after the rollback"
  wait_health "$HOME_HEALTH" || fail "home page is not healthy after the rollback"
  log "rollback done"
}

deploy() {
  stage="$(mktemp -d "$WORK/stage.XXXXXX")"
  trap 'rm -rf "$stage"' EXIT

  head -c $((MAX_BYTES + 1)) > "$stage/bundle.tgz"
  [[ "$(stat -c %s "$stage/bundle.tgz")" -le $MAX_BYTES ]] || fail "bundle is larger than $MAX_BYTES bytes"

  # only plain files and folders under hub/ and home/, no "..", no settings files
  # (lists go through variables: the hosting has no /dev/fd, so no "< <(...)")
  local entry paths listing count=0
  paths="$(tar -tzf "$stage/bundle.tgz")" || fail "bundle is not a tar.gz file"
  while IFS= read -r entry; do
    [[ "$entry" =~ ^(BUILD_ID|(hub|home)(/[A-Za-z0-9._-]+)*/?)$ ]] || fail "unexpected path in bundle: $entry"
    [[ ! "$entry" =~ (^|/)\.\.?(/|$) && ! "$entry" =~ (^|/)\.env ]] || fail "unexpected path in bundle: $entry"
    count=$((count + 1))
  done <<< "$paths"
  [[ $count -eq $(wc -l <<< "$paths") ]] || fail "could not check the paths in the bundle"
  listing="$(tar -tvzf "$stage/bundle.tgz")"
  if grep -qv '^[-d]' <<< "$listing"; then fail "bundle has links or special files"; fi
  tar -xzf "$stage/bundle.tgz" -C "$stage" --no-same-owner --no-same-permissions

  local build f
  build="$(tr -dc 'A-Za-z0-9-' < "$stage/BUILD_ID")"
  [[ -n "$build" ]] || fail "bundle has no BUILD_ID"
  for f in "${HUB_FILES[@]}"; do [[ -e "$stage/hub/$f" ]] || fail "bundle has no hub/$f"; done
  for f in "${HOME_FILES[@]}"; do [[ -e "$stage/home/$f" ]] || fail "bundle has no home/$f"; done
  log "deploy $build"

  # migrations run before the new code; they must keep working with the old code too
  log "migrating the database"
  (cd "$HUB_DIR" && "$HUB_NODE" "$stage/hub/migrate.js") || fail "migration failed, nothing was installed"

  log "installing the hub"
  install_files hub "$HUB_DIR" "$stage/hub" "${HUB_FILES[@]}"
  restart "$HUB_DIR"
  if ! wait_health "$HUB_HEALTH" "$build"; then
    log "hub does not run the new build, putting the old files back"
    put_back hub "$HUB_DIR" "${HUB_FILES[@]}"
    fail "hub deploy failed (old version restored; see stderr.log in $HUB_DIR)"
  fi

  log "installing the home page"
  install_files home "$HOME_DIR" "$stage/home" "${HOME_FILES[@]}"
  restart "$HOME_DIR"
  if ! wait_health "$HOME_HEALTH" "$build"; then
    log "home page does not run the new build, putting the old files back"
    put_back home "$HOME_DIR" "${HOME_FILES[@]}"
    fail "home page deploy failed (old version restored; the new hub stays; see stderr.log in $HOME_DIR)"
  fi
  log "deploy $build done"
}

case "${SSH_ORIGINAL_COMMAND:-}" in
  deploy) deploy ;;
  rollback) rollback ;;
  *) fail "unknown command: ${SSH_ORIGINAL_COMMAND:-}" ;;
esac
